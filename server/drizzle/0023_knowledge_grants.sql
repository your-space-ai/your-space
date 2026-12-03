CREATE TABLE "app_knowledge_base" (
	"app_id" uuid NOT NULL,
	"knowledge_base_id" uuid NOT NULL,
	"granted_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_knowledge_base_app_id_knowledge_base_id_pk" PRIMARY KEY("app_id","knowledge_base_id")
);
--> statement-breakpoint
ALTER TABLE "app_knowledge_base" ADD CONSTRAINT "app_knowledge_base_app_id_app_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."app"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_knowledge_base" ADD CONSTRAINT "app_knowledge_base_knowledge_base_id_knowledge_base_id_fk" FOREIGN KEY ("knowledge_base_id") REFERENCES "public"."knowledge_base"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_knowledge_base" ADD CONSTRAINT "app_knowledge_base_granted_by_actor_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."actor"("id") ON DELETE restrict ON UPDATE no action;