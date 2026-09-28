# 01: Open Backup Management and inspect readiness

**What to build:** Authorized Admins can open a Persian Backup Management section in private chat and inspect the persisted backup policy and safe creation-readiness information without disrupting marketplace operation.

**Blocked by:** None (can start immediately).

**Status:** completed

- [x] Add the section using existing Reply Keyboard, inline-action, and cancellation conventions. Use the existing ADMIN_IDS authorization source; reject Buyer and group access and reauthorize callbacks and conversation continuations.
- [x] Enforce exactly one persisted settings record with automatic backups initially OFF, interval 60 minutes, retention 48, modification attribution, and timestamps. Concurrent initialization and restart preserve these values.
- [x] Show policy, readiness, and honest empty states for next run, active creation, last successful creation, and last complete Backup Delivery. Do not imply an artifact exists or has been restore-tested.
- [x] Missing export/encryption tools, invalid recovery public-key configuration, and unavailable or unwritable storage produce safe readiness explanations and block creation only. The rest of the bot remains usable.
- [x] Storage paths, keys, and resource limits remain host-controlled. Expose only safe explanations and the recovery-key fingerprint, never raw key configuration, connection strings, credentials, or unsafe process errors.
- [x] Establish one Backup Management application-service boundary following existing service/repository, PostgreSQL/Drizzle, and dependency-injection conventions. Keep external effects behind narrow adapters; do not build a generic job platform or refactor unrelated modules.
- [x] Verify settings uniqueness and restart persistence against explicit disposable PostgreSQL targets, without falling back to the application database. Add focused Telegram tests for private Admin access, denied access, reauthorization, Persian controls, and secret-free failures; run relevant regressions.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Establishes the service, persistence, and Admin UI foundation across several components, with manageable architecture and authorization requirements.
