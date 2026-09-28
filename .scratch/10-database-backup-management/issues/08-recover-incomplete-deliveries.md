# 08: Recover incomplete Backup Deliveries

**What to build:** Incomplete Backup Deliveries recover through bounded automatic retries or an explicit Admin action, preserving confirmed files and the original snapshot across restarts.

**Blocked by:** 04: Deliver Database Backups to intended Admins.

**Status:** ready-for-agent

- [ ] Retry transient failures at approximately 1, 5, 15, and 60 minutes, respecting Telegram-provided retry delays. Stop automatic retries for known permanent failures.
- [ ] Persist eligibility, retry cycle, attempt count, and timing per recipient/file as needed. Restart resumes the bounded cycle without recreating the backup, resending confirmed files, or resetting exhausted budgets.
- [ ] Provide Persian Retry Delivery actions for one failed recipient or all incomplete recipients, with prompt status responses and private-chat reauthorization. Each manual request starts one fresh bounded cycle; repeated/concurrent actions cannot claim parallel sends or bypass global upload serialization.
- [ ] A previously permanent failure receives one explicit manual attempt. Automatic retries resume only if that attempt fails transiently; complete recipients and confirmed files are not resent.
- [ ] Before every retry, recheck current authorization and local artifact availability. Cancel removed Admins' pending work, do not backfill new Admins, and reject expired artifacts as unavailable. Disabling automatic creation must not stop delivery retries.
- [ ] Audit manual retry requests with actor, time, outcome, and safe relevant values. Show complete, incomplete, failed, and unavailable states honestly; accept occasional duplicates only for ambiguous outcomes.
- [ ] Test partial recipient/file success, backoff and Telegram delays, permanent failure, fresh manual cycles, restart budgets, cross-connection claims, authorization changes, and unavailable artifacts against real disposable PostgreSQL with controlled time/effects. The policy must work over arbitrary required-file sets without depending on multipart generation; cover concrete multipart/retention interactions when those features are present and run relevant regressions.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Extends durable delivery with bounded retries, manual recovery, authorization checks, and concurrent claims within an established architecture.
