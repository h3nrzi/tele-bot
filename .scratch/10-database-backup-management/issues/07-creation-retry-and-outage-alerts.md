# 07: Retry failed creation and report outages

**What to build:** A transient Database Backup creation failure gets one bounded recovery attempt, while currently authorized Admins receive useful outage and recovery notices without repeated notification floods.

**Blocked by:** 06: Configure automatic Database Backups.

**Status:** ready-for-agent

- [ ] Persist one retry approximately five minutes after failed creation. A failed retry returns to the normal schedule without spawning another retry, and restarting does not reset the retry budget.
- [ ] Coalesce a simultaneously due scheduled run and retry into one attempt using durable coordination. A newer successful backup cancels an older pending creation retry.
- [ ] Disabling automatic backups cancels automatic-origin creation retries but preserves the single manual-origin retry while automatic backups are OFF. Active creation and pending delivery remain unaffected.
- [ ] Notify currently authorized Admins privately on creation failure; while failure continues send at most one reminder per hour, and send a recovery notice after the first subsequent success. Persist outage/reminder state so restart cannot reset notification bounds.
- [ ] Present safe failure and retry state through Admin status. Notification failures preserve operational state and produce safe local logs; database failures do not leak secrets or falsely imply persisted success.
- [ ] Verify retry exhaustion, origin-specific disabling, retry/schedule collisions, newer-success cancellation, restart persistence, reminder bounds, recovery notices, and Telegram/database failure paths through public operations with controlled time, controlled notification effects, and real disposable PostgreSQL persistence; run relevant regressions.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Adds bounded retry and outage state to established scheduling and notification paths, requiring careful persistence and timing tests.
