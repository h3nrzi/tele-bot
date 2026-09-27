# Database Backup Management

Status: ready-for-agent

Product decisions and testing boundaries are confirmed. Specification readiness does not authorize implementation. No feature code is requested at this stage.

## Problem Statement

Admins cannot currently create, schedule, inspect, or receive database backups through the Telegram Admin Panel. The marketplace holds Wallet balances, immutable Ledger Entries, Orders, Buyer Inputs, and operational records whose loss would prevent reliable recovery. Existing background jobs and notifications do not provide durable backup execution, artifact integrity evidence, or per-Admin delivery recovery.

Admins need visibility into both successful snapshot creation and off-server availability. A successful dump, successful delivery, and successful restore test are different outcomes and must not be conflated. Sensitive data must remain encrypted outside the live database, and recovery must remain possible without access to the original bot host.

## Solution

Add a Persian, private-chat-only Backup Management section for authorized Admins. Admins can configure automatic backups and retention, trigger Backup Now, inspect status/history, and retry incomplete deliveries. Settings and operational progress survive restarts.

Create complete, compressed PostgreSQL database snapshots, stream them through age public-key encryption, retain a bounded local history, and send every successful backup to its intended Admin recipients. Normally send one encrypted artifact; split oversized ciphertext into numbered parts. Deliver versioned integrity/reassembly metadata with either form. Telegram copies are the accepted off-server copies for this scope.

Keep the private recovery key outside both the bot host and Telegram. Supply an offline verification/reassembly utility and a recovery runbook. Creation/checksum evidence must not claim that an artifact has been decrypted and restored.

## User Stories

1. As an Admin, I want Backup Management in the existing Persian Admin Panel, so that I can manage backups through familiar controls.
2. As an Admin, I want backup management restricted to authorized private chats, so that backup information does not leak into groups or Buyer conversations.
3. As an Admin, I want automatic backups initially OFF, so that deployment does not silently start sending database files.
4. As an Admin, I want enabling automatic backups to create an immediate snapshot, so that protection begins when I enable it.
5. As an Admin, I want a default hourly schedule, so that normal operation targets roughly a one-hour recovery window.
6. As an Admin, I want to configure whole-minute intervals from 15 minutes to seven days, so that I can balance recovery frequency and resource use.
7. As an Admin, I want settings to survive restarts, so that restarts do not reset my backup policy.
8. As an Admin, I want disabling automatic backups to require confirmation, so that an accidental tap does not suspend protection.
9. As an Admin, I want active creation and pending deliveries to continue after disabling automatic backups, so that completed or ongoing work is not discarded.
10. As an Admin, I want Backup Now without an extra confirmation, so that I can promptly create a recovery point.
11. As an Admin, I want a repeated Backup Now request to show the active attempt, so that duplicate actions do not start concurrent snapshots.
12. As an Admin, I want manual backups to leave the automatic schedule unchanged, so that ad hoc work does not postpone routine protection.
13. As an Admin, I want at most one catch-up after downtime, so that restarting does not produce a burst of obsolete scheduled work.
14. As an Admin, I want to see the next scheduled run and active creation state, so that I understand when protection will next advance.
15. As an Admin, I want last successful creation shown separately from last complete delivery to any Admin, so that local success does not hide missing off-server copies.
16. As an Admin, I want paginated backup history and details, so that I can inspect previous outcomes without overwhelming the chat.
17. As an Admin, I want safe failure explanations and readiness information, so that I can identify operational problems without exposing secrets.
18. As an Admin, I want every successful automatic and manual backup sent to all intended authorized Admins, so that off-server copies do not depend on the initiating Admin.
19. As an Admin, I want large backups split into numbered files, so that Telegram upload limits do not require another storage service.
20. As an Admin, I want all parts and reassembly metadata tracked, so that a partial delivery is never presented as complete.
21. As an Admin, I want another Admin's delivery failure isolated from my delivery and backup creation, so that outcomes remain accurate.
22. As an Admin, I want temporary delivery failures retried automatically within bounds, so that transient network problems do not require immediate intervention.
23. As an Admin, I want permanent failures to stop automatic retries, so that unreachable recipients do not generate endless traffic.
24. As an Admin, I want Retry Delivery for one failed recipient or all incomplete recipients, so that I can recover after resolving a delivery problem.
25. As an Admin, I want retries to send only missing files, so that confirmed delivery progress is preserved.
26. As an Admin, I want pending delivery resumed after restart without recreating the backup, so that recovery of delivery does not change its snapshot.
27. As an Admin, I want removed Admins excluded from future sends and retries, so that revoked access is respected.
28. As a newly authorized Admin, I want future backups without automatic historical backfill, so that joining does not trigger an unsolicited archive transfer.
29. As an Admin, I want configurable latest-N retention with a default of 48, so that local artifact growth is bounded by policy.
30. As an Admin, I want confirmation before lowering retention, so that deletion of local recovery points is deliberate.
31. As an Admin, I want expired artifacts and unavailable retries clearly identified, so that I do not expect a retained history entry to imply a downloadable file.
32. As an Admin, I want delivered Telegram messages and files left intact by local retention, so that system cleanup does not remove my copies.
33. As an Admin, I want 90 days of detailed history and indefinite safe action audits, so that I can investigate failures and configuration changes.
34. As an Admin, I want metadata preserved for retained artifacts even after 90 days, so that long retention intervals do not make them unmanageable.
35. As an Admin, I want creation failure alerts, bounded reminders, and a recovery notice, so that backup outages remain visible without unlimited notifications.
36. As an Admin, I want one bounded creation retry after failure, so that a transient failure can recover without an endless loop.
37. As a host maintainer, I want configurable storage, free-space, size, and time limits, so that backup work cannot consume resources without bounds.
38. As a host maintainer, I want resource-limit failures to preserve existing healthy backups, so that a failed replacement does not destroy recovery points.
39. As a host maintainer, I want missing backup prerequisites to block only backup creation, so that the marketplace can continue operating.
40. As a host maintainer, I want no intentionally staged complete plaintext dumps, so that crashes do not leave unencrypted database exports on disk.
41. As a host maintainer, I want interrupted work reconciled and child processes stopped before replacement execution, so that crashes cannot cause overlapping backups.
42. As a host maintainer, I want a bounded graceful shutdown, so that a stuck backup does not indefinitely prevent application shutdown.
43. As a recovery custodian, I want backups encrypted to an externally held private key, so that receiving a file does not automatically confer decryption access.
44. As a recovery custodian, I want each backup's key fingerprint and format versions recorded, so that I can select the correct recovery tools and key.
45. As a recovery custodian, I want host-controlled key rotation without rewriting old backups, so that new backups can use a new key while old copies remain recoverable with their original keys.
46. As a recovery custodian, I want an offline verification/reassembly utility, so that missing, damaged, or incorrectly ordered parts are detected before recovery.
47. As a recovery custodian, I want a runbook covering decryption, restoration, application keys, and Telegram receipt dependencies, so that recovery does not depend on undocumented knowledge.
48. As a recovery custodian, I want an initial off-host restore drill documented without a Telegram activation gate, so that recovery confidence is established outside the production bot.
49. As an Admin, I want checksummed creation distinguished from actual restore testing, so that the UI does not overstate backup validity.
50. As a future maintainer, I want backup execution and artifact storage separable from Telegram and the application process, so that independent workers, storage, or Restore Management can be added without replacing the domain behavior.

## Implementation Decisions

### Architecture and application boundary

- Add a cohesive Database Backup Management module using existing service/repository, PostgreSQL/Drizzle, and dependency-injection conventions. Keep policy behind one primary application service boundary, callable by the Admin interface and an in-process worker. Avoid a general-purpose job platform or unrelated module refactors.
- Keep PostgreSQL export/encryption, local artifact access, and Telegram delivery as external effects behind narrow internal adapters. This permits later independent execution/storage without introducing those deployments now.
- Integrate worker startup, reconciliation, and shutdown with the existing application lifecycle. No scheduled execution is required while the whole application is offline.
- Use database-level coordination for exclusive creation. An in-memory boolean alone is insufficient. Executor/process lifetime must also be controlled so loss of coordination or restart cannot allow an old exporter to overlap its replacement.
- Do not run export or upload as a long-lived Telegram interaction. Return current state promptly and expose progress through status/history.

### Persistence and observable contracts

- Persist an enforced single settings record containing enabled state, interval, retention, modification attribution, and timestamps; persist scheduling/retry state required to continue correctly after restart.
- Persist backup attempt identity, origin, timing, creation outcome, safe failure classification, completion evidence, artifact availability, manifest/checksums, and recovery-key fingerprint. Retention expiry changes availability, not the original creation outcome.
- Persist intended recipients at successful creation and progress per recipient and required file, including confirmations, retry eligibility, retry cycle/attempt timing, and safe failure information. A complete recipient delivery requires every required artifact part and metadata file to be confirmed.
- Persist safe audit records for important Admin actions, including settings changes, Backup Now requests, and manual delivery retry requests. Record actor, action, time, outcome, and relevant safe before/after values. No keys, credentials, secrets, or backup contents in audits.
- Expose operations for status/history/detail queries, validated settings changes, manual creation, and delivery retries. Keep creation, artifact availability, recipient delivery, readiness, and restore-test evidence distinct in returned information.
- Preserve sufficient operational state for a restart to resume bounded retries rather than resetting retry budgets indefinitely.

### Creation, encryption, and recovery format

- Export a complete application database snapshot as a compressed PostgreSQL custom-format dump. Include database schema/data and relevant database migration metadata; do not represent a single-database snapshot as a PostgreSQL cluster or infrastructure backup.
- Stream dump output directly through age using one configured recovery public key. Do not intentionally stage a complete plaintext dump and never fall back to plaintext. Private recovery keys remain outside the bot host and Telegram.
- Treat dump success, encryption success, durable completed artifacts, and recorded checksums as creation evidence. A nonzero child exit, timeout, incomplete output, or failed required finalization cannot be reported as success.
- Record the configured recovery-key fingerprint for each artifact. Rotation is host-controlled and requires application restart initially; existing artifacts retain their original encryption and fingerprint. Preserve old private keys for as long as any corresponding local or Telegram backup may be needed.
- Keep a normal encrypted backup as one artifact file. When it exceeds the applicable Telegram upload limit, split ciphertext into numbered parts that fit the limit, with appropriate upload headroom. Do not provision object storage or a local Bot API server.
- Supply a versioned manifest describing backup identity, timestamps, relevant format/tool versions, key fingerprint, ordered part names/sizes/checksums, and the whole encrypted-artifact checksum. Metadata must not expose secrets or database contents.
- Include an offline utility that validates the manifest/files, detects missing or corrupted parts, reconstructs ciphertext in manifest order, and verifies the whole checksum. Handle filenames and outputs safely; never trust manifest paths as permission to access arbitrary files.
- Document decryption and restoration into a fresh PostgreSQL database, required tooling/version compatibility, separately recreated cluster accounts/configuration, separately preserved application secrets, and existing encrypted Buyer Input key dependencies.
- Database backups preserve Telegram Receipt references, not receipt image binaries. Document that dependency explicitly.
- Do not add signatures. Checksums detect corruption but are not independent proof of origin; trusted Bot-to-Admin delivery and age integrity are accepted for this scope.
- Do not label an artifact restore-tested without actual successful decryption and restoration. The initial off-host drill is an operational prerequisite for production reliance, not a mandatory Telegram activation gate or an automatic production decryption step.

### Scheduling and creation retries

- Default automatic state is OFF; default interval is 60 minutes. Accept whole-minute intervals from 15 to 10,080 inclusive. Settings survive restart.
- Enabling triggers immediate creation. Changing the interval places the next run one new interval after the change. Manual creation does not move the automatic schedule.
- After downtime, execute at most one catch-up rather than a backlog. A scheduled slot that arrives during active creation is coalesced into that attempt. A simultaneous due retry and scheduled run produce one attempt.
- Backup Now during active creation returns active status and does not queue a second attempt.
- A failed creation gets one retry after approximately five minutes; a failed retry returns to the normal schedule. A newer successful backup cancels an older pending creation retry.
- Disabling stops future automatic creation and cancels automatic-origin creation retries. It does not cancel active creation or pending delivery retries. A manual-origin creation retains its one retry while automatic backups are OFF.
- Notify currently authorized Admins on creation failure; while failures continue send at most one reminder per hour. Notify recovery after the first subsequent success. Persist safe operational failure information; if notification delivery fails, preserve state and log safely locally.

### Delivery and authorization

- Use the existing ADMIN_IDS authorization source. Do not use an operations-group notification shortcut. Management, file delivery, and sensitive backup detail presentation are private-chat-only.
- Authorize commands, callbacks, and conversation continuations; recheck current recipient authorization before each send/retry. Capture intended recipients at creation success, cancel pending deliveries for removed Admins, and do not automatically backfill for newly added Admins.
- Attempt delivery of every successful automatic/manual artifact to its intended authorized recipients. Isolate one recipient's failure from creation success and other deliveries.
- Serialize uploads: one file at a time with bounded timeouts. Concurrent manual actions must not start parallel sends for the same work or bypass the upload limit.
- Retry transient failures at approximately 1, 5, 15, and 60 minutes, respecting Telegram-provided retry delays. Stop automatic retries for known permanent failures. Resume persisted progress after restart without recreating the backup.
- Retry only incomplete files. Confirm all parts and reassembly metadata before marking a recipient complete. Occasional duplicates after ambiguous failures are accepted; exactly-once delivery is not promised.
- Manual Retry Delivery can target one failed recipient or all incomplete recipients, and starts one fresh bounded cycle. A previously permanent failure gets one explicit attempt; automatic retries resume only if the new failure is transient.
- Expired artifacts are not retryable. Already-delivered Telegram copies remain untouched even after local expiry or authorization removal.

### Resources, retention, and crash handling

- Host-configured defaults are a 10 GiB backup-directory budget including temporary files, 1 GiB maximum encrypted artifact, 1 GiB minimum filesystem free space, and 30-minute creation timeout. Count actual storage consumed during encryption, splitting, and finalization, not just the final logical artifact size.
- If a limit is reached, stop/fail the new attempt safely, terminate its processes as needed, clean incomplete files, and preserve existing healthy backups. Never delete healthy backups early solely to make room. Show when resource constraints prevent reaching the retention target.
- Keep the latest N successful system-controlled artifacts; default N=48, range 1–1,000. Pending/failed deliveries do not pin artifacts beyond N. Failed attempts do not displace successful artifacts.
- Confirm retention reductions, then apply them immediately. Cancel incomplete deliveries for newly expired artifacts and expose unavailable retry status. An already accepted active Telegram upload may finish. Never delete Telegram messages/files as part of retention.
- Expire detailed run/delivery events after 90 days, but preserve identity, manifest/checksums, key fingerprint, creation outcome, and delivery summary for existing artifacts. Preserve minimal last-success/last-delivery reporting data. Keep Admin audits indefinitely.
- On restart, recover completed artifacts only when durable completion state and checksums establish completion. Mark incomplete attempts interrupted and clean partial files. Do not promote an orphan merely because a file exists or looks plausible.
- During graceful shutdown give creation up to 30 seconds to finish, then terminate remaining child processes and mark interrupted. Establish that the previous executor has stopped before replacement creation begins.
- Missing tools, invalid recovery public-key configuration, or unavailable/unwritable storage block creation and provide a safe readiness explanation without stopping the rest of the bot.

### Admin Panel

- Follow existing Persian Reply Keyboard, inline action, conversation-input, and paginated list conventions. Reuse numeric input normalization and cancellation behavior where appropriate.
- Show automatic ON/OFF, interval, retention, next scheduled run, active creation, last successful creation, and the last backup completely delivered to at least one Admin. Show creation and delivery independently.
- Provide paginated history, backup details, per-Admin delivery state/failures, and Retry Delivery. An expired local artifact remains distinguishable from a failed creation or already successful delivery.
- Require confirmation to disable automatic backups or reduce retention. Backup Now runs immediately without confirmation.
- Paths, keys, and resource limits are host-controlled. Telegram exposes safe readiness information and the recovery-key fingerprint, never raw key configuration, credentials, connection strings, or unsafe child-process errors.

## Testing Decisions

- Confirmed primary seam: exercise the Backup Management application's public operations and worker lifecycle with real isolated PostgreSQL persistence, controlled time, and controlled external-effect adapters. Assert observable outcomes, persisted behavior after restart, artifact availability, and delivered files—not private helpers, SQL spelling, internal call order, or a mirror of the implementation.
- Reuse the existing service-level PostgreSQL/DI test approach exemplified by Order placement and Exchange Rate configuration tests, notifier substitution from Order notification tests, controlled-time worker patterns from baseline-rate synchronization, and mocked Telegram context/API patterns from Admin rate-mode tests.
- Use the actual database for cross-connection exclusion, persistence, settings uniqueness, retry claims, and restart recovery. A mocked repository or a single in-memory lock cannot prove those properties.
- Add focused Telegram boundary coverage for authorized private chats, rejected group/Buyer access, callback/conversation reauthorization, Persian controls, confirmations/cancellation, pagination, secret-free errors, and repeated-tap behavior. Keep business-rule coverage at the application boundary rather than duplicating it across handlers.
- Add a real disposable-data recovery integration test: export a PostgreSQL fixture database, encrypt with age to a test-only key, verify/reassemble normal and multipart outputs, decrypt outside the production execution path, restore into an isolated database, and verify representative schema/data and financial relationships. This is test-fixture verification, not evidence that future production artifacts are restore-tested.
- Use explicit disposable database targets; the existing test helper can fall back to the application DATABASE_URL and performs table truncation, so recovery/concurrency tests must not blindly inherit that fallback. No live Admin sends or production private keys in tests.
- Test scheduling defaults/bounds, immediate enable, interval change, manual independence, catch-up coalescing, active-run requests, retry/schedule collision, successful-run retry cancellation, and manual-versus-automatic behavior when disabled.
- Test partial recipient/part success, transient backoff, Telegram delay, permanent failure, manual fresh cycle, authorization removal, no new-Admin backfill, serialized sends, ambiguous-result duplicates, and restart without recreation or retry-budget reset.
- Test strict retention, confirmation-driven reductions during delivery, unavailable retry after expiry, preservation of Telegram copies, failed-attempt non-displacement, 90-day event expiry, retained-artifact metadata exceptions, and indefinite safe audits.
- Test missing prerequisites, child-process failure, encryption failure, output/space/quota/time limits, safe cleanup, no plaintext fallback, shutdown interruption, lost coordination, and crashes before/after durable completion. Assert healthy backups survive unsuccessful attempts.
- Test manifest rejection of missing, altered, truncated, mismatched, or unsafe file references; whole-artifact verification; wrong-key/decryption failure; and key rotation preserving original fingerprints and old-artifact recoverability.
- Verify bounded failure alerts, hourly reminder limits, recovery notice, and Telegram/database failure paths that cannot expose secrets or falsely report success.
- Acceptance requires the relevant existing regression checks plus the new behavior and recovery checks. Checksums, archive listing, and fake adapter success alone are insufficient evidence for end-to-end recovery.

## Out of Scope

- Telegram database restoration or a Restore Management interface.
- Point-in-time recovery, WAL archiving, incremental backups, and PostgreSQL cluster/infrastructure backup.
- External object storage, independent worker deployment, self-hosted Telegram Bot API, or execution while the whole application is offline.
- Multiple recovery recipients, quorum decryption, private-key custody on the bot host, cryptographic signing, or key changes through Telegram.
- Plaintext export fallback, secret bundles, downloading/preserving Telegram Receipt image binaries, or guaranteed independent recovery of those images.
- Exactly-once Telegram delivery, unlimited retries, automatic historical backfill for new Admins, or Telegram message/file deletion as retention.
- Automatic production decrypt-and-restore tests, a mandatory Telegram recovery-drill activation gate, or treating creation checksums as proof of restoration.
- General-purpose queue/audit framework development, unrelated authorization changes, and feature implementation or ticket creation during this specification step.

## Further Notes

- This specification consolidates all three accepted interview rounds and the encrypted-snapshot/Telegram-copy ADR. Existing credential encryption, selective redaction, claim-gated credential access, and Telegram Receipt-reference decisions remain applicable.
- A normal hourly interval is a recovery target, not a guarantee during application downtime, creation failure, resource exhaustion, or failed delivery. Strict retention may expire an undelivered artifact; status/history must report that honestly.
- The directory budget can prevent retaining N artifacts or creating another backup. The accepted behavior is visible failure while preserving healthy existing artifacts, not silently weakening retention to make room.
- Loss of the private recovery key may make its backups unrecoverable. Restoring encrypted Buyer Inputs also requires their original application credential key. Retained Telegram files can outlive local retention and therefore extend the useful lifetime of old recovery keys.
- The backup database snapshot cannot be assumed to contain the final success/delivery metadata written after that snapshot. The independently delivered manifest and recovery runbook must be sufficient to identify and reconstruct the artifact without access to the original live database.
- Database-unavailable failures cannot always be recorded in that database immediately. Preserve safe local operational evidence and reconcile where possible; never fabricate persisted success or sacrifice backup safety to maintain a history entry.
- The initial operator-performed off-host recovery drill remains required before relying on this feature for production disaster recovery. Its documentation does not claim that the drill has already occurred.
