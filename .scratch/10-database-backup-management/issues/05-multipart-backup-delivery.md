# 05: Deliver oversized Database Backups in numbered parts

**What to build:** Admins receive a complete recoverable set of numbered encrypted files when a Database Backup exceeds Telegram's applicable upload limit, while smaller backups remain a single file.

**Blocked by:** 04: Deliver Database Backups to intended Admins.

**Status:** ready-for-agent

- [ ] Split ciphertext only when necessary, with numbered parts that fit the applicable Telegram upload limit and appropriate upload headroom. Do not introduce object storage or a local Bot API server.
- [ ] Extend the versioned manifest with ordered part names, sizes, checksums, and the checksum of the complete encrypted artifact, preserving identity, tool/format versions, and recovery-key fingerprint.
- [ ] Count actual storage consumed during encryption, splitting, and finalization against the configured budget. On failure, clean incomplete output and preserve healthy backups; do not report creation success before required finalization completes.
- [ ] Persist and display progress per part and metadata file. A recipient is incomplete until the entire set is confirmed; resume only missing files after restart through the existing serialized delivery mechanism.
- [ ] Test below/at/above the configured upload threshold, headroom, manifest ordering/checksums, missing part or metadata confirmations, restart continuation, and storage exhaustion with controlled Telegram effects and disposable persistence. Verify normal backups remain single-file and run relevant regressions; ticket 11 supplies actual normal/multipart restore verification.

### Recommended Model

**Model:** GPT-6-Sol
**Reason:** Extends artifact creation, manifest integrity, and delivery progress with multipart handling and storage-limit edge cases.
