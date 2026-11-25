import {
	pgTable,
	uuid,
	varchar,
	text,
	numeric,
	integer,
	boolean,
	timestamp,
	pgEnum,
	jsonb,
	unique,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export const providerSlugEnum = pgEnum("provider_slug", ["PRODSELLER", "PIXVERIFY"]);

export type ProviderSlug = (typeof providerSlugEnum.enumValues)[number];

export const providers = pgTable("providers", {
	id: uuid("id").defaultRandom().primaryKey(),
	slug: providerSlugEnum("slug").notNull().unique(),
	name: varchar("name", { length: 100 }).notNull(),
	encryptedApiKey: text("encrypted_api_key").notNull(),
	baseUrl: varchar("base_url", { length: 255 }).notNull(),
	defaultMarginPct: numeric("default_margin_pct", { precision: 5, scale: 2 }).notNull(),
	balanceThresholdUsd: numeric("balance_threshold_usd", { precision: 18, scale: 2 }).notNull(),
	rateLimitRpm: integer("rate_limit_rpm").notNull().default(60),
	isEnabled: boolean("is_enabled").notNull().default(true),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const providerProducts = pgTable(
	"provider_products",
	{
		id: uuid("id").defaultRandom().primaryKey(),
		providerId: uuid("provider_id")
			.notNull()
			.references(() => providers.id),
		externalProductId: varchar("external_product_id", { length: 255 }).notNull(),
		name: varchar("name", { length: 255 }).notNull(),
		description: text("description"),
		rawPriceUsd: numeric("raw_price_usd", { precision: 18, scale: 2 }).notNull(),
		inStock: boolean("in_stock").notNull().default(true),
		metadata: jsonb("metadata").$type<Record<string, unknown> | null>(),
		lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	},
	(table) => [
		unique("provider_products_provider_id_external_product_id_unique").on(table.providerId, table.externalProductId),
	],
);

export const providersRelations = relations(providers, ({ many }) => ({
	products: many(providerProducts),
}));

export const providerProductsRelations = relations(providerProducts, ({ one }) => ({
	provider: one(providers, {
		fields: [providerProducts.providerId],
		references: [providers.id],
	}),
}));

export type ProviderSchema = typeof providers.$inferSelect;
export type NewProviderSchema = typeof providers.$inferInsert;

export type ProviderRow = ProviderSchema;
export type NewProviderRow = NewProviderSchema;

export type ProviderProductSchema = typeof providerProducts.$inferSelect;
export type NewProviderProductSchema = typeof providerProducts.$inferInsert;

export type ProviderProductRow = ProviderProductSchema;
export type NewProviderProductRow = NewProviderProductSchema;
