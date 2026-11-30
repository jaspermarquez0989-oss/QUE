# Deploying the pharmacy queue with Docker and a Cloudflare Tunnel

The queue runs on the same VPS as the ERP (Pharma Vault), on its own subdomain, through the **same**
Cloudflare Tunnel:

```
                                          ┌─► app   (ERP stack)                erp.example.com
Cloudflare ──tunnel──► cloudflared ───────┤
               (runs in the ERP stack)    └─► queue (this stack) ──► mysql     queue.example.com
                                                 │                    └──► backup (daily dump)
                                                 └── medicine lookups ──► ERP, inside the VPS
```

- `compose.prod.yaml` runs three containers: `queue` (the app), `mysql` and `backup`.
- There is no cloudflared here. The ERP stack's cloudflared reaches `queue` over the Docker network
  `pharmacy-shared`, which both stacks join. Your MySQL stays on this stack's private network.
- Medicine lookups go straight to the ERP container (`http://pharma-vault:3000`), not out through
  Cloudflare and back.
- No port is published on the VPS. Cloudflare terminates HTTPS for both subdomains.

Replace `erp.example.com` / `queue.example.com` with your two subdomains throughout.

## Before you start

1. Your domain is on Cloudflare (its nameservers point at Cloudflare). Tunnel hostnames can only be
   created on a domain whose DNS Cloudflare runs.
2. The ERP is deployed and healthy by its `docs/DEPLOYMENT.md`. That guide also:
   - creates the shared network once: `docker network create pharmacy-shared`
   - adds the queue's public hostname to the tunnel: Subdomain `queue`, Service type **HTTP**,
     URL **`queue:3000`**
3. The ERP's `.env.production` has `INTEGRATION_API_TOKEN` set (`openssl rand -hex 32`), and the ERP
   was restarted after setting it (`pvc up -d`). The queue uses the same token.

## 1. Configure

Clone this repository next to the ERP's:

```bash
git clone <your queue repository url> pharmacy-queue && cd pharmacy-queue
cp .env.production.example .env.production
nano .env.production
```

| Variable | What to put |
| --- | --- |
| `SESSION_SECRET` | `openssl rand -hex 48` |
| `APP_TIMEZONE` | your business time zone, for example `Asia/Manila`: the day's queue resets at midnight here |
| `ERP_API_TOKEN` | exactly the ERP's `INTEGRATION_API_TOKEN` |
| `DB_PASSWORD`, `DB_ROOT_PASSWORD` | `openssl rand -base64 24` (each) |

Leave `ERP_API_BASE_URL` unset; `compose.prod.yaml` points it at the ERP container and also sets the
ERP's field mapping (`docs/erp-inventory-integration.md` explains each setting).

`.env.production` is git-ignored. Keep a copy somewhere safe: without `DB_*` you cannot restore the
database volume, and a new `SESSION_SECRET` signs every staff member out.

## 2. Start it

```bash
docker compose --env-file .env.production -f compose.prod.yaml up -d --build
docker compose --env-file .env.production -f compose.prod.yaml ps    # queue and mysql "healthy"
```

Each start runs `migrate.js` before the app: it creates missing tables and columns and never drops
anything, so the first start builds the schema and later starts keep it up to date.

Create the first staff account (it asks for the name, email and password):

```bash
docker compose --env-file .env.production -f compose.prod.yaml exec queue node createStaff.js
```

Check the ERP connection with a medicine you know is in the ERP:

```bash
docker compose --env-file .env.production -f compose.prod.yaml exec queue \
  node --input-type=module -e "import {findErpMedicineMatch} from './services/erpInventory.js'; console.log(await findErpMedicineMatch('Biogesic 500 mg'))"
```

A match prints `{ name: ... }`, no match prints `null`; anything else throws an error naming the
problem (see Troubleshooting).

Open `https://queue.example.com/staff/login` for staff and `https://queue.example.com/customer` for
customers.

## Localhost mode (no tunnel)

To use the queue on the machine it runs on, for example a laptop, or before the tunnel exists, start
the ERP in its localhost mode (its `docs/DEPLOYMENT.md`), then add `compose.localhost.yaml` here:

```bash
docker compose --env-file .env.production -f compose.prod.yaml -f compose.localhost.yaml up -d
```

Staff use `http://localhost:3001/staff/login` and customers `http://localhost:3001/customer`, on that
computer only. The session cookie works over plain `http://`. Medicine lookups still go to the ERP
container directly. Switch back by running the normal `up -d` command without the localhost file.
`QUEUE_LOCAL_PORT` (set in your shell) picks another port.

## Day to day

Shorten the commands once per shell: `alias qc='docker compose --env-file .env.production -f compose.prod.yaml'`.

| Task | Command |
| --- | --- |
| Logs | `qc logs -f queue` (also `mysql`, `backup`) |
| Status | `qc ps` |
| Restart the app | `qc restart queue` |
| Add a staff account | `qc exec queue node createStaff.js` |
| Stop everything | `qc down` (data stays in the `mysql_data` volume) |
| Health check from the VPS | `qc exec queue node -e "fetch('http://127.0.0.1:3000/health').then(r=>console.log(r.status))"` |

The two stacks start and stop independently. Restarting the ERP does not restart the queue, but while
the ERP (or its cloudflared) is down, the queue's subdomain is unreachable and, if only the ERP app is
down, prescription submissions are refused because medicines cannot be checked.

## Upgrading

```bash
git pull
qc up -d --build      # rebuilds the image; migrate.js runs on start-up
```

Take a backup first (below).

## Backups

The `backup` service writes a compressed dump to `./backups/` at start-up and then every 24 hours,
keeping the last `BACKUP_KEEP_DAYS` (14). Copy them off the VPS, as with the ERP's backups.

Back up right now, by hand:
`qc exec -T mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --no-tablespaces "$MYSQL_DATABASE"' | gzip > manual-$(date +%F).sql.gz`.

**Restore** into the running database (this replaces its contents; stop the app first):

```bash
qc stop queue
qc exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "DROP DATABASE \`$MYSQL_DATABASE\`; CREATE DATABASE \`$MYSQL_DATABASE\` CHARACTER SET utf8mb4"'
gunzip -c backups/pharmacy-queue-YYYYMMDD-HHMMSS.sql.gz | qc exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE"'
qc start queue
```

## The ERP on another machine

If the queue runs on a different VPS from the ERP, that VPS needs its own tunnel:

1. Create a second tunnel in Cloudflare with one public hostname, `queue.example.com` →
   `http://queue:3000`, and copy its token.
2. Remove the `shared` network from `compose.prod.yaml` (the `networks:` entry under `queue` and the
   `shared:` block at the bottom), and add a cloudflared service like the ERP's, with
   `TUNNEL_TOKEN` in `.env.production`.
3. Set `ERP_API_BASE_URL=https://erp.example.com` in `.env.production`. If Cloudflare Access protects
   the ERP's hostname, add a bypass (or a service token) for `/api/v1/integrations/*`.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `network pharmacy-shared declared as external, but could not be found` | Create it once: `docker network create pharmacy-shared` (the ERP needs it too). |
| `502` on `queue.example.com` | `qc ps` must show `queue` healthy. Check the tunnel's public hostname URL is `http://queue:3000` and that the ERP's cloudflared joined `pharmacy-shared` (`docker network inspect pharmacy-shared` lists it). |
| Staff sign-in succeeds but you land back on the login page | The secure cookie is not being accepted: keep `TRUST_PROXY: 1` (set in `compose.prod.yaml`) and always use the `https://` address. |
| `queue` restarts in a loop | `qc logs queue`. `SESSION_SECRET must be set` means it is missing; `Migration failed` with an access error means the MySQL password differs from the one the data volume was created with. |
| `ERP inventory could not be reached or timed out` | The ERP app is down or not on `pharmacy-shared`. From the VPS: `qc exec queue node -e "fetch('http://pharma-vault:3000/api/v1/up').then(r=>console.log(r.status))"` must print `200`. |
| `ERP inventory returned HTTP 401` | `ERP_API_TOKEN` differs from the ERP's `INTEGRATION_API_TOKEN`. Fix it, then `qc up -d`. |
| `ERP inventory returned HTTP 503` | The ERP has no `INTEGRATION_API_TOKEN`: set it in the ERP's `.env.production` and `pvc up -d` there. |
| Queue times are 8 hours off, or "today" starts at the wrong hour | `APP_TIMEZONE` is wrong or missing. Fix it and `qc up -d`. |
| Everyone was signed out | Sessions live in the app's memory, so a restart or deploy signs staff out. They sign in again. |

## Deploying on Vercel

Vercel runs the Express app in a serverless function. The root `index.js` exports the app, and
[`vercel.json`](../vercel.json) includes the Handlebars views and runs the schema migration during
each deployment build. Vercel serves files in `public/` through its CDN; `express.static()` does not
serve them on Vercel.

Use the Neon **Free** plan for a test deployment only. This queue handles customer and prescription
information: do not enter real records until the hosting and database providers, access controls,
retention, and backups have been reviewed for your privacy and compliance requirements.

1. Import this GitHub repository into Vercel as a new project. Keep the repository root as the
   project root.
2. From the Vercel Marketplace, install the Neon integration, create a database on its Free plan,
   and connect it to this project. Make sure `DATABASE_URL` is available to the Production and
   Preview environments. Add `DB_DIALECT=postgres` and a long random `SESSION_SECRET` to those
   environments as well. Keep `SESSION_SECRET` stable across deployments.
3. Deploy the project. The configured build command runs `npm run migrate` against the connected
   database before Vercel builds the Express function. The migration creates the application tables
   and the PostgreSQL-backed session table.
4. Create the first staff account from a trusted local machine after linking the Vercel project:

   ```powershell
   npx vercel@latest env pull .env.vercel --environment=production
   $env:DOTENV_CONFIG_PATH = ".env.vercel"
   npm run create:staff
   Remove-Item Env:DOTENV_CONFIG_PATH
   ```

   The command prompts for staff details and a password; do not put credentials in the repository
   or chat. The `.env.vercel` file contains production secrets and must remain private.
5. Set `ERP_API_BASE_URL` and `ERP_API_TOKEN` in Vercel when Pharma Vault is available. The token
   must match the ERP's `INTEGRATION_API_TOKEN`; see
   [`erp-inventory-integration.md`](./erp-inventory-integration.md). Until then, medicine
   validation and prescription flows that require the ERP fail closed.

Vercel-backed sessions are stored in PostgreSQL so staff authentication survives function
restarts. The generated upload middleware writes to local disk and is not durable on Vercel; use
object storage before adding upload routes.
