# Pharma Vault ERP inventory connection

The queue now uses Pharma Vault's read-only medicine integration endpoint:

```text
GET /api/v1/integrations/medicines?q=<medicine name>&limit=50
Authorization: Bearer <INTEGRATION_API_TOKEN>
```

The ERP source is [Pharma Vault](https://github.com/pehlpgamer-cpu/ERP-project---pharma-vault).
Its [`docs/INTEGRATIONS.md`](https://github.com/pehlpgamer-cpu/ERP-project---pharma-vault/blob/main/docs/INTEGRATIONS.md)
defines this contract. The endpoint returns active products that have a sellable
unit, searches product, generic, and brand names, and does not expose prices or
stock quantities. The queue only reads and exactly matches medicine names; it
does not change ERP inventory.

## 1. Enable the ERP endpoint locally

The cloned ERP repository is at
[`../ERP-project---pharma-vault`](../../ERP-project---pharma-vault) when both
projects are siblings under `C:\laragon\www`. The QUE customer page calls its
server-side lookup endpoint; the customer's browser does not call the ERP
directly.

For local development, install/start Docker Desktop if it is not already
available. In PowerShell, from the ERP project root:

```powershell
Copy-Item .env.example .env
```

Edit the ERP `.env` locally:

```dotenv
DEV_APP_PORT=3001
INTEGRATION_API_TOKEN=<a private random token of at least 32 characters>
```

Generate a token locally with Node.js and paste its output into both local
`.env` files; do not send or commit it:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Start and seed the ERP's development database:

```powershell
docker compose -f compose.dev.yaml up -d
docker compose -f compose.dev.yaml exec app npm run db:seed
```

The ERP API should then be available to a host-run QUE app at
`http://127.0.0.1:3001`. The dev compose maps port 3001 on the Windows host to
port 3000 inside the ERP container. The seeded catalog includes
`Paracetamol 500 mg Tablet`, which can be used for a test lookup.

For production, deploy both apps on a network that permits QUE to reach the ERP,
configure the same secret in QUE and ERP, and use the ERP's internal service
address when available. Do not assume `localhost` inside a container refers to
another container.

## 2. Configure QUE

In QUE's project root, copy `.env.example` to `.env` if needed. Keep the
existing database/session settings and set `ERP_API_TOKEN` to the same secret
as the ERP's `INTEGRATION_API_TOKEN`. Do not copy the token into
[`.env.example`](../.env.example); that file is a public template.

```dotenv
ERP_API_BASE_URL=http://127.0.0.1:3001
ERP_API_TOKEN=the-same-INTEGRATION_API_TOKEN
ERP_MEDICINE_SEARCH_PATH=/api/v1/integrations/medicines?q={query}&limit=50
ERP_MEDICINE_ITEMS_PATH=data
ERP_MEDICINE_NAME_PATH=name
ERP_MEDICINE_ALIAS_PATHS=genericName,brandNames
ERP_MEDICINE_ACTIVE_PATH=status
ERP_MEDICINE_ACTIVE_VALUE=ACTIVE
ERP_API_TOKEN_HEADER=Authorization
ERP_API_TOKEN_PREFIX="Bearer "
ERP_API_TIMEOUT_MS=5000
```

For local development, the defaults in
[`services/erpInventory.js`](../services/erpInventory.js) match the ERP on
`http://127.0.0.1:3001`; only `ERP_API_TOKEN` needs to be added to QUE's local
`.env`. For another deployment, set `ERP_API_BASE_URL` to the origin that QUE
can reach. The remaining lines make the mapping explicit and can be omitted
unless overriding defaults. Do not put credentials in the URL. After changing
`.env`, restart QUE.

The expected response shape is:

```json
{
  "data": [
    {
      "sku": "SKU-1",
      "name": "Biogesic 500 mg",
      "genericName": "Paracetamol",
      "brandNames": ["Biogesic"],
      "status": "ACTIVE"
    }
  ]
}
```

The adapter reads the array at `data`, compares `name`, `genericName`, and
`brandNames`, and requires `status` to equal `ACTIVE`. Matching trims and
collapses whitespace and ignores letter case; partial/fuzzy matches are not
accepted. The ERP endpoint itself searches the submitted text in product,
generic, and brand names.

## 3. Test the connection

With the ERP running and both tokens set, run this from QUE's project root:

```powershell
node --input-type=module -e "import 'dotenv/config'; import {findErpMedicineMatch} from './services/erpInventory.js'; console.log(await findErpMedicineMatch('Paracetamol 500 mg Tablet'));"
```

A match prints an object with the canonical ERP medicine name. `null` means the
request succeeded but no exact name or alias matched. Configuration,
authentication, network, timeout, or response errors are reported as
`ErpInventoryError`.

Then test the customer prescription name check and submit a test prescription.
The server checks ERP inventory again on submission. Staff preparation also
requires a successful current ERP match.

## Troubleshooting and behavior

- **401:** `ERP_API_TOKEN` differs from the ERP's `INTEGRATION_API_TOKEN`, or the
  bearer header is not reaching the ERP. Check both local environment settings.
- **503:** The ERP integration endpoint is disabled because its token is unset,
  or the ERP service is unavailable.
- **404:** Check the ERP base URL and the `/api/v1/integrations/medicines` path.
- **422:** Check the `q` query parameter and that the full search path includes
  `{query}`.
- **`null` from the test:** The ERP returned successfully, but no exact name or
  alias matched an active product with a sellable unit. Confirm the ERP seed
  completed, the item is active, and the product/generic/brand name is correct.
- **“did not contain an array”:** Confirm `ERP_MEDICINE_ITEMS_PATH=data`.
- **“missing an availability field”:** Confirm the ERP returned `status` and
  that `ERP_MEDICINE_ACTIVE_PATH=status`.
- **Timeout/unreachable:** Ensure the ERP origin is reachable from the QUE
  process and check DNS, firewall, port, and TLS trust.

If ERP settings are missing or the ERP check fails, prescription submissions
fail closed and staff cannot mark an item prepared. The adapter sends one GET
request per unique medicine name checked; it does not cache or paginate
responses, and it does not send stock quantities to the customer UI.

**Availability meaning:** Pharma Vault's integration endpoint confirms that a
medicine is an active product with a sellable unit and matches by name/alias.
It intentionally does not expose per-branch on-hand quantity. The customer
check therefore confirms catalog availability, not that units are currently
in stock.
