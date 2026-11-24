# 09: Asynchronous Provider Poller & Job Success Fulfillment Engine

**What to build:** Build the asynchronous execution path and background Provider Poller worker to track in-flight provider jobs (e.g. ProdSeller email activation) and automatically fulfill orders when the supplier finishes.

- When a provider purchase call returns an asynchronous pending state with an external job ID (instead of immediate credentials):
  - Transition the Order from `PLACED` to `PROCESSING`.
  - Store the external job ID and supplier metadata in `orders.metadata` or dedicated fields.
  - Send an in-progress notice to the Buyer explaining that their service activation is currently being processed by the system.
- Build the `ProviderPoller` cron worker (polling interval: 10 seconds):
  - Query all orders in `PROCESSING` status with `fulfillmentStrategySnapshot = 'PROVIDER_FULFILLMENT'`.
  - For each in-flight order, call `client.checkOrderStatus(jobId)` against the appropriate provider API.
  - When the provider reports terminal success (`status = 'completed'` or `'success'`):
    - Extract credentials from the completion payload using `ProviderResponseParser`.
    - Render the item's Delivery Template using `DeliveryTemplateRenderer`.
    - Update the Order to `FULFILLED`, save the rendered text in `deliveryContent`, set `fulfilledAt = now()`.
    - Dispatch a Telegram delivery push message to the Buyer.

**Blocked by:** 07 (Synchronous ProdSeller Key Fulfillment & Template Delivery)

**Status:** ready-for-agent

- [ ] Provider purchase returning an async job ID transitions the Order to `PROCESSING` with the job ID saved.
- [ ] Buyer receives an informative initial confirmation indicating that activation is in progress.
- [ ] `ProviderPoller` runs every 10 seconds and identifies all in-flight async orders.
- [ ] Status query fetches job results from mock provider endpoints.
- [ ] On provider job success, the Poller parses credentials, populates the Delivery Template, and marks the Order `FULFILLED`.
- [ ] Final fulfillment notification with credentials is sent to the Buyer via Telegram.
- [ ] Automated integration tests verify the end-to-end async transition from `PLACED` → `PROCESSING` → `FULFILLED`.
