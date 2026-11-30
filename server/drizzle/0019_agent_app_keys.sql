-- Route-based agent access is removed (spec 018, 2026-11-29): roles, routes, installation-level app
-- credentials and approvals go, and their grants are not carried over. The owner saves one app key per
-- agent and app instead. Requests stay as the activity history; none stays pending, and no earlier
-- result stays readable, since the credential it was read with is gone.
UPDATE "agent_request" SET "status" = 'stale' WHERE "status" = 'pending';--> statement-breakpoint
UPDATE "agent_request" SET "result" = NULL WHERE "result" IS NOT NULL;--> statement-breakpoint
DROP TRIGGER "app_agent_access_changed" ON "app";--> statement-breakpoint
DROP FUNCTION "retire_agent_binding"();--> statement-breakpoint
CREATE TABLE "agent_app_key" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"key" text NOT NULL,
	CONSTRAINT "agent_app_key_agent_app" UNIQUE("agent_id","app_id")
);
--> statement-breakpoint
ALTER TABLE "agent_binding" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_credential" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_grant" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "agent_binding" CASCADE;--> statement-breakpoint
DROP TABLE "agent_credential" CASCADE;--> statement-breakpoint
DROP TABLE "agent_grant" CASCADE;--> statement-breakpoint
ALTER TABLE "agent_request" DROP CONSTRAINT "agent_operation";--> statement-breakpoint
ALTER TABLE "agent_request" ADD COLUMN "app_key_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_app_key" ADD CONSTRAINT "agent_app_key_agent_id_external_agent_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."external_agent"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_app_key" ADD CONSTRAINT "agent_app_key_app_id_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."app"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "operation_id";--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "fingerprint";--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "input";--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "binding_revision";--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "grant_revision";--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "revision";
--> statement-breakpoint
-- Removing an app ends its agents' keys, even when its row and volumes are kept. A change to its kit,
-- source or Compose file keeps them (spec 018, decision 5).
CREATE FUNCTION remove_agent_app_keys() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.desired = 'removed' AND OLD.desired <> 'removed' THEN
    DELETE FROM agent_app_key WHERE app_id = OLD.id;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER app_removed_agent_keys AFTER UPDATE ON app FOR EACH ROW EXECUTE FUNCTION remove_agent_app_keys();
