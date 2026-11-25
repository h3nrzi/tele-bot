import { injectable, inject } from "tsyringe";
import Decimal from "decimal.js";
import { TOKENS } from "@/core/di/tokens";
import type { DbExecutor } from "@/core/database/types";
import { UsdAmount } from "@/core/shared/money.vo";
import { normalizeLocalizedDigits } from "@/core/shared/currency.utils";
import type { CatalogItem, ProviderRequirementConfig } from "@/modules/catalog/catalog.entity";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { InvalidCatalogItemNameError } from "@/modules/catalog/catalog.errors";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderProduct } from "@/modules/provider/provider-product.entity";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import {
	InvalidDeliveryTemplateError,
	InvalidResellerMarginError,
	ProviderProductNotFoundError,
} from "@/modules/provider/provider.errors";
import {
	getProviderProductTemplateProfile,
	renderDeliveryTemplate,
	resolveProviderProductTemplateProfile,
	validateDeliveryTemplate,
	type ProviderProductProfileKind,
	type ProviderProductTemplateProfile,
} from "@/modules/provider/delivery-template";

export interface ProviderProductMappingSource {
	id: string;
	externalProductId: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount | string;
	inStock: boolean;
	metadata: Record<string, unknown> | null;
}

export interface ProviderMappingSource {
	id: string;
	slug: ProviderSlug;
	name: string;
	defaultMarginPct: Decimal | string;
}

export interface BuildMappingPreviewInput {
	product: ProviderProductMappingSource;
	provider: ProviderMappingSource;
	customName?: string | undefined;
	marginOverridePct?: string | number | Decimal | undefined;
	productType?: ProviderProductProfileKind | undefined;
	deliveryTemplate: string;
}

export interface ProviderMappingPreview {
	providerProductId: string;
	externalProductId: string;
	providerId: string;
	providerSlug: ProviderSlug;
	providerName: string;
	name: string;
	description: string | null;
	rawPriceUsd: UsdAmount;
	marginPct: string;
	isMarginOverride: boolean;
	buyerPriceUsd: UsdAmount;
	inStock: boolean;
	catalogType: "STATIC_DELIVERY";
	fulfillmentStrategy: "PROVIDER_FULFILLMENT";
	deliveryTemplate: string;
	renderedSample: string;
	profile: ProviderProductTemplateProfile;
}

export interface MapProviderProductInput {
	providerProductId: string;
	customName?: string | undefined;
	marginOverridePct?: string | number | Decimal | undefined;
	productType?: ProviderProductProfileKind | undefined;
	deliveryTemplate: string;
}

export interface MapProviderProductResult {
	catalogItem: CatalogItem;
	product: ProviderProduct;
	provider: Provider;
	preview: ProviderMappingPreview;
}

/**
 * Calculates buyer-facing USD price from raw wholesale price and Reseller Margin percentage:
 * `rawPriceUsd * (1 + marginPct / 100)`, rounded to 2 decimal places (ROUND_HALF_UP).
 */
export function calculateResellerPrice(
	rawPriceUsd: UsdAmount | Decimal | string,
	marginPct: Decimal | string | number,
): UsdAmount {
	const raw = rawPriceUsd instanceof UsdAmount ? rawPriceUsd.toDecimal() : new Decimal(rawPriceUsd);
	const margin = marginPct instanceof Decimal ? marginPct : new Decimal(marginPct);
	const multiplier = new Decimal(1).plus(margin.div(100));
	const buyerPrice = raw.times(multiplier).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
	return new UsdAmount(buyerPrice);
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

@injectable()
export class ProviderMappingService {
	constructor(
		@inject(TOKENS.ProviderCatalogService)
		private readonly providerCatalogService: ProviderCatalogService,
		@inject(TOKENS.CatalogService)
		private readonly catalogService: CatalogService,
	) {}

	/**
	 * Validates mapping configuration (name, margin, Delivery Template) and computes
	 * the buyer-facing USD price and rendered template sample without persisting anything.
	 */
	public buildMappingPreview(input: BuildMappingPreviewInput): ProviderMappingPreview {
		const { product, provider } = input;
		const name = (input.customName ?? product.name).trim();
		if (!name) {
			throw new InvalidCatalogItemNameError("Catalog item name cannot be empty.");
		}

		let marginPct: string;
		let isMarginOverride: boolean;
		if (input.marginOverridePct !== undefined) {
			const parsedMargin = parseResellerMarginInput(input.marginOverridePct);
			if (parsedMargin === null) {
				throw new InvalidResellerMarginError();
			}
			marginPct = parsedMargin;
			isMarginOverride = true;
		} else {
			marginPct = new Decimal(provider.defaultMarginPct).toFixed(2);
			isMarginOverride = false;
		}

		const rawPriceUsd =
			product.rawPriceUsd instanceof UsdAmount ? product.rawPriceUsd : new UsdAmount(product.rawPriceUsd);
		const buyerPriceUsd = calculateResellerPrice(rawPriceUsd, marginPct);

		if (buyerPriceUsd.toDecimal().lte(0)) {
			throw new InvalidResellerMarginError("Calculated buyer-facing USD price must be greater than $0.00.");
		}

		const profile = input.productType
			? getProviderProductTemplateProfile(input.productType)
			: resolveProviderProductTemplateProfile(provider.slug, product.metadata);
		const templateCheck = validateDeliveryTemplate(input.deliveryTemplate, profile.allowedPlaceholders);
		if (!templateCheck.valid) {
			throw new InvalidDeliveryTemplateError(templateCheck.message);
		}

		const renderedSample = renderDeliveryTemplate(templateCheck.normalizedTemplate, profile.sampleFields);

		return {
			providerProductId: product.id,
			externalProductId: product.externalProductId,
			providerId: provider.id,
			providerSlug: provider.slug,
			providerName: provider.name,
			name,
			description: product.description,
			rawPriceUsd,
			marginPct,
			isMarginOverride,
			buyerPriceUsd,
			inStock: product.inStock,
			catalogType: "STATIC_DELIVERY",
			fulfillmentStrategy: "PROVIDER_FULFILLMENT",
			deliveryTemplate: templateCheck.normalizedTemplate,
			renderedSample,
			profile,
		};
	}

	/**
	 * Links a cached ProviderProduct to a newly created active CatalogItem with
	 * `PROVIDER_FULFILLMENT` strategy, margin-derived USD price, and persisted Delivery Template.
	 */
	public async mapProductToCatalog(
		input: MapProviderProductInput,
		executor?: DbExecutor,
	): Promise<MapProviderProductResult> {
		const found = await this.providerCatalogService.getProductWithProvider(input.providerProductId, executor);
		if (!found) {
			throw new ProviderProductNotFoundError(input.providerProductId);
		}

		const { product, provider } = found;
		const preview = this.buildMappingPreview({
			product,
			provider,
			customName: input.customName,
			marginOverridePct: input.marginOverridePct,
			productType: input.productType,
			deliveryTemplate: input.deliveryTemplate,
		});

		const requirementConfig: ProviderRequirementConfig = {
			deliveryTemplate: preview.deliveryTemplate,
			...(preview.isMarginOverride ? { marginOverridePct: new Decimal(preview.marginPct).toNumber() } : {}),
		};

		const catalogItem = await this.catalogService.createCatalogItem(
			{
				name: preview.name,
				description: preview.description,
				usdPrice: preview.buyerPriceUsd,
				isActive: product.inStock,
				catalogType: preview.catalogType,
				fulfillmentStrategy: preview.fulfillmentStrategy,
				requirementConfig: requirementConfig as unknown as Record<string, unknown>,
				providerProductId: product.id,
			},
			executor,
		);

		return {
			catalogItem,
			product,
			provider,
			preview,
		};
	}
}
