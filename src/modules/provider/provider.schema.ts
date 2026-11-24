import { pgTable, uuid, varchar, text, numeric, integer, boolean, timestamp, pgEnum } from "drizzle-orm/pg-core";

export const providerSlugEnum = pgEnum("provider_slug", [
	"PRODSELLER",
	"PIXVERIFY",
]);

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

export type ProviderSchema = typeof providers.$inferSelect;
export type NewProviderSchema = typeof providers.$inferInsert;

export type ProviderRow = ProviderSchema;
export type NewProviderRow = NewProviderSchema;
