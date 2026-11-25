import type { UsdAmount } from "@/core/shared/money.vo";
import type {
	ProviderClient,
	ProviderClientConfig,
	ProviderProductDto,
} from "@/modules/provider/provider.client.interface";
import { ProviderHttpClient } from "@/modules/provider/clients/provider-http";
import { normalizeProviderCatalog, type MetadataKeyRenames } from "@/modules/provider/clients/catalog-normalizer";

export type ProdSellerClientConfig = ProviderClientConfig;

const PRODSELLER_METADATA_RENAMES: MetadataKeyRenames = {
	requires_email_activation: "requiresEmailActivation",
	delivery_type: "deliveryType",
};

export class ProdSellerClient implements ProviderClient {
	private static readonly DEFAULT_BASE_URL = "https://prodseller.com/v1";
	private readonly http: ProviderHttpClient;

	constructor(config: ProdSellerClientConfig, fetchFn?: typeof fetch) {
		this.http = new ProviderHttpClient({
			...config,
			providerName: "ProdSeller",
			defaultBaseUrl: ProdSellerClient.DEFAULT_BASE_URL,
			fetchFn,
		});
	}

	/**
	 * Fetches the current live balance in USD/USDT from ProdSeller (GET /balance).
	 */
	public async getBalance(): Promise<UsdAmount> {
		const data = await this.http.requestJson("/balance", {
			method: "GET",
		});
		return this.http.extractUsdBalance(data);
	}

	/**
	 * Fetches and normalizes the ProdSeller product catalog (GET /products).
	 */
	public async fetchCatalog(): Promise<ProviderProductDto[]> {
		const data = await this.http.requestJson("/products", {
			method: "GET",
		});
		return normalizeProviderCatalog("ProdSeller", data, PRODSELLER_METADATA_RENAMES);
	}
}
