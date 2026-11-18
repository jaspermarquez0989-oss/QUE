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

## 1. Enable the ERP endpoint

Deploy or run Pharma Vault and make its HTTP(S) origin reachable from the
machine/container running QUE. Set an `INTEGRATION_API_TOKEN` in Pharma Vault's
environment. Generate a strong token on a trusted machine, for example:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Use the same token value in both applications' local environment settings.
Pharma Vault requires a token of at least 32 characters and provides this
endpoint only when the token is configured. Keep it out of source control,
screenshots, tickets, and chat; use a read-only integration token.

If running in Docker, configure the ERP token in the ERP's deployment
environment and restart/recreate the ERP service as required by its
`docs/INTEGRATIONS.md`. Use a hostname reachable from QUE: for containers on the
same Docker network this may be the ERP service name and internal port; do not
assume `localhost` from QUE points to the ERP container.

## 2. Configure QUE

In QUE's project root, add the following settings to its local `.env`. Keep the
existing database/session settings. Do not copy the token into
[`.env.example`](../.env.example); that file is a public template.

```dotenv
ERP_API_BASE_URL=https://your-erp-host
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

Replace `https://your-erp-host` with the ERP origin QUE can reach. The defaults
in [`services/erpInventory.js`](../services/erpInventory.js) already match this
endpoint and response format, so in most setups only `ERP_API_BASE_URL` and
`ERP_API_TOKEN` are needed. The remaining lines make the mapping explicit and
can be omitted unless overriding defaults. Do not put credentials in the URL.
After changing `.env`, restart QUE.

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

From QUE's project root, replace the example with a medicine known to exist in
the ERP:

```powershell
node --input-type=module -e "import 'dotenv/config'; import {findErpMedicineMatch} from './services/erpInventory.js'; console.log(await findErpMedicineMatch('KNOWN ERP MEDICINE'));"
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
  alias matched an active product with a sellable unit. Confirm the item is
  active and that product/generic/brand name is entered correctly.
- **“did not contain an array”:** Confirm `ERP_MEDICINE_ITEMS_PATH=data`.
- **“missing an availability field”:** Confirm the ERP returned `status` and
  that `ERP_MEDICINE_ACTIVE_PATH=status`.
- **Timeout/unreachable:** Ensure the ERP origin is reachable from the QUE
  process and check DNS, firewall, port, and TLS trust.

If ERP settings are missing or the ERP check fails, prescription submissions
fail closed and staff cannot mark an item prepared. The adapter sends one GET
request per unique medicine name checked; it does not cache or paginate
responses, and it does not send stock quantities to the customer UI.
