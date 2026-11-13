# Connecting the ERP/POS inventory API

The pharmacy queue reads medicine records from the ERP through the read-only
adapter in [`services/erpInventory.js`](../services/erpInventory.js). The queue's
own MySQL connection in [`models/db.js`](../models/db.js) remains separate. The
adapter sends medicine names to the ERP with HTTP `GET` requests; it does not
create, update, or deduct ERP inventory.

The adapter uses the Node.js built-in `fetch` API; run it with Node.js 18 or
newer.

## What the ERP API must provide

The ERP team should provide:

1. A read-only `GET` search endpoint on the ERP host.
2. A search parameter that accepts a medicine name and returns candidate
   inventory records. The API should search the name and any aliases customers
   may enter.
3. A JSON response containing an array of records in one response. The adapter
   does not follow pagination.
4. The JSON paths for each record's display name, optional aliases, and
   active/eligible status (if the endpoint does not filter ineligible records).
5. An API token or other read-only authentication details, if required.

The endpoint must return enough candidates for the adapter to perform its own
exact comparison. The adapter trims and collapses whitespace and ignores case,
but it does not accept partial or fuzzy matches. A search endpoint that only
searches the display name may not find an alias such as a generic or brand name;
configure the endpoint to search those fields too.

## Configure the app

1. From the project root, open the existing local `.env` file. Do not replace
   it: keep its database and session settings and add the ERP settings below.
   `.env` is ignored by Git.
2. Set `ERP_API_BASE_URL` to the ERP API origin, with no username, password, or
   token in the URL. For example:

   ```dotenv
   ERP_API_BASE_URL=https://erp.example.local
   ```

3. Set `ERP_MEDICINE_SEARCH_PATH` to a relative path on that same origin. Put
   `{query}` where the URL-encoded medicine name belongs:

   ```dotenv
   ERP_MEDICINE_SEARCH_PATH=/api/inventory/search?q={query}
   ```

   For an endpoint using a different parameter, change the path, for example
   `/api/products?medicine={query}`. The path must include `{query}` and must
   resolve to the same origin as `ERP_API_BASE_URL`.
4. Map the ERP JSON response using dot-separated paths. For example, given:

   ```json
   {
     "data": {
       "items": [
         {
           "medicine": {
             "name": "Acetaminophen 500 mg",
             "genericName": "Paracetamol",
             "brandNames": ["Sample Brand"]
           },
           "status": "ACTIVE"
         }
       ]
     }
   }
   ```

   configure:

   ```dotenv
   ERP_MEDICINE_ITEMS_PATH=data.items
   ERP_MEDICINE_NAME_PATH=medicine.name
   ERP_MEDICINE_ALIAS_PATHS=medicine.genericName,medicine.brandNames
   ERP_MEDICINE_ACTIVE_PATH=status
   ERP_MEDICINE_ACTIVE_VALUE=ACTIVE
   ```

   `ERP_MEDICINE_ITEMS_PATH` points to the records array. Set it to an empty
   value (`ERP_MEDICINE_ITEMS_PATH=`) if the JSON response itself is an array.
   Alias paths are optional, comma-separated, and can point to either a string
   or an array of strings. If `ERP_MEDICINE_ACTIVE_PATH` is set, every returned
   record must contain that field; records whose value does not equal
   `ERP_MEDICINE_ACTIVE_VALUE` (case-insensitively) are ignored. If no active
   field is configured, the ERP endpoint must return only eligible records.
5. If the ERP requires a token, store it in `ERP_API_TOKEN` in the local `.env`.
   By default the adapter sends `Authorization: Bearer <token>`. For an API-key
   header, configure it like this instead:

   ```dotenv
   ERP_API_TOKEN=your-local-token
   ERP_API_TOKEN_HEADER=X-API-Key
   ERP_API_TOKEN_PREFIX=
   ```

   Do not commit the real `.env` or paste tokens into source code, tickets, or
   chat. Ask the ERP administrator for a least-privilege, read-only credential.
6. Optionally adjust `ERP_API_TIMEOUT_MS` (default `5000`; allowed range
   `250`–`30000` milliseconds). Save `.env` and restart the Node app so it loads
   the new settings.

The same variable list and blank template values are in
[`.env.example`](../.env.example). Copy only the ERP entries into an existing
`.env`; do not overwrite local database credentials.

## Test the connection

From the project root, replace the example name with an item known to be in the
ERP inventory:

```powershell
node --input-type=module -e "import 'dotenv/config'; import {findErpMedicineMatch} from './services/erpInventory.js'; console.log(await findErpMedicineMatch('KNOWN ERP MEDICINE'));"
```

The command should print an object containing the ERP display name for a match,
or `null` when the endpoint responds successfully but no exact name or alias
matches. A configuration, authentication, network, timeout, or response-shape
problem throws an `ErpInventoryError` instead.

Then start the app and check a known name in the customer prescription form. A
successful lookup displays the matched ERP name. A non-match is rejected on
prescription submission as well; the server repeats the lookup and does not
trust the browser's live check. Staff also re-check ERP inventory before an
item can be marked prepared. Test with approved test data.

## Runtime behavior and troubleshooting

- Missing settings or ERP failures fail closed: prescription submissions are
  blocked, and staff cannot mark an item prepared until the check works.
- An HTTP `401` or `403` usually means the token or permission is incorrect.
  Ask the ERP administrator to confirm the read-only credential and required
  header.
- An HTTP `404` usually means `ERP_MEDICINE_SEARCH_PATH` is incorrect.
- “Did not contain an array” means `ERP_MEDICINE_ITEMS_PATH` does not point to
  the response array, or should be blank for a top-level array.
- “Missing a medicine name” means `ERP_MEDICINE_NAME_PATH` is wrong or the ERP
  record has no name.
- “Missing an availability field” means `ERP_MEDICINE_ACTIVE_PATH` is set to a
  path absent from an item. Correct the path, or clear it only if the endpoint
  already filters to eligible inventory.
- A successful response with no match means the exact name/alias was not among
  the returned candidates. Confirm the search endpoint searches alias fields
  and that the configured alias paths match the JSON response.
- A timeout or unreachable error means the app server cannot reach the ERP
  origin within `ERP_API_TIMEOUT_MS`; check network access, DNS, firewall, and
  TLS certificate trust. Do not disable TLS verification to work around it.

The adapter makes one GET request per unique medicine name being checked. It
does not read or change stock quantities, perform fuzzy matching, paginate
results, or cache ERP responses. ERP medicine names are sent to the configured
ERP endpoint for matching.
