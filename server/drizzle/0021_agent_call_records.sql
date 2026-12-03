CREATE TABLE "agent_limits" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"activity_days" integer
);
--> statement-breakpoint
ALTER TABLE "agent_limits" ADD CONSTRAINT "agent_limits_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_request_created" ON "agent_request" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "agent_request" DROP COLUMN "result";--> statement-breakpoint
-- A workspace that already has Activity keeps it forever until its owner picks a limit, so the upgrade
-- deletes none of it. A workspace without a row here uses the default limit (spec 018, decision 21).
INSERT INTO "agent_limits" ("workspace_id", "activity_days")
SELECT i."workspace_id", NULL FROM "installation" i
WHERE i."workspace_id" IS NOT NULL AND EXISTS (SELECT 1 FROM "agent_request");
