# 05: Admin Provider Registration & Configuration Management Flow

**What to build:** Build the interactive Telegram Admin flows (and optional `.env` startup bootstrap) allowing an Admin to register and configure external Providers (`PRODSELLER`, `PIXVERIFY`) directly from Telegram without manual database edits or re-seeding.

- Enhance the `/providers` and `/provider_balance` Admin views so that:
  - When zero Providers are registered, instead of showing a dead-end empty message, `/providers` displays a setup prompt with an inline `[➕ افزودن ارائه‌دهنده]` button.
  - When one or more Providers exist, `/providers` includes `[➕ افزودن ارائه‌دهنده]` (when unregistered slugs remain) and per-provider management buttons (`[⚙️ مدیریت <Name>]`) alongside `[🔄 به‌روزرسانی]`.
- Implement an interactive Admin setup conversation to register a Provider:
  1. Select an unregistered Provider slug (`PRODSELLER` or `PIXVERIFY`).
  2. Prompt for display name (with default suggestion such as `ProdSeller` / `PixVerify`), API Base URL (defaulting to `https://prodseller.com/v1` or `https://pixverify.shop/api/v1`), API Key (immediately encrypted at rest using AES-256-GCM; delete the Admin's plaintext key message from chat history where supported and mask the key in previews), default Reseller Margin percentage (`defaultMarginPct`), Provider Balance alert threshold (`balanceThresholdUsd`), and rate limit (`rateLimitRpm`, default `60`).
  3. Show a masked summary preview and persist via `ProviderService.registerProvider()`.
- Implement per-provider management actions from `/providers`:
  - Toggle `isEnabled` (`✅ فعال‌سازی` / `⏸️ غیرفعال‌سازی`).
  - Update API key (masked input + chat deletion), Base URL, default Reseller Margin percentage, and Provider Balance threshold via `ProviderService.updateProvider()`.
- Support optional idempotent `.env` startup bootstrap (`PRODSELLER_API_KEY`, `PIXVERIFY_API_KEY`, plus optional `*_BASE_URL`, `*_DEFAULT_MARGIN_PCT`, `*_BALANCE_THRESHOLD_USD`) on bot startup: registers missing Providers automatically without overwriting Admin-edited database configurations.

**Blocked by:** 02 (PixVerify Client Adapter & Multi-Provider Balance Inspection)

**Status:** ready-for-agent

- [ ] Running `/providers` when zero Providers exist displays `[➕ افزودن ارائه‌دهنده]` so Admins can onboard suppliers from Telegram.
- [ ] Admin can complete the interactive conversation to register `PRODSELLER` or `PIXVERIFY` with AES-256-GCM encrypted API keys.
- [ ] Plaintext API key messages are deleted from Telegram chat history (best-effort) and never echoed in full in confirmation/preview messages.
- [ ] Admin can toggle `isEnabled` and update API key, Base URL, default Reseller Margin, and Provider Balance threshold for existing Providers.
- [ ] Newly registered Providers immediately appear in `/providers`, `/provider_balance`, and `/provider_catalog`.
- [ ] Optional `.env` bootstrap registers configured Providers idempotently on boot without overwriting existing rows.
- [ ] Non-Admin users are denied access to all provider registration and management commands/callbacks.
- [ ] End-to-end bot and service tests cover registration, key masking/encryption, updates, toggles, `.env` bootstrap, and `/provider_catalog` integration.
