# 08: Synchronous ProdSeller Key Fulfillment & Template Delivery

**What to build:** Extend the fulfillment strategy enum with `PROVIDER_FULFILLMENT` and implement instant, end-to-end automated purchase and delivery for ProdSeller license keys.

- Add `'PROVIDER_FULFILLMENT'` to `fulfillmentStrategyEnum`.
- In `OrderService`, when an order is placed for an item whose `fulfillmentStrategy` is `'PROVIDER_FULFILLMENT'`:
  - Execute a pre-flight balance check: call `client.getBalance()`. If the Provider Balance is below `balanceThresholdUsd`, abort order placement before debiting the Buyer, reject the order with a friendly message ("سرویس موقتاً در دسترس نیست"), and dispatch a low-balance alert to Admins.
  - Bypassing the manual Admin claim step, atomically debit the Buyer's Wallet, record the double-entry Ledger Transaction, insert the Order at `PLACED`, and immediately call `ProdSellerClient.purchase()`.
  - For instant responses: pass the raw payload (e.g. `deliveredKey`) through `ProviderResponseParser` to extract `{ key }`.
  - Pass the parsed variables into `DeliveryTemplateRenderer` to interpolate into `catalogItem.requirementConfig.deliveryTemplate`.
  - Transition the Order status directly to `FULFILLED`, save the rendered string in `orders.delivery_content`, and push the delivery message to the Buyer via Telegram.
  - Update the Admin notification for this order to display that it was fulfilled automatically.

**Blocked by:** 04 (Admin Provider Product Mapping & Delivery Template Configuration Flow), 05 (Admin Provider Registration & Configuration Management Flow)

**Status:** ready-for-agent

- [ ] Database schema includes `'PROVIDER_FULFILLMENT'` in `fulfillment_strategy` enum.
- [ ] Pre-flight Provider Balance guard rejects the purchase cleanly without debiting the Buyer if the supplier balance is insufficient.
- [ ] Buyer purchasing a ProdSeller key has their Wallet debited and Ledger Entry written atomically.
- [ ] Purchase request executes against ProdSeller API without requiring an Admin claim step.
- [ ] Delivery Template interpolates `{{key}}` and produces clean, formatted delivery text.
- [ ] Order transitions directly to `FULFILLED` with `delivery_content` persisted for audit.
- [ ] Buyer receives formatted license key in Telegram within seconds of confirming order.
- [ ] End-to-end integration tests verify wallet debits, mock API purchase call, template interpolation, and Telegram delivery.
