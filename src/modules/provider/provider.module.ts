import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { ProviderRegistry } from "./provider.registry";
import { ProviderService } from "./provider.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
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
}
