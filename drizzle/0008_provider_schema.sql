CREATE TYPE "public"."provider_slug" AS ENUM('PRODSELLER', 'PIXVERIFY');--> statement-breakpoint
CREATE TABLE "providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" "provider_slug" NOT NULL,
	"name" varchar(100) NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"base_url" varchar(255) NOT NULL,
	"default_margin_pct" numeric(5, 2) NOT NULL,
	"balance_threshold_usd" numeric(18, 2) NOT NULL,
	"rate_limit_rpm" integer DEFAULT 60 NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "providers_slug_unique" UNIQUE("slug")
);
