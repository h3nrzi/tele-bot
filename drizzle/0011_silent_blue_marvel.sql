CREATE TABLE "backup_deliveries" (
	"backup_id" uuid NOT NULL,
	"admin_telegram_id" bigint NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"failure_code" text,
	CONSTRAINT "backup_deliveries_backup_id_admin_telegram_id_pk" PRIMARY KEY("backup_id","admin_telegram_id")
);
--> statement-breakpoint
CREATE TABLE "backup_delivery_files" (
	"backup_id" uuid NOT NULL,
	"admin_telegram_id" bigint NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	"confirmed_at" timestamp with time zone,
	"telegram_message_id" bigint,
	"last_attempt_at" timestamp with time zone,
	"failure_code" text,
	CONSTRAINT "backup_delivery_files_backup_id_admin_telegram_id_name_pk" PRIMARY KEY("backup_id","admin_telegram_id","name")
);
--> statement-breakpoint
ALTER TABLE "backup_deliveries" ADD CONSTRAINT "backup_deliveries_backup_id_backup_attempts_id_fk" FOREIGN KEY ("backup_id") REFERENCES "public"."backup_attempts"("id") ON DELETE no action ON UPDATE no action;