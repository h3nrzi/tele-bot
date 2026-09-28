# 09: Configure and enforce local artifact retention

**What to build:** Admins control a strict latest-N local Database Backup history, understand when artifacts expire or resource limits prevent their retention target, and retain all previously delivered Telegram copies.

**Blocked by:** 04: Deliver Database Backups to intended Admins.

**Status:** ready-for-agent

- [ ] Persist retention with default 48 and allowed whole-number range 1–1,000. Provide Persian input, cancellation, and confirmation before reductions, with private-chat reauthorization and safe action audits.
- [ ] Apply confirmed reductions immediately and retain only the latest N successful system-controlled artifacts. Pending/failed deliveries never pin artifacts beyond N; failed creation attempts never displace healthy successful artifacts.
- [ ] Expiry changes artifact availability without rewriting original creation or delivery outcomes. Cancel incomplete delivery for expired artifacts and reject subsequent retries; an already accepted active Telegram upload may finish.
- [ ] Never delete Telegram messages/files during retention, expiry, or authorization removal. Do not delete healthy backups early solely to make room for a new attempt.
- [ ] Show configured retention, expired/unavailable artifacts, and resource constraints preventing the target. Preserve metadata needed to manage retained artifacts and report last creation/delivery success.
- [ ] Verify ordering, bounds, confirmed/cancelled reductions, failed-attempt non-displacement, expiry during delivery, unavailable retry, and preservation of Telegram copies using disposable PostgreSQL and controlled storage/delivery effects. Cover multipart artifacts and bounded retries when present; whichever ticket introduces an interaction completes its regression coverage. Run relevant regressions.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Coordinates retention policy, artifact deletion, delivery cancellation, and Admin confirmation, with regression risk across storage and delivery state.
