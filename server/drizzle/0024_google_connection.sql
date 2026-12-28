CREATE TABLE "google_connection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"single" boolean DEFAULT true NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text NOT NULL,
	"token" text,
	"account_email" text,
	"account_name" text,
	"connected_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_connection_single_unique" UNIQUE("single"),
	CONSTRAINT "google_connection_single_row" CHECK ("google_connection"."single")
);
--> statement-breakpoint
ALTER TABLE "google_connection" ADD CONSTRAINT "google_connection_created_by_actor_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."actor"("id") ON DELETE restrict ON UPDATE no action;