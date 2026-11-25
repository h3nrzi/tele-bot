import Decimal from "decimal.js";
import { UsdAmount } from "@/core/shared/money.vo";
import type { ProviderProductDto } from "@/modules/provider/provider.client.interface";
import { ProviderBadResponseError } from "@/modules/provider/provider.errors";

export type MetadataKeyRenames = Record<string, string>;

const PRODUCT_ID_KEYS = ["id", "productId", "product_id", "serviceId", "service_id", "code"] as const;
const PRODUCT_NAME_KEYS = ["name", "title", "productName", "product_name"] as const;
const PRODUCT_DESC_KEYS = ["description", "desc", "details"] as const;
const PRODUCT_PRICE_KEYS = ["price", "priceUsd", "price_usd", "rawPriceUsd", "raw_price_usd", "cost", "rate"] as const;
const BOOLEAN_STOCK_KEYS = ["inStock", "in_stock", "isAvailable", "is_available"] as const;
const NUMERIC_STOCK_KEYS = ["stock", "quantity", "stockCount", "stock_count"] as const;

const CONSUMED_CORE_KEYS = new Set<string>([
	...PRODUCT_ID_KEYS,
	...PRODUCT_NAME_KEYS,
	...PRODUCT_DESC_KEYS,
	...PRODUCT_PRICE_KEYS,
	...BOOLEAN_STOCK_KEYS,
	...NUMERIC_STOCK_KEYS,
	"available",
	"status",
	"metadata",
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function findRawField(record: Record<string, unknown>, keys: readonly string[]): unknown {
	for (const key of keys) {
		const val = record[key];
		if (val !== undefined && val !== null && val !== "") {
			return val;
		}
	}
	return undefined;
}

function extractArrayEnvelope(data: unknown): unknown[] | undefined {
	if (Array.isArray(data)) {
		return data;
	}
	const root = asRecord(data);
	if (!root) {
		return undefined;
	}
	const nestedData = asRecord(root.data);
	const candidates = [
		root.products,
		root.services,
		root.items,
		root.data,
		root.result,
		nestedData?.products,
		nestedData?.services,
		nestedData?.items,
	];
	return candidates.find(Array.isArray);
}

function parseStockValue(val: unknown, allowNumericStrings: boolean): boolean | undefined {
	if (typeof val === "boolean") {
		return val;
	}
	if (typeof val === "number" && Number.isFinite(val)) {
		return val > 0;
	}
	if (typeof val === "string") {
		const lower = val.trim().toLowerCase();
		if (lower === "true") return true;
		if (lower === "false") return false;
		if (allowNumericStrings && lower !== "") {
			const parsed = Number(lower);
			if (!Number.isNaN(parsed)) {
				return parsed > 0;
			}
		}
	}
	return undefined;
}

function parseStockFlag(raw: Record<string, unknown>): boolean {
	for (const key of BOOLEAN_STOCK_KEYS) {
		const parsed = parseStockValue(raw[key], true);
		if (parsed !== undefined) {
			return parsed;
		}
	}

	const available = parseStockValue(raw.available, true);
	if (available !== undefined) {
		return available;
	}

	for (const key of NUMERIC_STOCK_KEYS) {
		const parsed = parseStockValue(raw[key], true);
		if (parsed !== undefined) {
			return parsed;
		}
	}

	if (typeof raw.status === "string") {
		const status = raw.status.trim().toLowerCase();
		if (status === "out_of_stock" || status === "unavailable" || status === "inactive" || status === "disabled") {
			return false;
		}
		if (status === "in_stock" || status === "available" || status === "active") {
			return true;
		}
	}

	return true;
}

function extractProductMetadata(
	raw: Record<string, unknown>,
	keyRenames: MetadataKeyRenames,
): Record<string, unknown> | null {
	const result: Record<string, unknown> = {};
	const explicitMetadata = asRecord(raw.metadata);
	if (explicitMetadata) {
		Object.assign(result, explicitMetadata);
	}

	for (const [key, value] of Object.entries(raw)) {
		if (CONSUMED_CORE_KEYS.has(key) || value === undefined || value === null || value === "") {
			continue;
		}
		const targetKey = keyRenames[key] ?? key;
		if (!(targetKey in result)) {
			result[targetKey] = value;
		}
	}

	return Object.keys(result).length > 0 ? result : null;
}

function normalizeCatalogItem(
	providerName: string,
	entry: unknown,
	index: number,
	metadataKeyRenames: MetadataKeyRenames,
): ProviderProductDto {
	const raw = asRecord(entry);
	if (!raw) {
		throw new ProviderBadResponseError(`${providerName} catalog item at index ${index} is not an object.`);
	}

	const rawId = findRawField(raw, PRODUCT_ID_KEYS);
	const externalProductId =
		typeof rawId === "string" ? rawId.trim() : typeof rawId === "number" && Number.isFinite(rawId) ? String(rawId) : "";
	if (!externalProductId) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item at index ${index} missing valid product identifier.`,
		);
	}

	const rawName = findRawField(raw, PRODUCT_NAME_KEYS);
	const name = typeof rawName === "string" ? rawName.trim() : "";
	if (!name) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' missing valid product name.`,
		);
	}

	const rawDesc = findRawField(raw, PRODUCT_DESC_KEYS);
	const description = typeof rawDesc === "string" && rawDesc.trim() !== "" ? rawDesc.trim() : null;

	const rawPrice = findRawField(raw, PRODUCT_PRICE_KEYS);
	if (rawPrice === undefined || (typeof rawPrice !== "number" && typeof rawPrice !== "string")) {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' missing valid price field.`,
		);
	}

	let rawPriceUsd: UsdAmount;
	try {
		const parsed = new Decimal(rawPrice);
		if (!parsed.isFinite() || parsed.lt(0)) {
			throw new Error("Invalid negative or non-finite price");
		}
		rawPriceUsd = new UsdAmount(parsed);
	} catch {
		throw new ProviderBadResponseError(
			`${providerName} catalog item '${externalProductId}' has invalid price '${rawPrice}'.`,
		);
	}

	return {
		externalProductId,
		name,
		description,
		rawPriceUsd,
		inStock: parseStockFlag(raw),
		metadata: extractProductMetadata(raw, metadataKeyRenames),
	};
}

/**
 * Extracts and normalizes a Provider catalog response payload into typed ProviderProductDto entries.
 */
export function normalizeProviderCatalog(
	providerName: string,
	data: unknown,
	metadataKeyRenames: MetadataKeyRenames = {},
): ProviderProductDto[] {
	const rawItems = extractArrayEnvelope(data);
	if (!rawItems) {
		throw new ProviderBadResponseError(
			`${providerName} catalog response missing product list array: ${JSON.stringify(data)}`,
		);
	}

	return rawItems.map((entry, index) => normalizeCatalogItem(providerName, entry, index, metadataKeyRenames));
}
