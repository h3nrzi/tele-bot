import { pgTable, uuid, varchar, text, numeric, boolean, timestamp, pgEnum, jsonb } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { orders } from "@/modules/order/order.schema";
import { providerProducts } from "@/modules/provider/provider.schema";

export const catalogTypeEnum = pgEnum("catalog_type", [
	"STATIC_DELIVERY",
	"DIRECT_ACCOUNT",
	"IDENTITY_HANDLE",
	"CONFIG_VPN",
]);

export const fulfillmentStrategyEnum = pgEnum("fulfillment_strategy", [
	"PAYLOAD_DELIVERY",
	"ACTIVATION",
	"AUTOMATED_PANEL",
	"PROVIDER_FULFILLMENT",
]);

export const catalogItems = pgTable("catalog_items", {
	id: uuid("id").defaultRandom().primaryKey(),
	name: varchar("name", { length: 255 }).notNull(),
	description: text("description"),
	usdPrice: numeric("usd_price", { precision: 18, scale: 2 }).notNull(),
	isActive: boolean("is_active").notNull().default(true),
	catalogType: catalogTypeEnum("catalog_type").notNull().default("STATIC_DELIVERY"),
	fulfillmentStrategy: fulfillmentStrategyEnum("fulfillment_strategy").notNull().default("PAYLOAD_DELIVERY"),
	requirementConfig: jsonb("requirement_config").$type<Record<string, unknown> | null>(),
	providerProductId: uuid("provider_product_id").references(() => providerProducts.id),
	createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).defaultNow().notNull(),
});

export const catalogItemsRelations = relations(catalogItems, ({ one, many }) => ({
	providerProduct: one(providerProducts, {
		fields: [catalogItems.providerProductId],
		references: [providerProducts.id],
	}),
	orders: many(orders),
}));

export type CatalogItemSchema = typeof catalogItems.$inferSelect;
export type NewCatalogItemSchema = typeof catalogItems.$inferInsert;

export type CatalogItemRow = CatalogItemSchema;
export type NewCatalogItemRow = NewCatalogItemSchema;
