# 11: Verify and restore backups off-host

**What to build:** A recovery custodian can identify, verify, reassemble, decrypt, and restore a Database Backup without access to the original bot host, following a tested utility and recovery runbook.

**Blocked by:** 05: Deliver oversized Database Backups in numbered parts.

**Status:** ready-for-agent

- [ ] Supply an offline utility for the versioned manifest that validates supported formats, expected files, sizes, and part checksums, reconstructs ciphertext in manifest order, and verifies the whole-artifact checksum. Support normal single-file and multipart backups without access to the live database.
- [ ] Reject missing, altered, truncated, mismatched, and unsafe file references. Treat manifest names and output destinations safely; they must not permit arbitrary filesystem access or unsafe overwrites. Tests cover path traversal and other unsafe reference cases.
- [ ] Document required tools and version compatibility, public/private key custody, key fingerprint selection, verification/reassembly, age decryption, and restoration into a fresh PostgreSQL database. Preserve old recovery private keys while any corresponding local or Telegram copies may be needed.
- [ ] Explain that this is a single-database snapshot: cluster accounts/configuration and application secrets must be recreated or preserved separately. Recovery of encrypted Buyer Inputs needs the original application credential keys; Receipt references do not include image binaries and still depend on Telegram.
- [ ] Make recovery independent of success/delivery metadata written after the snapshot. The delivered manifest and runbook must suffice to identify and reconstruct the artifact without the original host or live database.
- [ ] Add a real disposable-data integration test that exports a PostgreSQL fixture, encrypts with age to test-only keys, verifies/reassembles both normal and multipart artifacts, decrypts outside production execution, restores into explicit isolated targets, and verifies representative schema, migration metadata, data, Wallet balances, Ledger Entry relationships, Orders, and Buyer Input recovery.
- [ ] Verify wrong-key/decryption failure, corruption detection, and rotation: new artifacts use the new fingerprint while old artifacts retain their fingerprint and remain recoverable with the old key. Never use production private keys, live Admin sends, or application-database fallback in these tests.
- [ ] Document an initial operator-performed off-host recovery drill and the evidence to record before production reliance. Do not claim the drill already happened, gate Telegram activation on it, or add automatic production decryption. Fixture restore success does not label future production artifacts restore-tested.
- [ ] Explain that checksums detect corruption but do not independently prove origin; retain the accepted trusted Bot-to-Admin delivery and age integrity model without adding signatures. Run relevant existing regressions and actual recovery checks; archive listing or fake adapter success alone is insufficient.

### Recommended Model

**Model:** GPT-6-Astra
**Reason:** Secure offline verification and reassembly, real decrypt-and-restore integration, key rotation, and recovery guidance span multiple systems with high failure impact.
