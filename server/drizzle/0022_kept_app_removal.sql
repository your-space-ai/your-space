ALTER TABLE "app" ADD COLUMN "removal_id" uuid;--> statement-breakpoint
ALTER TABLE "app" ADD COLUMN "deletion_pending" boolean DEFAULT false NOT NULL;