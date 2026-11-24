# 02: PixVerify Client Adapter & Multi-Provider Balance Inspection

**What to build:** Implement the second provider client adapter for PixVerify and wire up a unified multi-provider client registry, allowing Admins to inspect live balances and operational health across all integrated providers.

- Support registering `PIXVERIFY` as a provider with encrypted API key.
- Implement the `ProviderClient` contract for PixVerify: outbound authentication using `X-API-Key`, custom base URL handling, error mapping, and live balance retrieval (`getBalance()`).
- Register provider clients in a central `ProviderRegistry` keyed by Provider slug (`PRODSELLER`, `PIXVERIFY`).
- Update the Admin `/providers` and `/provider_balance` commands to display all enabled providers, query their balances concurrently, and highlight any provider whose balance is beneath its configured safety threshold.

**Blocked by:** 01 (Provider Data Model, Encrypted Key Storage & ProdSeller Client Adapter)

**Status:** ready-for-agent

- [ ] `PixVerifyClient` integrates into the `ProviderClient` interface and successfully fetches balance from mock PixVerify API endpoints.
- [ ] Outbound HTTP authentication headers and error mapping (401, 403, 429, 500) operate reliably.
- [ ] `ProviderRegistry` resolves provider client instances dynamically by slug.
- [ ] Admin `/providers` command lists both ProdSeller and PixVerify with their respective live balance and enabled status.
- [ ] Low-balance threshold warning correctly flags any provider under its designated minimum balance.
- [ ] Automated tests cover both clients and the multi-provider Admin Telegram command.
