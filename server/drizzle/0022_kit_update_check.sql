ALTER TABLE "app" ADD COLUMN "kit_tracking" jsonb;--> statement-breakpoint
ALTER TABLE "app" ADD COLUMN "limit_overrides" jsonb;--> statement-breakpoint
ALTER TABLE "app" ADD COLUMN "update_check" jsonb;--> statement-breakpoint
ALTER TABLE "app_setting" ADD COLUMN "owner_changed" boolean;