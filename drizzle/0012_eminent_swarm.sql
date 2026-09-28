CREATE TABLE "backup_upload_fence" (
	"id" smallint PRIMARY KEY NOT NULL,
	"owner" uuid,
	"expires_at" timestamp with time zone NOT NULL
);
