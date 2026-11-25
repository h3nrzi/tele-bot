# 12: `PROVIDER_VERIFICATION` Requirement Collection & Encrypted Placement

**What to build:** Introduce the `PROVIDER_VERIFICATION` catalog type for services where the Buyer supplies their own account credentials (email, password, TOTP) for external activation (e.g. PixVerify Google One), encrypting all inputs at rest.

- Add `'PROVIDER_VERIFICATION'` to `catalogTypeEnum`.
- Implement a dedicated Buyer requirement conversation strategy for `PROVIDER_VERIFICATION`:
  - Interactively collects account credentials (email, password, and optional TOTP secret).
  - Validates email formatting and non-empty passwords.
- Encrypt sensitive credential fields at rest in `orders.buyer_inputs` using AES-256-GCM via the credential crypto service.
- Dispatch the encrypted credentials to the PixVerify Verification endpoint (`POST /verification/create`).
- Advance the Order to `PROCESSING`, saving the returned verification task ID in order metadata.
- Dispatch a receipt message to the Buyer confirming that their verification task has been safely queued.

**Blocked by:** 10 (Asynchronous Provider Poller & Job Success Fulfillment Engine)

**Status:** ready-for-agent

- [ ] Database schema includes `'PROVIDER_VERIFICATION'` in `catalog_type` enum.
- [ ] Buyer purchasing a verification product is guided through collecting email, password, and optional TOTP.
- [ ] Submitted credentials are encrypted at rest with AES-256-GCM in `orders.buyer_inputs` prior to committing the order.
- [ ] Decryption is restricted strictly to the service dispatching to the PixVerify API.
- [ ] PixVerify Verification API receives the credentials and returns a verification task ID.
- [ ] Order transitions to `PROCESSING` with the task ID linked for polling.
- [ ] Buyer receives an activation-in-progress message.
- [ ] Automated tests verify the requirement conversation, at-rest encryption, and provider API dispatch.
