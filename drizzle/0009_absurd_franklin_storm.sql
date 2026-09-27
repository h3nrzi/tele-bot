CREATE TABLE "backup_action_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_admin_telegram_id" bigint NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"attempt_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "backup_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"origin" text DEFAULT 'manual' NOT NULL,
	"requested_by_admin_telegram_id" bigint NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"failure_code" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"artifact_available" boolean DEFAULT false NOT NULL,
	"artifact_bytes" bigint,
	"artifact_sha256" text,
	"manifest_sha256" text,
	"key_fingerprint" text,
	"manifest" jsonb,
	CONSTRAINT "backup_attempt_origin" CHECK ("backup_attempts"."origin" = 'manual'),
	CONSTRAINT "backup_attempt_state" CHECK ("backup_attempts"."state" IN ('active', 'succeeded', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "backup_action_audits" ADD CONSTRAINT "backup_action_audits_attempt_id_backup_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."backup_attempts"("id") ON DELETE no action ON UPDATE no action;