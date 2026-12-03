CREATE TABLE "knowledge_sync" (
	"knowledge_base_id" uuid PRIMARY KEY NOT NULL,
	"folder_id" text NOT NULL,
	"connected_by" uuid NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resync" boolean DEFAULT true NOT NULL,
	"requested" boolean DEFAULT true NOT NULL,
	"job_id" integer,
	"last_run_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"result" text,
	"message" text
);
--> statement-breakpoint
ALTER TABLE "knowledge_sync" ADD CONSTRAINT "knowledge_sync_knowledge_base_id_knowledge_base_id_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."knowledge_base"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync" ADD CONSTRAINT "knowledge_sync_connected_by_actor_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."actor"("id") ON DELETE restrict ON UPDATE no action;