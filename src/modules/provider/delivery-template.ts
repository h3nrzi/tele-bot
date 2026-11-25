import type { ProviderSlug } from "@/modules/provider/provider.schema";

export const KNOWN_DELIVERY_PLACEHOLDERS = ["key", "email", "password", "totp", "result_url"] as const;

export type DeliveryPlaceholder = (typeof KNOWN_DELIVERY_PLACEHOLDERS)[number];

export type ProviderProductProfileKind = "LICENSE_KEY" | "EMAIL_ACTIVATION" | "SHOP_ACCOUNT" | "VERIFICATION";

export interface ProviderProductTemplateProfile {
	kind: ProviderProductProfileKind;
	label: string;
	allowedPlaceholders: readonly DeliveryPlaceholder[];
	sampleFields: Partial<Record<DeliveryPlaceholder, string>>;
	defaultTemplate: string;
}

export type ValidateDeliveryTemplateResult =
	| { valid: true; normalizedTemplate: string; placeholders: DeliveryPlaceholder[] }
	| {
			valid: false;
			reason: "EMPTY" | "MISSING_PLACEHOLDER" | "UNSUPPORTED_PLACEHOLDERS";
			unsupportedPlaceholders?: string[] | undefined;
			message: string;
	  };

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

const PRODUCT_PROFILES: Record<ProviderProductProfileKind, ProviderProductTemplateProfile> = {
	LICENSE_KEY: {
		kind: "LICENSE_KEY",
		label: "لایسنس / کد فعال‌سازی",
		allowedPlaceholders: ["key"],
		sampleFields: {
			key: "XXXX-YYYY-ZZZZ-1234",
		},
		defaultTemplate: "🎉 سرویس تحویل شد:\nکد فعال‌سازی: `{{key}}`",
	},
	EMAIL_ACTIVATION: {
		kind: "EMAIL_ACTIVATION",
		label: "فعال‌سازی روی ایمیل",
		allowedPlaceholders: ["email", "key", "result_url"],
		sampleFields: {
			email: "buyer@example.com",
			key: "ACT-9F2A-7C1E",
			result_url: "https://prodseller.com/activate/sample",
		},
		defaultTemplate: "🎉 اشتراک شما فعال شد:\n📧 ایمیل: {{email}}\n🔑 کد پیگیری: `{{key}}`",
	},
	SHOP_ACCOUNT: {
		kind: "SHOP_ACCOUNT",
		label: "اکانت آماده",
		allowedPlaceholders: ["email", "password", "totp", "key"],
		sampleFields: {
			email: "account@example.com",
			password: "SamplePassword123!",
			totp: "JBSWY3DPEHPK3PXP",
			key: "account@example.com|SamplePassword123!|JBSWY3DPEHPK3PXP",
		},
		defaultTemplate:
			"🎉 اکانت شما آماده تحویل است:\n📧 ایمیل: {{email}}\n🔑 رمز عبور: {{password}}\n🔐 کد تایید: {{totp}}",
	},
	VERIFICATION: {
		kind: "VERIFICATION",
		label: "تایید حساب (Verification)",
		allowedPlaceholders: ["result_url", "email", "key"],
		sampleFields: {
			result_url: "https://pixverify.shop/verify/sample-123",
			email: "user@example.com",
			key: "VERIFIED-OK",
		},
		defaultTemplate: "✅ سرویس با موفقیت تایید شد:\n📧 ایمیل: {{email}}\n🔗 لینک نتیجه: `{{result_url}}`",
	},
};

export const ALL_PRODUCT_PROFILE_KINDS: readonly ProviderProductProfileKind[] = [
	"LICENSE_KEY",
	"EMAIL_ACTIVATION",
	"SHOP_ACCOUNT",
	"VERIFICATION",
];

/**
 * Returns the Delivery Template profile for an explicit product profile kind.
 */
export function getProviderProductTemplateProfile(kind: ProviderProductProfileKind): ProviderProductTemplateProfile {
	return PRODUCT_PROFILES[kind];
}

function readNormalizedStringFlag(
	metadata: Record<string, unknown> | null | undefined,
	key: string,
): string | undefined {
	const raw = metadata?.[key];
	return typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
}

/**
 * Resolves the Delivery Template profile (allowed placeholders, sample preview data, default template)
 * from a Provider's slug and cached ProviderProduct metadata.
 */
export function resolveProviderProductTemplateProfile(
	providerSlug: ProviderSlug,
	metadata?: Record<string, unknown> | null,
): ProviderProductTemplateProfile {
	const serviceType = readNormalizedStringFlag(metadata, "serviceType");
	const deliveryType = readNormalizedStringFlag(metadata, "deliveryType");
	const verificationType = readNormalizedStringFlag(metadata, "verificationType");
	const requiresEmailActivation = metadata?.requiresEmailActivation === true;

	if (serviceType === "verification" || Boolean(verificationType)) {
		return PRODUCT_PROFILES.VERIFICATION;
	}

	if (requiresEmailActivation || deliveryType === "async_activation") {
		return PRODUCT_PROFILES.EMAIL_ACTIVATION;
	}

	if (serviceType === "shop" || deliveryType === "account" || providerSlug === "PIXVERIFY") {
		return PRODUCT_PROFILES.SHOP_ACCOUNT;
	}

	return PRODUCT_PROFILES.LICENSE_KEY;
}

/**
 * Extracts unique normalized placeholder names from a template in order of appearance.
 */
export function extractTemplatePlaceholders(template: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();

	for (const match of template.matchAll(PLACEHOLDER_REGEX)) {
		const rawName = match[1];
		if (!rawName) continue;
		const normalized = rawName.toLowerCase();
		if (!seen.has(normalized)) {
			seen.add(normalized);
			found.push(normalized);
		}
	}

	return found;
}

/**
 * Formats an allowed placeholder list for Admin prompts (e.g. "`{{email}}`, `{{password}}`").
 */
export function formatAllowedPlaceholdersList(allowedPlaceholders: readonly DeliveryPlaceholder[]): string {
	return allowedPlaceholders.map((tag) => `\`{{${tag}}}\``).join("، ");
}

/**
 * Validates that a custom Delivery Template is non-empty, includes at least one allowed placeholder
 * for the target product type, and contains no unrecognized `{{...}}` tags.
 */
export function validateDeliveryTemplate(
	template: string,
	allowedPlaceholders: readonly DeliveryPlaceholder[],
): ValidateDeliveryTemplateResult {
	const trimmed = template.trim();
	if (!trimmed) {
		return {
			valid: false,
			reason: "EMPTY",
			message: "❌ قالب تحویل نمی‌تواند خالی باشد. لطفاً متن قالب را ارسال کنید.",
		};
	}

	const placeholders = extractTemplatePlaceholders(trimmed);
	const allowedSet = new Set<string>(allowedPlaceholders);
	const unsupported = placeholders.filter((tag) => !allowedSet.has(tag));

	if (unsupported.length > 0) {
		const badTags = unsupported.map((tag) => `\`{{${tag}}}\``).join("، ");
		return {
			valid: false,
			reason: "UNSUPPORTED_PLACEHOLDERS",
			unsupportedPlaceholders: unsupported,
			message:
				`❌ متغیرهای ${badTags} برای این نوع محصول مجاز نیستند.\n` +
				`متغیرهای مجاز: ${formatAllowedPlaceholdersList(allowedPlaceholders)}`,
		};
	}

	if (placeholders.length === 0) {
		return {
			valid: false,
			reason: "MISSING_PLACEHOLDER",
			message:
				`❌ قالب تحویل باید حداقل شامل یکی از متغیرهای مجاز این محصول باشد:\n` +
				`${formatAllowedPlaceholdersList(allowedPlaceholders)}`,
		};
	}

	return {
		valid: true,
		normalizedTemplate: trimmed,
		placeholders: placeholders as DeliveryPlaceholder[],
	};
}

function buildNormalizedFieldMap(fields: Record<string, string | undefined | null>): Record<string, string> {
	const map: Record<string, string> = {};
	for (const [key, value] of Object.entries(fields)) {
		if (typeof value !== "string") continue;
		const trimmed = value.trim();
		if (!trimmed) continue;
		const normalizedKey = key.toLowerCase();
		map[normalizedKey] = trimmed;
		if (key === "resultUrl" && !map.result_url) {
			map.result_url = trimmed;
		}
	}
	return map;
}

/**
 * Substitutes parsed Provider response fields into a Delivery Template and sanitizes unmapped variables.
 */
export function renderDeliveryTemplate(template: string, fields: Record<string, string | undefined | null>): string {
	const normalizedFields = buildNormalizedFieldMap(fields);

	const replaced = template.replace(PLACEHOLDER_REGEX, (_fullMatch, rawName: string) => {
		const key = rawName.toLowerCase();
		return normalizedFields[key] ?? "";
	});

	return replaced
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
