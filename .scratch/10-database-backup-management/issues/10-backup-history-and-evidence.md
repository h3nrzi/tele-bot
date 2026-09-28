# 10: Inspect backup history and preserve operational evidence

**What to build:** Admins can browse Persian paginated Database Backup history and details, understand what was created and delivered, and retain useful operational evidence without unbounded detailed-event history.

**Blocked by:** 04: Deliver Database Backups to intended Admins.

**Status:** ready-for-agent

- [ ] Provide private Admin history pagination and details using existing UI conventions. Reauthorize commands, callbacks, and any continuations; safely handle missing or expired detail records.
- [ ] Distinguish attempt origin/timing, creation outcome, local artifact availability, per-Admin/file delivery outcome, safe failures, readiness, key fingerprint, and actual restore-test evidence. An expired artifact is not a failed creation and does not undo a successful delivery.
- [ ] Show last successful creation separately from the last backup completely delivered to at least one Admin. Keep policy, next scheduled run, and active state coherent as scheduling and retention capabilities are added.
- [ ] Connect existing Retry Delivery operations when available and show unavailable actions honestly. Tickets introducing retry, schedule, or retention behavior extend the same observable status/detail contract rather than duplicating history logic.
- [ ] Expire detailed run/delivery events after 90 days while retaining identity, manifest/checksums, key fingerprint, creation outcome, and delivery summary for every retained artifact, including artifacts older than 90 days. Preserve state needed for pending operational work and minimal last-success/last-delivery reporting data.
- [ ] Preserve safe Admin audits indefinitely, including actor, action, time, outcome, and relevant before/after values. Never expose raw keys, credentials, connection strings, backup contents, or unsafe child-process errors in history or audits.
- [ ] Test pagination and private authorization at the Telegram boundary, and time-based event expiry, retained-artifact exceptions, operational-state preservation, indefinite audits, and summary correctness through public operations using controlled time and disposable PostgreSQL. Include relevant regressions; checksums never imply a successful restore test.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Combines history UI, event expiry, retained summaries, and safe audits across persistence and Admin views; the contracts are already specified.
