import type { Provider } from "@/modules/provider/provider.entity";
import type { ProviderSlug } from "@/modules/provider/provider.schema";

export interface CreateProviderData {
	slug: ProviderSlug;
	name: string;
	encryptedApiKey: string;
	baseUrl: string;
	defaultMarginPct: string;
	balanceThresholdUsd: string;
	rateLimitRpm?: number;
	isEnabled?: boolean;
}

export interface UpdateProviderData {
	name?: string;
	encryptedApiKey?: string;
	baseUrl?: string;
	defaultMarginPct?: string;
	balanceThresholdUsd?: string;
	rateLimitRpm?: number;
	isEnabled?: boolean;
	updatedAt?: Date;
}

export interface IProviderRepository<TExecutor = unknown> {
	findById(id: string, executor?: TExecutor): Promise<Provider | null>;
	findBySlug(slug: ProviderSlug | string, executor?: TExecutor): Promise<Provider | null>;
	listAll(executor?: TExecutor): Promise<Provider[]>;
	listEnabled(executor?: TExecutor): Promise<Provider[]>;
	insert(data: CreateProviderData, executor?: TExecutor): Promise<Provider>;
	update(id: string, data: UpdateProviderData, executor?: TExecutor): Promise<Provider | null>;
}
