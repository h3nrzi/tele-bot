# 02: Create an encrypted Database Backup on demand

**What to build:** An Admin can tap Backup Now without confirmation, promptly see the active attempt, and obtain a durable encrypted local Database Backup with independently inspectable creation evidence.

**Blocked by:** 01: Open Backup Management and inspect readiness.

**Status:** completed

- [x] Execute creation through the application service and an in-process worker, outside the Telegram interaction lifetime. Repeated or concurrent requests return the active attempt rather than queueing another; enforce exclusion across database connections.
- [x] Export the complete application database, including schema, data, and relevant migration metadata, as a compressed PostgreSQL custom-format dump streamed directly through age to one configured public recovery key. Never intentionally stage a complete plaintext dump or fall back to plaintext; production execution never requires the private recovery key.
- [x] Persist attempt identity, manual origin, timing, creation outcome, safe failure classification, completion evidence, and artifact availability. Report success only after both processes succeed and required artifacts and metadata are durably finalized with checksums.
- [x] Produce one encrypted artifact and a versioned manifest containing identity, timestamps, format/tool versions, key fingerprint, ordered file names/sizes/checksums, and the whole ciphertext checksum. Metadata contains no database contents or secrets and is usable independently of the original database.
- [x] Record the configured key fingerprint per artifact. Host-controlled key rotation takes effect after restart without rewriting earlier artifacts or their fingerprints.
- [x] Enforce host-configured defaults of a 10 GiB directory budget including temporary files, 1 GiB encrypted-artifact limit, 1 GiB minimum filesystem free space, and 30-minute creation timeout. Count actual storage consumption; limit failures terminate work, clean partial files, and preserve healthy backups without early deletion to make space.
- [x] Show active state, last successful creation, safe failure/readiness information, and resource constraints separately from delivery and restore evidence. Audit Backup Now requests with actor, action, time, outcome, and safe relevant values; no secrets or backup contents.
- [x] Test public operations with real disposable PostgreSQL persistence and controlled effects, including concurrent requests, exporter/encryption failure, nonzero exits, incomplete output, failed finalization, limits, cleanup, and secret-free reporting. Prove healthy artifacts survive failed attempts; run relevant regressions. Full decrypt-and-restore verification is delivered by ticket 11.

### Recommended Model

**Model:** GPT-6-Astra
**Reason:** Coordinates database exclusion, streaming export and encryption, process failures, resource limits, and durable artifact finalization with high data-safety risk.
