# Queue INTEGRATION_API_TOKEN Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The pharmacy queue (QUE) uses two tokens with the same names as the ERP: `INTEGRATION_API_TOKEN` (the secret other systems present *to* the queue) and `ERP_API_TOKEN` (the secret the queue presents *to* the ERP).

**Architecture:** Today the queue's inbound kiosk endpoints are guarded by `KIOSK_API_TOKEN` (`middleware/kioskToken.js`). That variable is renamed to `INTEGRATION_API_TOKEN`, matching the ERP's `INTEGRATION_API_TOKEN` naming and its rules (32+ visible characters, no spaces, checked at start-up; empty = endpoints off). `KIOSK_API_TOKEN` stays readable as a fallback so running deployments keep working. `ERP_API_TOKEN` (outbound, `services/erpInventory.js`, `services/kioskSync.js`) does not change in code; its docs and examples are made explicit.

**Tech Stack:** Node.js 22+/24 ESM, Express 4, `node:test`, Docker Compose.

**Spec:** The request "The QUE needs INTEGRATION_API_TOKEN and ERP_API_TOKEN" (2026-11-30), read as above. The two values are different secrets: the queue's `INTEGRATION_API_TOKEN` must equal the kiosk's `QUEUE_API_TOKEN`; the queue's `ERP_API_TOKEN` must equal the ERP's `INTEGRATION_API_TOKEN`.

## Global Constraints

- Inbound variable name: `INTEGRATION_API_TOKEN`; legacy fallback: `KIOSK_API_TOKEN` (used only when `INTEGRATION_API_TOKEN` is unset or empty).
- Outbound variable name: `ERP_API_TOKEN` (unchanged), with `ERP_API_TOKEN_HEADER` / `ERP_API_TOKEN_PREFIX` unchanged.
- Token format (same rule and wording style as the ERP's `configCheck.js`): `/^[\x21-\x7e]{32,}$/`; error text `INTEGRATION_API_TOKEN must be at least 32 visible characters without spaces (openssl rand -hex 32)`.
- Empty or unset inbound token: endpoints answer 503, never open. Wrong token: 401.
- Accepted request headers unchanged: `Authorization: Bearer <token>` or `X-API-Key: <token>`.
- Kiosk side unchanged: it keeps sending `QUEUE_API_TOKEN`.
- Keep CRLF line endings in files that already use them.

## Review Focus

- Both `INTEGRATION_API_TOKEN` and `KIOSK_API_TOKEN` set to different values → `INTEGRATION_API_TOKEN` wins; the old value is refused (401). Tested in Task 1.
- `INTEGRATION_API_TOKEN=""` with `KIOSK_API_TOKEN` set → falls back to `KIOSK_API_TOKEN` (empty means unset, as in the ERP). Tested in Task 1.
- Someone copies the ERP's `INTEGRATION_API_TOKEN` value into the queue's `INTEGRATION_API_TOKEN` (same name, different secret) → the kiosk's tickets get 401. Not code-testable; Task 2's docs and `.env` comments must state which value goes where, in one line each.
- A short legacy `KIOSK_API_TOKEN` (under 32 characters) in a running deployment → start-up must refuse with the error naming the variable actually set (`KIOSK_API_TOKEN must be ...`), so the operator knows what to fix. Tested in Task 1.
- Token with a trailing newline or space (copied from a terminal) → refused at start-up, not silently mismatched at request time. Tested in Task 1 (`"a".repeat(40) + " "`).

---

### Task 1: Queue reads and checks `INTEGRATION_API_TOKEN`

**Files:**
- Modify: `middleware/kioskToken.js` (whole file: rename guard input, add config helpers)
- Modify: `index.js` (call the start-up check before `app.listen`, near line 137)
- Test: `tests/kioskTicket.test.js` (existing token-guard test switches to the new name), `tests/integrationToken.test.js` (new)

**Interfaces:**
- Produces (in `middleware/kioskToken.js`):
  - `integrationToken(env = process.env) -> { name: "INTEGRATION_API_TOKEN" | "KIOSK_API_TOKEN", value: string } | null` — the inbound token and which variable it came from; `null` when neither is set (empty string counts as unset).
  - `assertIntegrationToken(env = process.env) -> void` — throws `Error("<name> must be at least 32 visible characters without spaces (openssl rand -hex 32)")` when a token is set and fails the format rule; does nothing when none is set.
  - `requireKioskToken(req, res, next)` — same export name and responses as today (503 / 401 / next), but compares against `integrationToken()?.value`. 503 body: `{ error: "The integration API is not enabled." }`; 401 body: `{ error: "A valid integration token is required." }`.
- Consumes: nothing new.

- [ ] **Step 1: Write the failing tests** in `tests/integrationToken.test.js`:

```js
import assert from "node:assert/strict";
import test from "node:test";
import { assertIntegrationToken, integrationToken, requireKioskToken } from "../middleware/kioskToken.js";

const GOOD = "a".repeat(40);
const OLD = "b".repeat(40);

test("INTEGRATION_API_TOKEN is the inbound token", () => {
  assert.deepEqual(integrationToken({ INTEGRATION_API_TOKEN: GOOD }), { name: "INTEGRATION_API_TOKEN", value: GOOD });
});
test("KIOSK_API_TOKEN is used only when INTEGRATION_API_TOKEN is unset or empty", () => {
  assert.deepEqual(integrationToken({ KIOSK_API_TOKEN: OLD }), { name: "KIOSK_API_TOKEN", value: OLD });
  assert.deepEqual(integrationToken({ INTEGRATION_API_TOKEN: "", KIOSK_API_TOKEN: OLD }), { name: "KIOSK_API_TOKEN", value: OLD });
  assert.equal(integrationToken({ INTEGRATION_API_TOKEN: GOOD, KIOSK_API_TOKEN: OLD }).value, GOOD);
  assert.equal(integrationToken({}), null);
});
test("start-up check refuses short or spaced tokens and names the variable", () => {
  assert.throws(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: "short" }), /^Error: INTEGRATION_API_TOKEN must be at least 32/);
  assert.throws(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: `${GOOD} ` }), /INTEGRATION_API_TOKEN/);
  assert.throws(() => assertIntegrationToken({ KIOSK_API_TOKEN: "short" }), /^Error: KIOSK_API_TOKEN must be at least 32/);
  assert.doesNotThrow(() => assertIntegrationToken({ INTEGRATION_API_TOKEN: GOOD }));
  assert.doesNotThrow(() => assertIntegrationToken({}));
});
test("guard: new token passes, old token refused once the new one is set", () => {
  // request/response doubles as in tests/kioskTicket.test.js
  // with INTEGRATION_API_TOKEN=GOOD and KIOSK_API_TOKEN=OLD in process.env:
  //   Bearer GOOD -> next() called; Bearer OLD -> 401; X-API-Key GOOD -> next() called
  // with neither set -> 503
});
```

Fill the last test with the same `request()`/`response()` doubles `tests/kioskTicket.test.js` already uses; save and restore both env variables around it.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test tests/integrationToken.test.js`
Expected: FAIL — `integrationToken` / `assertIntegrationToken` are not exported.

- [ ] **Step 3: Implement `integrationToken`, `assertIntegrationToken` and the updated `requireKioskToken` in `middleware/kioskToken.js`** with the signatures, rule and messages above. Update the file's doc comment to name `INTEGRATION_API_TOKEN` (and the fallback).

- [ ] **Step 4: Call `assertIntegrationToken()` in `index.js`** once at start-up, before the server listens, so a bad token stops the app with that error (as the ERP does).

- [ ] **Step 5: Switch `tests/kioskTicket.test.js`'s guard test** from `KIOSK_API_TOKEN = "kiosk-secret"` to `INTEGRATION_API_TOKEN = "k".repeat(40)` (the old value is now too short for start-up, though the guard itself does not check format).

- [ ] **Step 6: Run the whole suite**

Run: `node --test tests/`
Expected: all pass (`tests/erpInventory.test.js`, `tests/kioskTicket.test.js`, `tests/kioskSync.test.js`, `tests/integrationToken.test.js`).

- [ ] **Step 7: Commit**

```bash
git add middleware/kioskToken.js index.js tests/integrationToken.test.js tests/kioskTicket.test.js
git commit -m "feat: queue reads INTEGRATION_API_TOKEN for inbound calls (KIOSK_API_TOKEN as fallback)"
```

### Task 2: Config, deployment files and docs name both tokens

**Files:**
- Modify: `.env.example`, `.env.production.example`, `compose.prod.yaml` (QUE)
- Modify: `docs/DEPLOYMENT.md` (QUE), `../ERP-project---pharma-vault/docs/INTEGRATIONS.md` (table row "Kiosk → queue", currently "queue's `KIOSK_API_TOKEN`")
- Modify: `../pharmasafe_kiosk/.env.example` (comment on `QUEUE_API_TOKEN`)
- Modify: `../e2e/compose.e2e.yaml` (`que-seed` env, line ~133: `KIOSK_API_TOKEN` → `INTEGRATION_API_TOKEN`, same value)
- Check: any `KIOSK_API_TOKEN` under the root `api/` folder or in `vercel.json` (the single-project Vercel setup) — rename the same way if present

**Interfaces:**
- Consumes: Task 1's variable names and fallback rule.

- [ ] **Step 1: `.env.example` and `.env.production.example`** — replace the `KIOSK_API_TOKEN=` block with:

```dotenv
# Inbound: the secret other systems (the PharmaSafe kiosk) present to this queue.
# Same value as the kiosk's QUEUE_API_TOKEN. Empty = kiosk endpoints off. openssl rand -hex 32
INTEGRATION_API_TOKEN=
```

and change the `ERP_API_TOKEN` comment to: `# Outbound: the secret this queue presents to the ERP = Pharma Vault's INTEGRATION_API_TOKEN (a different value from the one above).`

- [ ] **Step 2: `compose.prod.yaml`** — add under `queue.environment`: `INTEGRATION_API_TOKEN: ${INTEGRATION_API_TOKEN:-}` with the comment `# inbound: the kiosk's QUEUE_API_TOKEN; empty = kiosk endpoints off`. Keep `ERP_API_TOKEN` as is.

- [ ] **Step 3: Docs** — in `docs/DEPLOYMENT.md` add a two-row table (variable, direction, must equal); in the ERP's `INTEGRATIONS.md` change the "Kiosk → queue" token cell to "queue's `INTEGRATION_API_TOKEN` (= kiosk's `QUEUE_API_TOKEN`)" and add one sentence under the table: each app's `INTEGRATION_API_TOKEN` is its own inbound secret, so the ERP's and the queue's are different values. Kiosk `.env.example`: `QUEUE_API_TOKEN` comment says "= the queue's INTEGRATION_API_TOKEN".

- [ ] **Step 4: e2e and Vercel** — rename in `e2e/compose.e2e.yaml`; grep `api/` and `vercel.json` for `KIOSK_API_TOKEN` and rename any hit.

- [ ] **Step 5: Verify nothing still requires the old name**

Run (from `ERP-pharamacy`): `grep -rn "KIOSK_API_TOKEN" --include=*.js --include=*.yaml --include=*.json --include=*.md --include=*.example ERP-pharmacy-QUE e2e api vercel.json pharmasafe_kiosk ERP-project---pharma-vault/docs --exclude-dir=node_modules`
Expected: only `middleware/kioskToken.js` (the fallback) and `tests/integrationToken.test.js`.

Then run the full three-module test: double-click `e2e\run-e2e-quick.cmd` (or `e2e\run-e2e.cmd`).
Expected: `e2e\results\SUMMARY.txt` shows phase main exit 0; the kiosk still gets queue numbers.

- [ ] **Step 6: Commit** (QUE repo; ERP docs in the ERP repo; kiosk example in the kiosk repo)

```bash
git add .env.example .env.production.example compose.prod.yaml docs/DEPLOYMENT.md
git commit -m "docs: name the queue's INTEGRATION_API_TOKEN (inbound) and ERP_API_TOKEN (outbound)"
```
