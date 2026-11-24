import type { DependencyContainer } from "tsyringe";
import { TOKENS } from "@/core/di/tokens";
import { DrizzleProviderRepository } from "./provider.repository";
import { ProviderService } from "./provider.service";

export function registerProviderModule(container: DependencyContainer): void {
	container.register(TOKENS.ProviderRepository, {
		useClass: DrizzleProviderRepository,
	});
	container.register(TOKENS.ProviderService, {
		useClass: ProviderService,
	});
}
