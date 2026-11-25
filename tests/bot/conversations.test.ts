import "reflect-metadata";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bot } from "grammy";
import type { DependencyContainer } from "tsyringe";
import type { BotContext } from "@/bot/context";
import { registerConversations } from "@/bot/conversations";
import { TopUpLimits } from "@/modules/top-up/top-up.limits.vo";
import { BankAccountService } from "@/modules/bank-account/bank-account.service";
import { TopUpService } from "@/modules/top-up/top-up.service";
import { BuyerService } from "@/modules/buyer/buyer.service";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { OrderService } from "@/modules/order/order.service";
import { ExchangeRateService } from "@/modules/exchange-rate/services/exchange-rate.service";
import { ExchangeRateConfigService } from "@/modules/exchange-rate/services/exchange-rate-config.service";

import { SETRATE_CONVERSATION_ID } from "@/bot/admin/conversations/set-rate.conversation";
import { SPREAD_CONVERSATION_ID } from "@/bot/admin/conversations/spread.conversation";
import { SETCARD_CONVERSATION_ID } from "@/bot/admin/conversations/set-card.conversation";
import { TOPUP_CONVERSATION_ID } from "@/bot/buyer/top-up.conversation";
import { REJECT_CONVERSATION_ID } from "@/bot/admin/conversations/reject.conversation";
import {
	ADD_CATALOG_ITEM_CONVERSATION_ID,
	EDIT_CATALOG_ITEM_CONVERSATION_ID,
} from "@/bot/admin/conversations/catalog.conversation";
import { FULFIL_ORDER_CONVERSATION_ID } from "@/bot/admin/conversations/fulfil.conversation";
import { REJECT_ORDER_CONVERSATION_ID } from "@/bot/admin/conversations/order-reject.conversation";
import { COLLECT_ORDER_REQUIREMENTS_CONVERSATION_ID } from "@/bot/buyer/conversations/order-requirements.conversation";
import { MAP_PROVIDER_PRODUCT_CONVERSATION_ID } from "@/bot/admin/conversations/provider-mapping.conversation";
import { REGISTER_PROVIDER_CONVERSATION_ID } from "@/bot/admin/conversations/provider-register.conversation";
import { EDIT_PROVIDER_FIELD_CONVERSATION_ID } from "@/bot/admin/conversations/provider-edit.conversation";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderMappingService } from "@/modules/provider/provider-mapping.service";
import { ProviderService } from "@/modules/provider/provider.service";

vi.mock("@grammyjs/conversations", () => ({
	createConversation: vi.fn((_builder: unknown, options: { id: string } | string) => {
		const id = typeof options === "string" ? options : options?.id;
		return Object.assign(vi.fn(), { id });
	}),
}));

describe("registerConversations", () => {
	const expectedConversationIds = [
		SETRATE_CONVERSATION_ID,
		SPREAD_CONVERSATION_ID,
		SETCARD_CONVERSATION_ID,
		TOPUP_CONVERSATION_ID,
		REJECT_CONVERSATION_ID,
		ADD_CATALOG_ITEM_CONVERSATION_ID,
		EDIT_CATALOG_ITEM_CONVERSATION_ID,
		FULFIL_ORDER_CONVERSATION_ID,
		REJECT_ORDER_CONVERSATION_ID,
		COLLECT_ORDER_REQUIREMENTS_CONVERSATION_ID,
		MAP_PROVIDER_PRODUCT_CONVERSATION_ID,
		REGISTER_PROVIDER_CONVERSATION_ID,
		EDIT_PROVIDER_FIELD_CONVERSATION_ID,
	];

	let useSpy: ReturnType<typeof vi.fn>;
	let mockBot: Bot<BotContext>;
	let mockContainer: DependencyContainer;
	let mockLimits: TopUpLimits;

	beforeEach(() => {
		vi.clearAllMocks();

		useSpy = vi.fn();
		mockBot = {
			use: useSpy,
		} as unknown as Bot<BotContext>;

		const mockServices = new Map<unknown, unknown>([
			[ExchangeRateService, {}],
			[ExchangeRateConfigService, {}],
			[BankAccountService, {}],
			[TopUpService, {}],
			[BuyerService, {}],
			[CatalogService, {}],
			[OrderService, {}],
			[ProviderCatalogService, {}],
			[ProviderMappingService, {}],
			[ProviderService, {}],
		]);

		mockContainer = {
			resolve: vi.fn((token: unknown) => mockServices.get(token) ?? {}),
		} as unknown as DependencyContainer;

		mockLimits = new TopUpLimits("10.00", "1000.00", 30);
	});

	it("calls bot.use thirteen times with handlers bearing expected conversation IDs", () => {
		registerConversations(mockBot, mockContainer, mockLimits);

		// 1. Assert bot.use was called thirteen times
		expect(useSpy).toHaveBeenCalledTimes(13);

		// 2. Assert each call received a handler whose conversation ID matches expected IDs
		const registeredIds = useSpy.mock.calls.map(([handler]) => handler.id);
		expect(registeredIds).toEqual(expectedConversationIds);

		// 3. Assert minimal mock container stubbed service resolutions used by each factory
		expect(mockContainer.resolve).toHaveBeenCalledWith(ExchangeRateService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(ExchangeRateConfigService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(BankAccountService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(TopUpService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(BuyerService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(CatalogService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(OrderService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(ProviderCatalogService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(ProviderMappingService);
		expect(mockContainer.resolve).toHaveBeenCalledWith(ProviderService);
	});
});
