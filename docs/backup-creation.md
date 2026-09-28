# Manual Database Backup creation

Configure `BACKUP_STORAGE_DIR` as a dedicated, writable directory on a persistent filesystem. Configure `BACKUP_AGE_RECIPIENT` with one age public recovery key. Keep its private key off this host. A changed public key is read after application restart; each manifest records the fingerprint used for that Database Backup.

The bot must have `pg_dump` and `age` on `PATH`, plus PostgreSQL access through `DATABASE_URL`. The custom-format dump contains the selected database's schema and data, including Drizzle migration metadata stored in that database. It does not contain cluster roles, server configuration, or files referenced outside PostgreSQL.

Host limits are positive byte or millisecond integers. Defaults:

| Variable                     |    Default |
| ---------------------------- | ---------: |
| `BACKUP_DIRECTORY_MAX_BYTES` |     10 GiB |
| `BACKUP_ARTIFACT_MAX_BYTES`  |      1 GiB |
| `BACKUP_MIN_FREE_BYTES`      |      1 GiB |
| `BACKUP_CREATION_TIMEOUT_MS` | 30 minutes |

The directory budget counts allocated blocks for files in the backup directory, including temporary output. A failed creation removes only its own files. The manifest and Database Backup attempt record contain checksums and creation evidence; they do not assert that decryption or restoration succeeded.

On startup, the bot takes an exclusive executor fence in `BACKUP_STORAGE_DIR` before reconciling attempts. Use a persistent directory local to the executor host and do not manually remove `.backup-executor.lock` while a bot or exporter may still run. A replacement stops child process groups recorded by a crashed predecessor before it can create another backup. An active database attempt left by a crash is marked interrupted and its files are removed; a completed file with no persisted success record is not promoted. Persisted successes are checked against their manifest and ciphertext checksums, and a damaged or missing local artifact is shown as unavailable.

Shutdown allows an active creation 30 seconds to finish. After that, the worker kills its child processes and records interruption when PostgreSQL is available. If PostgreSQL is unavailable, the bot logs only the attempt ID and safe failure code; the active row is reconciled on a later startup or request. No backup can start until that reconciliation and the executor fence succeed.
