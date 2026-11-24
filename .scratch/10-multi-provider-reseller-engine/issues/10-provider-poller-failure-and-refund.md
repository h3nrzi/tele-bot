# 10: Provider Poller Failure Handling, Timeout & Double-Entry Refund Engine

**What to build:** Implement automated failure handling, retry budget management, and atomic double-entry wallet refunds in the Provider Poller when an async provider order fails or times out.

- In `ProviderPoller`, maintain a polling retry counter and timeout budget (maximum 10 polling attempts over 30 minutes).
- Detect terminal supplier failure:
  - Explicit supplier rejection or failure status (`status = 'failed'`, `'rejected'`, `'cancelled'`).
  - Polling retry budget exhaustion or timeout without completion.
- When an in-flight order fails or times out:
  - Transition Order to `REJECTED`, setting `rejectedAt = now()`.
  - Atomically execute a double-entry refund Ledger Transaction: credit `BUYER_WALLET` with `usdPriceSnapshot` and debit `SYSTEM_CASH`, updating the Buyer's `Available Balance`.
  - Dispatch an Admin Telegram alert detailing the order ID, external provider job ID, and internal failure code.
  - Send a friendly cancellation notification to the Buyer ("سفارش شما به دلیل عدم پاسخ‌دهی تامین‌کننده لغو شد و مبلغ به کیف پول شما بازگشت داده شد"), strictly masking internal provider error details and vendor URLs.

**Blocked by:** 09 (Asynchronous Provider Poller & Job Success Fulfillment Engine)

**Status:** ready-for-agent

- [ ] Poller tracks poll counts and timestamps, asserting the retry budget of 10 attempts over 30 minutes.
- [ ] Explicit failure responses from provider APIs trigger immediate rejection.
- [ ] Exhaustion of retry attempts triggers timeout rejection.
- [ ] Wallet refund is executed atomically through double-entry ledger entries balancing `BUYER_WALLET` and `SYSTEM_CASH`.
- [ ] Buyer Available Balance is restored immediately and verified.
- [ ] Admins receive an operational alert with failure context and job ID.
- [ ] Buyer receives a friendly refund notification without exposing raw provider errors or technical details.
- [ ] Automated tests verify failure triggers, ledger balance neutrality, and notification dispatches.
