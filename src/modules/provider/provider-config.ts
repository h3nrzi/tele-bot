import Decimal from "decimal.js";
import { normalizeLocalizedDigits } from "@/core/shared/currency.utils";
import { providerSlugEnum, type ProviderSlug } from "@/modules/provider/provider.schema";

export interface ProviderDefaults {
	slug: ProviderSlug;
	defaultName: string;
	defaultBaseUrl: string;
	defaultMarginPct: string;
	defaultBalanceThresholdUsd: string;
	defaultRateLimitRpm: number;
}

export const ALL_PROVIDER_SLUGS: readonly ProviderSlug[] = providerSlugEnum.enumValues;

export const PROVIDER_DEFAULTS: Record<ProviderSlug, ProviderDefaults> = {
	PRODSELLER: {
		slug: "PRODSELLER",
		defaultName: "ProdSeller",
		defaultBaseUrl: "https://prodseller.com/v1",
		defaultMarginPct: "20.00",
		defaultBalanceThresholdUsd: "50.00",
		defaultRateLimitRpm: 60,
	},
	PIXVERIFY: {
		slug: "PIXVERIFY",
		defaultName: "PixVerify",
		defaultBaseUrl: "https://pixverify.shop/api/v1",
		defaultMarginPct: "25.00",
		defaultBalanceThresholdUsd: "50.00",
		defaultRateLimitRpm: 60,
	},
};

/**
 * Returns default configuration suggestions for a registered provider slug.
 */
export function getProviderDefaults(slug: ProviderSlug): ProviderDefaults {
	return PROVIDER_DEFAULTS[slug];
}

/**
 * Masks a sensitive API key so the full secret is never echoed in Telegram messages or previews.
 */
export function maskApiKey(rawKey: string): string {
	const trimmed = rawKey.trim();
	if (!trimmed) {
		return "";
	}
	if (trimmed.length <= 8) {
		return "••••";
	}
	if (trimmed.length <= 12) {
		return `${trimmed.slice(0, 3)}••••${trimmed.slice(-2)}`;
	}
	return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Validates and trims a Provider display name (1..100 chars).
 */
export function validateProviderName(rawName: string): string | null {
	const trimmed = rawName.trim();
	if (!trimmed || trimmed.length > 100) {
		return null;
	}
	return trimmed;
}

/**
 * Validates an HTTP/HTTPS Provider Base URL, stripping trailing slashes (max 255 chars).
 */
export function validateProviderBaseUrl(rawUrl: string): string | null {
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > 255) {
		return null;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return null;
		}
		if (!parsed.hostname) {
			return null;
		}
		const normalized = trimmed.replace(/\/+$/, "");
		return normalized.length <= 255 ? normalized : null;
	} catch {
		return null;
	}
}

/**
 * Normalizes and validates a Reseller Margin percentage string (0 to 999.99, max 2 decimals).
 * Supports Persian/Arabic digits, `%` / `٪` signs, commas, and whitespace.
 */
export function parseResellerMarginInput(rawInput: string | number | Decimal): string | null {
	const rawStr = typeof rawInput === "string" ? rawInput : rawInput.toString();
	const cleaned = normalizeLocalizedDigits(rawStr)
		.trim()
		.replace(/[%٪,\s_]/g, "");

	if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
		return null;
	}

	try {
		const dec = new Decimal(cleaned);
		if (!dec.isFinite() || dec.lt(0) || dec.gt("999.99")) {
			return null;
		}
		return dec.toFixed(2);
	} catch {
		return null;
	}
}

/**
 * Normalizes and validates a non-negative USD balance alert threshold (0.00+, max 2 decimals).
 * Supports Persian/Arabic digits, `$`, commas, and whitespace.
 */
export function parseBalanceThresholdInput(rawInput: string | number | Decimal): string | null {
	const rawStr = typeof rawInput === "string" ? rawInput : rawInput.toString();
	const cleaned = normalizeLocalizedDigits(rawStr)
		.trim()
		.replace(/[$,\s_]/g, "");

	if (!cleaned || !/^\d+(\.\d{1,2})?$/.test(cleaned)) {
		return null;
	}

	try {
		const dec = new Decimal(cleaned);
		if (!dec.isFinite() || dec.lt(0) || dec.gt("9999999999999999.99")) {
			return null;
		}
		return dec.toFixed(2);
	} catch {
		return null;
	}
}

/**
 * Normalizes and validates a positive integer rate limit in requests per minute (1..100000).
 */
export function parseRateLimitRpmInput(rawInput: string | number): number | null {
	const rawStr = typeof rawInput === "string" ? rawInput : String(rawInput);
	const cleaned = normalizeLocalizedDigits(rawStr)
		.trim()
		.replace(/[,\s_]/g, "");

	if (!cleaned || !/^\d+$/.test(cleaned)) {
		return null;
	}

	const num = Number(cleaned);
	if (!Number.isSafeInteger(num) || num < 1 || num > 100000) {
		return null;
	}
	return num;
}
