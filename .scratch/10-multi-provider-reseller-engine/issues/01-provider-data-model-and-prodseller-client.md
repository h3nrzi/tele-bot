# 01: Provider Data Model, Encrypted Key Storage & ProdSeller Client Adapter

**What to build:** Establish the Provider data model, encrypted API credential storage, and the first HTTP provider client adapter for ProdSeller, enabling Admins to inspect supplier status and live balance from Telegram.

- Create the `providers` table to record external digital goods suppliers (`slug`, `name`, `encryptedApiKey`, `baseUrl`, `defaultMarginPct`, `balanceThresholdUsd`, `rateLimitRpm`, `isEnabled`, timestamps) with unique constraint on `slug`.
- Seed or support registering `PRODSELLER` as a known provider.
- Store provider API credentials encrypted at rest using AES-256-GCM authenticated encryption via the credential crypto service.
- Implement the `ProviderClient` contract for ProdSeller: authenticate outbound requests using the `X-API-Key` header, handle error codes (401 unauthorized, 429 rate limit, 500 error), and fetch the live USDT/credit balance (`getBalance()`).
- Add an Admin Telegram command (`/providers` or `/provider_balance`) allowing Admins to view registered provider configurations and retrieve the live ProdSeller balance, dispatching a warning alert when balance is below the configured threshold.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Database schema includes the `providers` table and migrations apply cleanly.
- [ ] Provider API keys are stored encrypted at rest with AES-256-GCM and decrypted seamlessly when making outbound requests.
- [ ] Missing or corrupted encryption key/ciphertext fails safely with domain error.
- [ ] `ProdSellerClient` fetches current balance from mock API, correctly handling network timeouts, invalid keys, and rate limits.
- [ ] Admin running `/providers` or `/provider_balance` receives an overview of registered providers and live ProdSeller balance.
- [ ] An alert warning is shown if the live balance is below `balanceThresholdUsd`.
- [ ] All automated tests pass with comprehensive unit and integration coverage.
