import type { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderClient,
	ProviderClientConfig,
	ProviderProductDto,
} from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";
import { normalizeProviderCatalog, type MetadataKeyRenames } from "@/modules/provider/clients/catalog-normalizer";

export type PixVerifyClientConfig = ProviderClientConfig;

const PIXVERIFY_METADATA_RENAMES: MetadataKeyRenames = {
	service_type: "serviceType",
	type: "serviceType",
	verification_type: "verificationType",
};

export class PixVerifyClient implements ProviderClient {
	private static readonly DEFAULT_BASE_URL = "https://pixverify.shop/api/v1";
	private readonly http: ProviderHttpClient;

	constructor(config: PixVerifyClientConfig, fetchFn?: typeof fetch) {
		this.http = new ProviderHttpClient({
			...config,
			providerName: "PixVerify",
			defaultBaseUrl: PixVerifyClient.DEFAULT_BASE_URL,
			fetchFn,
		});
	}

	/**
	 * Fetches the current live balance in USD/USDT from PixVerify (GET /profile).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const data = await this.http.requestJson("/profile", {
			method: "GET",
		});
		return this.http.extractUsdBalance(data);
	}

	/**
	 * Fetches and normalizes the PixVerify shop & verification catalog (GET /products).
	 */
	public async fetchCatalog(): Promise<ProviderProductDto[]> {
		const data = await this.http.requestJson("/products", {
			method: "GET",
		});
		return normalizeProviderCatalog("PixVerify", data, PIXVERIFY_METADATA_RENAMES);
	}
}
