# Manual Database Backup creation

Configure `BACKUP_STORAGE_DIR` as a dedicated, writable directory on a persistent filesystem. Configure `BACKUP_AGE_RECIPIENT` with one age public recovery key. Keep its private key off this host. A changed public key is read after application restart; each manifest records the fingerprint used for that Database Backup.

The bot must have `pg_dump` and `age` on `PATH`, plus PostgreSQL access through `DATABASE_URL`. The custom-format dump contains the selected database's schema and data, including Drizzle migration metadata stored in that database. It does not contain cluster roles, server configuration, or files referenced outside PostgreSQL.

Host limits are positive byte or millisecond integers. Defaults:

| Variable | Default |
| --- | ---: |
| `BACKUP_DIRECTORY_MAX_BYTES` | 10 GiB |
| `BACKUP_ARTIFACT_MAX_BYTES` | 1 GiB |
| `BACKUP_MIN_FREE_BYTES` | 1 GiB |
| `BACKUP_CREATION_TIMEOUT_MS` | 30 minutes |

The directory budget counts allocated blocks for files in the backup directory, including temporary output. A failed creation removes only its own files. The manifest and Database Backup attempt record contain checksums and creation evidence; they do not assert that decryption or restoration succeeded.
