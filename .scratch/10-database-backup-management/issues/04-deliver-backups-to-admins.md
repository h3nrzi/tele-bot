# 04: Deliver Database Backups to intended Admins

**What to build:** Each successful Database Backup is sent privately to its intended authorized Admins, and Admins can distinguish successful creation from complete or incomplete Backup Delivery.

**Blocked by:** 03: Recover backup execution safely after interruption.

**Status:** ready-for-agent

- [ ] Capture intended recipients from ADMIN_IDS at successful creation and persist delivery work for every successful backup regardless of manual or automatic origin. Use the common creation-success boundary so future scheduling needs no separate delivery path.
- [ ] Send the encrypted artifact and manifest to each intended Admin privately, never to an operations group. Recheck current authorization before every send, cancel removed Admins' pending work, and never backfill historical backups for newly authorized Admins.
- [ ] Persist per-recipient and per-required-file progress, confirmations, timing, and safe failure information. A recipient is complete only after every required file, including metadata, is confirmed.
- [ ] Serialize uploads globally to one file at a time with bounded timeouts and durable coordination. Concurrent worker activity or Admin actions cannot send the same work in parallel or bypass serialization.
- [ ] Resume pending delivery from persisted confirmations after restart without recreating the snapshot. A recipient failure does not invalidate creation or prevent other recipients receiving their copies. Ambiguous outcomes may cause occasional duplicate files; do not promise exactly-once delivery.
- [ ] Show current per-Admin delivery outcomes and last backup completely delivered to at least one Admin separately from last successful creation. Keep delivered Telegram copies intact after authorization removal.
- [ ] Verify delivery claims and restart behavior against real disposable PostgreSQL persistence with controlled Telegram effects and no live Admin sends. Cover partial file/recipient success, isolation, authorization changes, no backfill, timeouts, serialized uploads, and ambiguous outcomes; run relevant regressions. Bounded retry policy is delivered by ticket 08.

### Recommended Model
**Model:** GPT-6-Sol
**Reason:** Adds durable per-recipient delivery and serialized Telegram uploads across several components, but follows the existing backup service and persistence boundaries.
