CREATE TABLE "provider_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_id" uuid NOT NULL,
	"external_product_id" varchar(255) NOT NULL,
	"name" varchar(255) NOT NULL,
	"description" text,
	"raw_price_usd" numeric(18, 2) NOT NULL,
	"in_stock" boolean DEFAULT true NOT NULL,
	"metadata" jsonb,
	"last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_products_provider_id_external_product_id_unique" UNIQUE("provider_id","external_product_id")
);
--> statement-breakpoint
ALTER TABLE "catalog_items" ADD COLUMN "provider_product_id" uuid;--> statement-breakpoint
ALTER TABLE "provider_products" ADD CONSTRAINT "provider_products_provider_id_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."providers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_provider_product_id_provider_products_id_fk" FOREIGN KEY ("provider_product_id") REFERENCES "public"."provider_products"("id") ON DELETE no action ON UPDATE no action;