# 06: Configure automatic Database Backups

**What to build:** Admins can enable, disable, and configure automatic Database Backups through Persian controls, with a durable schedule that behaves predictably across manual requests and downtime.

**Blocked by:** 03: Recover backup execution safely after interruption.

**Status:** ready-for-agent

- [ ] Enable automatic creation with an immediate attempt. Accept whole-minute intervals from 15 through 10,080 inclusive, reusing numeric normalization and cancellation conventions; interval changes place the next run one new interval after the change.
- [ ] Require confirmation before disabling. Disabling prevents future automatic creation without cancelling active creation or pending Backup Delivery work. Reauthorize commands, callbacks, and conversation continuations in private chats.
- [ ] Persist schedule state and show automatic ON/OFF, interval, next run, and active creation. Defaults remain OFF and 60 minutes; restarting does not reset policy or require work while the whole application is offline.
- [ ] After downtime execute at most one catch-up. A scheduled slot during active creation coalesces into that attempt; concurrent scheduling activity cannot create multiple attempts.
- [ ] Backup Now leaves the automatic schedule unchanged, and requests during active creation show the existing attempt. Use the same creation-success boundary as manual creation so delivery consumes either origin when available.
- [ ] Audit settings changes and confirmation outcomes with actor, time, outcome, and safe before/after values. Keep paths, keys, and resource limits outside Telegram controls.
- [ ] Test defaults/bounds, enable, interval changes, confirmed/cancelled disable, manual independence, cross-connection claims, and catch-up/coalescing using controlled time and real disposable PostgreSQL persistence. Add focused Persian conversation and reauthorization tests and relevant regressions. Tickets introducing retries must cover their interaction with disable and scheduling.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Implements durable scheduling, coalescing, and Admin controls across the existing service and worker, with significant but well-specified state transitions.
