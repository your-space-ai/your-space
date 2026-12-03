ALTER TABLE "agent_app_key" DROP CONSTRAINT "agent_app_key_writes_valid";--> statement-breakpoint
ALTER TABLE "agent_limits" ADD COLUMN "write_wait_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_limits" ADD COLUMN "reply_hours" integer DEFAULT 24 NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_request" ADD COLUMN "input" text;--> statement-breakpoint
ALTER TABLE "agent_request" ADD COLUMN "decision" text;--> statement-breakpoint
ALTER TABLE "agent_request" ADD COLUMN "reply" text;--> statement-breakpoint
ALTER TABLE "agent_request" ADD COLUMN "reply_until" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "agent_waiting_writes" ON "agent_request" USING btree ("agent_id","app_id") WHERE "agent_request"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "agent_kept_replies" ON "agent_request" USING btree ("agent_id","app_id") WHERE "agent_request"."reply" is not null;--> statement-breakpoint
ALTER TABLE "agent_app_key" ADD CONSTRAINT "agent_app_key_writes_valid" CHECK ("agent_app_key"."writes" in ('none', 'ask', 'ask_delete', 'allow'));--> statement-breakpoint
-- A waiting write and the reply to an approved write belong to an agent's access to an app. When that
-- access is removed, by the owner, with its agent or with its app, the waiting write is never sent, and
-- the stored request and the stored reply are deleted (spec 018, decisions 20 and 22). Replacing the
-- app's API key updates the row and deletes nothing.
CREATE FUNCTION drop_agent_app_access_records() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE agent_request SET status = 'stale', input = NULL WHERE agent_id = OLD.agent_id AND app_id = OLD.app_id AND status = 'pending';
  UPDATE agent_request SET reply = NULL, reply_until = NULL WHERE agent_id = OLD.agent_id AND app_id = OLD.app_id AND reply IS NOT NULL;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER agent_app_key_gone AFTER DELETE ON agent_app_key FOR EACH ROW EXECUTE FUNCTION drop_agent_app_access_records();
