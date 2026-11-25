import type { Bot, Context } from "grammy";
import { createConversation, type ConversationBuilder } from "@grammyjs/conversations";
import type { DependencyContainer } from "tsyringe";
import type { BotContext } from "@/bot/context";
import type { TopUpLimits } from "@/modules/top-up/top-up.limits.vo";
import { BankAccountService } from "@/modules/bank-account/bank-account.service";
import { TopUpService } from "@/modules/top-up/top-up.service";
import { BuyerService } from "@/modules/buyer/buyer.service";
import { CatalogService } from "@/modules/catalog/catalog.service";
import { OrderService } from "@/modules/order/order.service";
import { ExchangeRateService } from "@/modules/exchange-rate/services/exchange-rate.service";
import { ExchangeRateConfigService } from "@/modules/exchange-rate/services/exchange-rate-config.service";
import { TOKENS } from "@/core/di/tokens";

import { createSetCardConversation, SETCARD_CONVERSATION_ID } from "@/bot/admin/conversations/set-card.conversation";
import { createSetRateConversation, SETRATE_CONVERSATION_ID } from "@/bot/admin/conversations/set-rate.conversation";
import { createSpreadConversation, SPREAD_CONVERSATION_ID } from "@/bot/admin/conversations/spread.conversation";
import { createTopUpConversation, TOPUP_CONVERSATION_ID } from "@/bot/buyer/top-up.conversation";
import { createRejectConversation, REJECT_CONVERSATION_ID } from "@/bot/admin/conversations/reject.conversation";
import {
	createAddCatalogItemConversation,
	ADD_CATALOG_ITEM_CONVERSATION_ID,
	createEditCatalogItemConversation,
	EDIT_CATALOG_ITEM_CONVERSATION_ID,
} from "@/bot/admin/conversations/catalog.conversation";
import {
	createFulfilOrderConversation,
	FULFIL_ORDER_CONVERSATION_ID,
} from "@/bot/admin/conversations/fulfil.conversation";
import {
	createRejectOrderConversation,
	REJECT_ORDER_CONVERSATION_ID,
} from "@/bot/admin/conversations/order-reject.conversation";
import { WalletService } from "@/modules/wallet/wallet.service";
import { CredentialCryptoService } from "@/core/crypto/credential-crypto.service";
import {
	createCollectOrderRequirementsConversation,
	COLLECT_ORDER_REQUIREMENTS_CONVERSATION_ID,
} from "@/bot/buyer/conversations/order-requirements.conversation";
import {
	createProviderMappingConversation,
	MAP_PROVIDER_PRODUCT_CONVERSATION_ID,
} from "@/bot/admin/conversations/provider-mapping.conversation";
import {
	createProviderRegisterConversation,
	REGISTER_PROVIDER_CONVERSATION_ID,
} from "@/bot/admin/conversations/provider-register.conversation";
import {
	createProviderEditConversation,
	EDIT_PROVIDER_FIELD_CONVERSATION_ID,
} from "@/bot/admin/conversations/provider-edit.conversation";
import { ProviderCatalogService } from "@/modules/provider/provider-catalog.service";
import { ProviderMappingService } from "@/modules/provider/provider-mapping.service";
import { ProviderService } from "@/modules/provider/provider.service";

interface ConversationDescriptor {
	id: string;
	factory: (
		container: DependencyContainer,
		limits?: TopUpLimits,
		adminIds?: string | Set<bigint>,
	) => ConversationBuilder<BotContext, Context>;
}

const conversationDescriptors: readonly ConversationDescriptor[] = [
	{
		id: SETRATE_CONVERSATION_ID,
		factory: (container) =>
			createSetRateConversation(container.resolve(ExchangeRateService), container.resolve(ExchangeRateConfigService)),
	},
	{
		id: SPREAD_CONVERSATION_ID,
		factory: (container) => createSpreadConversation(container.resolve(ExchangeRateConfigService)),
	},
	{
		id: SETCARD_CONVERSATION_ID,
		factory: (container) => createSetCardConversation(container.resolve(BankAccountService)),
	},
	{
		id: TOPUP_CONVERSATION_ID,
		factory: (container, limits) =>
			createTopUpConversation(
				container.resolve(TopUpService),
				container.resolve(BuyerService),
				container.resolve(BankAccountService),
				limits,
			),
	},
	{
		id: REJECT_CONVERSATION_ID,
		factory: (container) => createRejectConversation(container.resolve(TopUpService)),
	},
	{
		id: ADD_CATALOG_ITEM_CONVERSATION_ID,
		factory: (container) => createAddCatalogItemConversation(container.resolve(CatalogService)),
	},
	{
		id: EDIT_CATALOG_ITEM_CONVERSATION_ID,
		factory: (container) => createEditCatalogItemConversation(container.resolve(CatalogService)),
	},
	{
		id: FULFIL_ORDER_CONVERSATION_ID,
		factory: (container) => createFulfilOrderConversation(container.resolve(OrderService)),
	},
	{
		id: REJECT_ORDER_CONVERSATION_ID,
		factory: (container) => createRejectOrderConversation(container.resolve(OrderService)),
	},
	{
		id: COLLECT_ORDER_REQUIREMENTS_CONVERSATION_ID,
		factory: (container) =>
			createCollectOrderRequirementsConversation(
				container.resolve(OrderService),
				container.resolve(CatalogService),
				container.resolve(BuyerService),
				container.resolve(WalletService),
				container.resolve(TOKENS.CredentialCryptoService),
			),
	},
	{
		id: MAP_PROVIDER_PRODUCT_CONVERSATION_ID,
		factory: (container) =>
			createProviderMappingConversation(
				container.resolve(ProviderCatalogService),
				container.resolve(ProviderMappingService),
			),
	},
	{
		id: REGISTER_PROVIDER_CONVERSATION_ID,
		factory: (container, _limits, adminIds) =>
			createProviderRegisterConversation(container.resolve(ProviderService), adminIds),
	},
	{
		id: EDIT_PROVIDER_FIELD_CONVERSATION_ID,
		factory: (container, _limits, adminIds) =>
			createProviderEditConversation(container.resolve(ProviderService), adminIds),
	},
];

/**
 * Registers all conversations with the bot using their respective descriptors.
 */
export function registerConversations(
	bot: Bot<BotContext>,
	container: DependencyContainer,
	limits?: TopUpLimits,
	adminIds?: string | Set<bigint>,
): void {
	for (const descriptor of conversationDescriptors) {
		bot.use(
			createConversation<BotContext, Context>(descriptor.factory(container, limits, adminIds), {
				id: descriptor.id,
			}),
		);
	}
}
