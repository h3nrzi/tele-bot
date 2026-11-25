import Decimal from "decimal.js";
import { UsdAmount, IrrAmount } from "@/core/shared/money.vo";

const PERSIAN_DIGITS = ["۰", "۱", "۲", "۳", "۴", "۵", "۶", "۷", "۸", "۹"] as const;
const ARABIC_DIGITS = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"] as const;

/**
 * Normalizes Persian (۰-۹) and Arabic (٠-٩) digits in a string to ASCII digits (0-9).
 */
export function normalizeLocalizedDigits(text: string): string {
	let normalized = text;
	for (let i = 0; i < 10; i++) {
		const p = PERSIAN_DIGITS[i];
		const a = ARABIC_DIGITS[i];
		if (p) normalized = normalized.replaceAll(p, String(i));
		if (a) normalized = normalized.replaceAll(a, String(i));
	}
	return normalized;
}

/**
 * Formats a USD amount string, Decimal, or UsdAmount into a standard USD currency string (e.g. '$0.00').
 */
export function formatUsd(amount: string | Decimal | UsdAmount): string {
	if (amount instanceof UsdAmount) {
		return amount.format();
	}
	const dec = amount instanceof Decimal ? amount : new Decimal(amount);
	return `$${dec.toFixed(2)}`;
}

/**
 * Formats an IRR amount (bigint, number, string, Decimal, or IrrAmount) as an integer with thousands separators (e.g. '62,000,000').
 */
export function formatIrr(amount: bigint | number | string | Decimal | IrrAmount): string {
	if (amount instanceof IrrAmount) {
		return amount.format();
	}
	let str: string;
	if (typeof amount === "bigint") {
		str = amount.toString();
	} else if (amount instanceof Decimal) {
		str = amount.toFixed(0);
	} else if (typeof amount === "number") {
		str = Math.round(amount).toString();
	} else {
		str = new Decimal(amount).toFixed(0);
	}

	const parts = str.split(".");
	parts[0] = parts[0]!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
	return parts[0]!;
}

/**
 * Computes round(usd_amount * irr_per_usd) using decimal.js and returns a bigint.
 */
export function computeIrrAmount(
	usdAmount: string | Decimal | UsdAmount,
	irrPerUsd: bigint | number | string | Decimal,
): bigint {
	const usd =
		usdAmount instanceof UsdAmount
			? usdAmount.toDecimal()
			: usdAmount instanceof Decimal
				? usdAmount
				: new Decimal(usdAmount);
	const rate = irrPerUsd instanceof Decimal ? irrPerUsd : new Decimal(irrPerUsd.toString());

	const computed = usd.times(rate).round();
	return BigInt(computed.toFixed(0));
}

/**
 * Calculates the buyer-facing exchange rate with spread applied:
 * buyer_rate = otc_irr_per_usd × (1 + spread_percent / 100), rounded to the nearest integer.
 */
export function calculateSpreadAdjustedRate(
	otcIrrPerUsd: bigint | number | string | Decimal,
	spreadPercent: number | string | Decimal,
): bigint {
	const otcDec = otcIrrPerUsd instanceof Decimal ? otcIrrPerUsd : new Decimal(otcIrrPerUsd.toString());
	const spreadDec = spreadPercent instanceof Decimal ? spreadPercent : new Decimal(spreadPercent.toString());

	const spreadFactor = new Decimal(1).plus(spreadDec.dividedBy(100));
	const buyerRateDec = otcDec.times(spreadFactor).round();
	return BigInt(buyerRateDec.toFixed(0));
}

export type ValidateTopUpAmountResult =
	| { valid: true; amountDecimal: Decimal; amountString: string }
	| {
			valid: false;
			error: "INVALID_FORMAT" | "BELOW_MIN" | "ABOVE_MAX" | "NON_POSITIVE";
			message: string;
	  };

/**
 * Validates a user-supplied USD top-up amount against configured min and max limits using decimal.js.
 */
export function validateTopUpAmount(
	rawAmount: string | Decimal | UsdAmount,
	limits: {
		minUsd: Decimal | string | UsdAmount;
		maxUsd: Decimal | string | UsdAmount;
	},
): ValidateTopUpAmountResult {
	const min =
		limits.minUsd instanceof UsdAmount
			? limits.minUsd.toDecimal()
			: limits.minUsd instanceof Decimal
				? limits.minUsd
				: new Decimal(limits.minUsd);
	const max =
		limits.maxUsd instanceof UsdAmount
			? limits.maxUsd.toDecimal()
			: limits.maxUsd instanceof Decimal
				? limits.maxUsd
				: new Decimal(limits.maxUsd);

	let dec: Decimal;
	try {
		if (rawAmount instanceof UsdAmount) {
			dec = rawAmount.toDecimal();
		} else if (typeof rawAmount === "string") {
			const trimmed = rawAmount.trim().replace(/^\$/, "");
			if (!trimmed) {
				return {
					valid: false,
					error: "INVALID_FORMAT",
					message: "فرمت مبلغ نامعتبر است. لطفاً یک عدد معتبر وارد کنید (مانند 50 یا 50.00).",
				};
			}
			dec = new Decimal(trimmed);
		} else {
			dec = rawAmount;
		}
	} catch {
		return {
			valid: false,
			error: "INVALID_FORMAT",
			message: "فرمت مبلغ نامعتبر است. لطفاً یک عدد معتبر وارد کنید (مانند 50 یا 50.00).",
		};
	}

	if (dec.isNaN()) {
		return {
			valid: false,
			error: "INVALID_FORMAT",
			message: "فرمت مبلغ نامعتبر است. لطفاً یک عدد معتبر وارد کنید (مانند 50 یا 50.00).",
		};
	}

	if (dec.lte(0) || dec.isNaN()) {
		return {
			valid: false,
			error: "BELOW_MIN",
			message: `حداقل مبلغ افزایش موجودی ${formatUsd(min)} است.`,
		};
	}

	if (dec.lt(min)) {
		return {
			valid: false,
			error: "BELOW_MIN",
			message: `حداقل مبلغ افزایش موجودی ${formatUsd(min)} است.`,
		};
	}

	if (dec.gt(max)) {
		return {
			valid: false,
			error: "ABOVE_MAX",
			message: `حداکثر مبلغ افزایش موجودی ${formatUsd(max)} است.`,
		};
	}

	return {
		valid: true,
		amountDecimal: dec,
		amountString: dec.toFixed(2),
	};
}
