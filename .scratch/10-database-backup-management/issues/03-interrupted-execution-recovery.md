# 03: Recover backup execution safely after interruption

**What to build:** Admins see accurate Database Backup outcomes after crashes or shutdown, and replacement execution cannot overlap an exporter left behind by the previous executor.

**Blocked by:** 02: Create an encrypted Database Backup on demand.

**Status:** ready-for-agent

- [ ] Integrate reconciliation and bounded shutdown with the application lifecycle. Establish that the previous executor and its children have stopped before replacement creation begins, including after database coordination is lost.
- [ ] On restart, recover completed artifacts only when durable completion state and checksums establish completion. A plausible-looking orphan file alone is never promoted to successful creation.
- [ ] Mark incomplete attempts interrupted, terminate remaining work as needed, and clean partial files while preserving healthy completed artifacts. Expose the reconciled state through existing Admin status.
- [ ] Give creation up to 30 seconds to finish on graceful shutdown, then terminate remaining child processes and mark the attempt interrupted; a stuck exporter cannot block shutdown indefinitely.
- [ ] Handle database-unavailable failures with safe local operational evidence and reconciliation where possible. Never fabricate persisted success or relax artifact/process safety to obtain a history entry.
- [ ] Use explicit disposable PostgreSQL targets and multiple connections plus controlled child processes to test lost coordination, crashes before/after durable completion, orphan rejection, reconciliation, and shutdown deadlines. Assert no exporter overlap and no plaintext fallback; run relevant regressions.
