# Voltix (`tele-bot`)

Telegram-native marketplace bot with a double-entry ledger, wallet top-ups, Wallex OTC integration, and PostgreSQL persistence.

The bot runs via Telegram **long polling** (no inbound webhook port or reverse proxy is required).

---

## Prerequisites (Ubuntu 22.04 / 24.04 LTS)

- An Ubuntu server with `sudo` access and outbound internet access (for Telegram API, Wallex API, and any configured product providers).
- Docker Engine and the Docker Compose v2 plugin (`docker compose`).

### 1. Install Docker & Docker Compose on Ubuntu

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
```

Allow your user to run `docker` without `sudo` (log out and back in afterward):

```bash
sudo usermod -aG docker "$USER"
```

Verify installation:

```bash
docker --version
docker compose version
```

---

## Deployment

### 2. Clone the Repository

```bash
git clone <your-repo-url> tele-bot
cd tele-bot
```

### 3. Configure Environment Variables

Copy `.env.example` to `.env` and lock down its permissions:

```bash
cp .env.example .env
chmod 600 .env
```

Generate a 32-byte hex encryption key for `CREDENTIALS_ENCRYPTION_KEY`:

```bash
openssl rand -hex 32
```

Edit `.env` and set the required values:

```bash
nano .env
```

Key variables to configure:

| Variable | Description |
|---|---|
| `BOT_TOKEN` | Telegram bot token from [@BotFather](https://t.me/BotFather) |
| `ADMIN_IDS` | Comma-separated Telegram user IDs for admins (e.g., `123456789,987654321`) |
| `TELEGRAM_OPS_GROUP_ID` | Optional Telegram group/channel ID for ops notifications |
| `WALLEX_API_KEY` | Wallex OTC API key |
| `WALLEX_API_BASE_URL` | Wallex API base URL (default: `https://api.wallex.ir`) |
| `CREDENTIALS_ENCRYPTION_KEY` | 32-byte hex (or base64) key generated with `openssl rand -hex 32` |
| `TOPUP_MIN_USD` / `TOPUP_MAX_USD` | Wallet top-up limits in USD |
| `POSTGRES_USER` | PostgreSQL user used by `compose.yaml` (default: `postgres`) |
| `POSTGRES_PASSWORD` | Strong URL-safe PostgreSQL password (no `@`, `:`, `/`, `#`, `?`, `%`, or quotes; generate with `openssl rand -hex 24`) |
| `POSTGRES_DB` | PostgreSQL database name (default: `tele_bot`) |

> **Note:** `compose.yaml` automatically constructs `DATABASE_URL` inside Docker from `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB` pointing to the `postgres` service, overriding any `localhost` `DATABASE_URL` in `.env`.

Optional provider bootstrap variables (`PRODSELLER_*`, `PIXVERIFY_*`) can also be set in `.env` if you want them registered automatically on first boot.

### 4. Build and Start

```bash
docker compose up -d --build
```

What happens on startup:
1. `postgres` starts and waits until `pg_isready` passes.
2. `migrate` runs `drizzle-kit migrate` to apply all pending SQL migrations in `drizzle/`, then exits.
3. `bot` starts once `migrate` completes successfully.

### 5. Verify Deployment

Check service status:

```bash
docker compose ps
```

Follow bot logs:

```bash
docker compose logs -f bot
```

You should see:
```
Setting up Telegram command menus and chat menu button...
Starting Voltix with long polling...
Voltix is running as @<your_bot_username> (ID: <bot_id>)
```

---

## Operations & Maintenance

### Update / Redeploy

```bash
git pull
docker compose up -d --build
```

Pending database migrations in `drizzle/` will run automatically via the `migrate` service before `bot` restarts.

### View Logs

```bash
docker compose logs -f bot
docker compose logs --tail=100 postgres
```

### Restart or Stop

```bash
docker compose restart bot
docker compose down
```

> `docker compose down` stops and removes containers while preserving the `postgres_data` volume. Never pass `-v` unless you intend to delete the database.

### Database Backup & Restore

Create a backup:

```bash
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-tele_bot}" > backup_$(date +%F_%H-%M-%S).sql
```

Restore from a backup:

```bash
cat backup_file.sql | docker compose exec -T postgres psql -U "${POSTGRES_USER:-postgres}" "${POSTGRES_DB:-tele_bot}"
```

### Firewall (UFW)

Because the bot uses Telegram long polling, no inbound ports need to be opened for the bot or PostgreSQL. Ensure SSH is allowed before enabling UFW:

```bash
sudo ufw allow OpenSSH
sudo ufw enable
sudo ufw status
```
