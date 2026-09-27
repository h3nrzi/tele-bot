CREATE TABLE "backup_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"interval_minutes" integer DEFAULT 60 NOT NULL,
	"retention_count" integer DEFAULT 48 NOT NULL,
	"updated_by_admin_telegram_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "backup_settings_singleton" CHECK ("backup_settings"."id" = 1),
	CONSTRAINT "backup_settings_interval" CHECK ("backup_settings"."interval_minutes" BETWEEN 15 AND 10080),
	CONSTRAINT "backup_settings_retention" CHECK ("backup_settings"."retention_count" BETWEEN 1 AND 1000)
);
