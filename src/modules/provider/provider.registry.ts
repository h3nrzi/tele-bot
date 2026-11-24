import type { ProviderClient, ProviderClientConfig } from "@/modules/provider/provider.client.interface";
import type { ProviderSlug } from "@/modules/provider/provider.schema";
import { ProviderError } from "@/modules/provider/provider.errors";
import { ProdSellerClient } from "@/modules/provider/clients/prodseller.client";
import { PixVerifyClient } from "@/modules/provider/clients/pixverify.client";

export interface ProviderRegistryClientConfig extends ProviderClientConfig {
	fetchFn?: typeof fetch | undefined;
}

export type ProviderClientCreator = (config: ProviderRegistryClientConfig) => ProviderClient;

/**
 * Central registry mapping Provider slugs (PRODSELLER, PIXVERIFY, ...) to ProviderClient adapters.
 */
export class ProviderRegistry {
	private readonly factories = new Map<string, ProviderClientCreator>();

	constructor() {
		this.registerDefaultClients();
	}

	/**
	 * Creates an unpopulated registry without pre-registered provider adapters (useful for isolated tests).
	 */
	public static createEmpty(): ProviderRegistry {
		const registry = new ProviderRegistry();
		registry.factories.clear();
		return registry;
	}

	/**
	 * Registers or replaces the client factory for a given Provider slug.
	 */
	public register(slug: ProviderSlug | string, factory: ProviderClientCreator): this {
		const key = this.normalizeSlug(slug);
		if (!key) {
			throw new ProviderError("Provider slug cannot be empty.");
		}
		this.factories.set(key, factory);
		return this;
	}

	/**
	 * Returns true if a client factory is registered for the given Provider slug.
	 */
	public has(slug: ProviderSlug | string): boolean {
		const key = this.normalizeSlug(slug);
		return key !== "" && this.factories.has(key);
	}

	/**
	 * Lists all currently registered Provider slugs.
	 */
	public getRegisteredSlugs(): string[] {
		return Array.from(this.factories.keys());
	}

	/**
	 * Resolves and instantiates a ProviderClient for the given Provider slug.
	 */
	public resolve(slug: ProviderSlug | string, config: ProviderRegistryClientConfig): ProviderClient {
		const key = this.normalizeSlug(slug);
		const factory = this.factories.get(key);
		if (!factory) {
			throw new ProviderError(`No client implementation available for provider '${slug}'.`);
		}
		return factory(config);
	}

	private normalizeSlug(slug: string): string {
		return slug.trim().toUpperCase();
	}

	private registerDefaultClients(): void {
		this.register("PRODSELLER", (config) => new ProdSellerClient(config, config.fetchFn));
		this.register("PIXVERIFY", (config) => new PixVerifyClient(config, config.fetchFn));
	}
}
