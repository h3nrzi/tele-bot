# 12: Terminal Credential Purge Lifecycle & Account Hub Verification Visibility

**What to build:** Enforce the post-terminal credential purge lifecycle for `PROVIDER_VERIFICATION` orders and present dedicated verification status cards in the Buyer Account Hub.

- Implement an automatic post-terminal credential purge hook in `OrderService` and `ProviderPoller`:
  - As soon as a `PROVIDER_VERIFICATION` order transitions to any terminal state (`FULFILLED`, `REJECTED`, or `CANCELLED`), permanently overwrite `orders.buyer_inputs` with `null` in the database.
  - Assert that zero plaintext or ciphertext passwords or TOTP secrets remain stored in `orders.buyer_inputs` once an order terminates.
  - Preserve any completion confirmation, activation summary, or delivery token in `orders.delivery_content` for permanent auditability.
- Enhance the Buyer Account Hub order detail view (`buildOrderDetailView`):
  - Recognize `PROVIDER_VERIFICATION` orders.
  - While in `PROCESSING`, display that third-party verification is currently active and in progress.
  - Once terminated, display a confirmation notice stating that customer account credentials have been securely purged from the system (`🔒 اطلاعات حساس با موفقیت امحا شد`).
  - Display the final activation result or verification URL from `delivery_content`.

**Blocked by:** 11 (`PROVIDER_VERIFICATION` Requirement Collection & Encrypted Placement)

**Status:** ready-for-agent

- [ ] Transitioning a `PROVIDER_VERIFICATION` order to `FULFILLED` permanently sets `orders.buyer_inputs = null`.
- [ ] Transitioning a `PROVIDER_VERIFICATION` order to `REJECTED` permanently sets `orders.buyer_inputs = null`.
- [ ] Transitioning a `PROVIDER_VERIFICATION` order to `CANCELLED` permanently sets `orders.buyer_inputs = null`.
- [ ] Database assertions confirm that neither plaintext nor encrypted credentials remain after termination.
- [ ] Account Hub order detail view renders verification status and post-terminal security purge confirmation banner.
- [ ] Delivery content (result confirmation or URL) remains accessible to the Buyer in their order history.
- [ ] End-to-end bot tests verify the full lifecycle: requirement entry → processing → Poller resolution → DB credential purge → Account Hub rendering.
