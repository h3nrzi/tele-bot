import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { DrizzleProviderProductRepository } from "./provider-product.repository";
import { ProviderRegistry } from "./provider.registry";
import { ProviderService } from "./provider.service";
import { ProviderCatalogService } from "./provider-catalog.service";
import { ProviderMappingService } from "./provider-mapping.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
	});
	container.register(TOKENS.ProviderProductRepository, {
		useClass: DrizzleProviderProductRepository,
	});
	container.register(TOKENS.ProviderRegistry, {
		useValue: new ProviderRegistry(),
	});
	container.register(ProviderRegistry, {
		useToken: TOKENS.ProviderRegistry,
	});
	container.register(TOKENS.ProviderService, {
		useClass: ProviderService,
	});
	container.register(ProviderService, {
		useToken: TOKENS.ProviderService,
	});
	container.register(TOKENS.ProviderCatalogService, {
		useClass: ProviderCatalogService,
	});
	container.register(ProviderCatalogService, {
		useToken: TOKENS.ProviderCatalogService,
	});
	container.register(TOKENS.ProviderMappingService, {
		useClass: ProviderMappingService,
	});
	container.register(ProviderMappingService, {
		useToken: TOKENS.ProviderMappingService,
	});
}
