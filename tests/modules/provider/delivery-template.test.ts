import { describe, it, expect } from "vitest";
import {
	KNOWN_DELIVERY_PLACEHOLDERS,
	getProviderProductTemplateProfile,
	renderDeliveryTemplate,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
} from "@/modules/provider/delivery-template";

describe("DeliveryTemplate & Product Profile Engine", () => {
	describe("resolveProviderProductTemplateProfile()", () => {
		it("resolves PRODSELLER default products as LICENSE_KEY requiring {{key}}", () => {
			const profile = resolveProviderProductTemplateProfile("PRODSELLER", null);
			expect(profile.kind).toBe("LICENSE_KEY");
			expect(profile.allowedPlaceholders).toEqual(["key"]);
			expect(profile.defaultTemplate).toContain("{{key}}");
		});

		it("resolves PRODSELLER email-activation products as EMAIL_ACTIVATION", () => {
			const profile = resolveProviderProductTemplateProfile("PRODSELLER", {
				requiresEmailActivation: true,
			});
			expect(profile.kind).toBe("EMAIL_ACTIVATION");
			expect(profile.allowedPlaceholders).toContain("email");
			expect(profile.allowedPlaceholders).toContain("key");
		});

		it("resolves PIXVERIFY shop products as SHOP_ACCOUNT allowing {{email}}, {{password}}, {{totp}}", () => {
			const profile = resolveProviderProductTemplateProfile("PIXVERIFY", { serviceType: "shop" });
			expect(profile.kind).toBe("SHOP_ACCOUNT");
			expect(profile.allowedPlaceholders).toEqual(["email", "password", "totp", "key"]);
		});

		it("resolves PIXVERIFY verification products as VERIFICATION allowing {{result_url}} and {{email}}", () => {
			const profile = resolveProviderProductTemplateProfile("PIXVERIFY", {
				serviceType: "verification",
				verificationType: "GOOGLE_ONE",
			});
			expect(profile.kind).toBe("VERIFICATION");
			expect(profile.allowedPlaceholders).toContain("result_url");
			expect(profile.allowedPlaceholders).toContain("email");
			expect(profile.defaultTemplate).toContain("`{{result_url}}`");
		});

		it("retrieves explicit profile definitions via getProviderProductTemplateProfile()", () => {
			expect(getProviderProductTemplateProfile("SHOP_ACCOUNT").allowedPlaceholders).toContain("password");
			expect(getProviderProductTemplateProfile("LICENSE_KEY").allowedPlaceholders).toEqual(["key"]);
		});
	});

	describe("validateDeliveryTemplate()", () => {
		it("accepts custom markdown template containing recognized placeholders for LICENSE_KEY", () => {
			const result = validateDeliveryTemplate("🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`", ["key"]);
			expect(result).toEqual({
				valid: true,
				normalizedTemplate: "🎉 *سرویس تحویل شد:*\nکد فعال‌سازی: `{{key}}`",
				placeholders: ["key"],
			});
		});

		it("accepts multi-placeholder templates for SHOP_ACCOUNT even when optional {{totp}} is omitted", () => {
			const result = validateDeliveryTemplate("ایمیل: {{email}}\nرمز عبور: {{password}}", [
				"email",
				"password",
				"totp",
				"key",
			]);
			expect(result.valid).toBe(true);
			if (result.valid) {
				expect(result.placeholders).toEqual(["email", "password"]);
			}
		});

		it("rejects empty or whitespace-only templates", () => {
			const result = validateDeliveryTemplate("   \n  ", KNOWN_DELIVERY_PLACEHOLDERS);
			expect(result.valid).toBe(false);
			if (!result.valid) {
				expect(result.reason).toBe("EMPTY");
			}
		});

		it("rejects templates without any recognized placeholder", () => {
			const result = validateDeliveryTemplate("سفارش شما تکمیل شد!", ["key"]);
			expect(result.valid).toBe(false);
			if (!result.valid) {
				expect(result.reason).toBe("MISSING_PLACEHOLDER");
				expect(result.message).toContain("{{key}}");
			}
		});

		it("rejects templates containing unknown or unsupported placeholders for the product type", () => {
			const unknownTag = validateDeliveryTemplate("کد: {{key}} - {{bogus_var}}", ["key"]);
			expect(unknownTag.valid).toBe(false);
			if (!unknownTag.valid) {
				expect(unknownTag.reason).toBe("UNSUPPORTED_PLACEHOLDERS");
				expect(unknownTag.unsupportedPlaceholders).toEqual(["bogus_var"]);
			}

			const wrongTypeTag = validateDeliveryTemplate("ایمیل: {{email}}", ["key"]);
			expect(wrongTypeTag.valid).toBe(false);
			if (!wrongTypeTag.valid) {
				expect(wrongTypeTag.reason).toBe("UNSUPPORTED_PLACEHOLDERS");
				expect(wrongTypeTag.unsupportedPlaceholders).toEqual(["email"]);
			}
		});
	});

	describe("renderDeliveryTemplate()", () => {
		it("substitutes recognized placeholders including whitespace-padded tags", () => {
			const rendered = renderDeliveryTemplate("🎉 سرویس تحویل شد:\nکد فعال‌سازی: {{ key }}", {
				key: "WIN11-ABCD-1234",
			});
			expect(rendered).toBe("🎉 سرویس تحویل شد:\nکد فعال‌سازی: WIN11-ABCD-1234");
		});

		it("sanitizes missing optional variables without leaking raw {{...}} or undefined", () => {
			const rendered = renderDeliveryTemplate(
				"ایمیل: {{email}}\nرمز عبور: {{password}}\nکد تایید: {{totp}}\nلینک: {{result_url}}",
				{
					email: "buyer@example.com",
					password: "Secret#99",
				},
			);
			expect(rendered).toContain("ایمیل: buyer@example.com");
			expect(rendered).toContain("رمز عبور: Secret#99");
			expect(rendered).not.toContain("{{totp}}");
			expect(rendered).not.toContain("{{result_url}}");
			expect(rendered).not.toContain("undefined");
		});

		it("maps camelCase resultUrl onto {{result_url}} seamlessly", () => {
			const rendered = renderDeliveryTemplate("نتیجه: {{result_url}}", {
				resultUrl: "https://pixverify.shop/v/999",
			});
			expect(rendered).toBe("نتیجه: https://pixverify.shop/v/999");
		});
	});
});
