# SDD ledger — plan: docs/superpowers/plans/2026-11-30-queue-integration-api-token.md
Spec: the user's one-line request (no spec file); rulings provisional.
Pre-flight: Task 2 consumes Task 1's names (INTEGRATION_API_TOKEN, KIOSK_API_TOKEN fallback) — consistent.
Ruling: no worktree, no commits — device mount blocks git lock-file deletion and the user has not asked to commit — cost: changes stay uncommitted in the working tree.
Task 1: Ruling: plan's 'node --test tests/' fails on Node 22 (directory import) — used 'node --test tests/*.test.js' — cost: none.
Task 1: Ruling: start-up check placed in startServer() (index.js), so a Vercel function that imports app without startServer skips it — the guard still refuses bad tokens at request time — cost: malformed token not caught at boot on Vercel.
Task 1: complete (no commit; tests: node --test tests/*.test.js with dotenv/pg stubbed → 20/21; db.test.js fails: 'pg' not installed locally, pre-existing, unrelated)
Task 2: Ruling: QUE docs/DEPLOYMENT.md is empty (0 bytes) — did not write a deployment doc from scratch; the two-token explanation lives in .env.example, .env.production.example, compose.prod.yaml and the ERP's INTEGRATIONS.md — cost: no QUE deployment page mentions it.
Task 2: Ruling: e2e three-module run not started (needs the user's PC; last run was stopped by the user) — cost: rename not proven end-to-end in Docker.
Task 2: Ruling: also changed e2e que-tests command to 'node --test tests/*.test.js' (Node 22+ rejects a directory) — cost: none.
Task 2: complete (no commit; tests: node --test tests/*.test.js → see task2-tests.log)
Final review: fresh reviewer (opus subagent, diff inline).
Final: fixed malformed token unchecked on Vercel — 'guard refuses a malformed token at request time too' RED→GREEN, suite 23/24 (db.test.js: pg not installed, pre-existing)
Final: fixed short legacy KIOSK_API_TOKEN stops boot — 'a short legacy KIOSK_API_TOKEN does not stop start-up' RED→GREEN, suite 23/24
Final: Ruling: compose env override (finding 4) — compose.prod.yaml has no env_file and is run with --env-file .env.production, so the interpolated value is the file's — cost if wrong: kiosk endpoints 503 under a differently-run compose.
Final: OPEN (user decision): shared variable name collides if ERP and queue share one Vercel project's env.
Final: minor (deferred): log when KIOSK_API_TOKEN is ignored because INTEGRATION_API_TOKEN is set.
Final: minor (deferred): cross-reference comment between the two token blocks in .env.production.example.
Final: Ruling (user decision): queue's own name QUEUE_INTEGRATION_API_TOKEN first, then INTEGRATION_API_TOKEN, then KIOSK_API_TOKEN; inbound secret equal to ERP_API_TOKEN refused (start-up throw, request 503) — tests 'QUEUE_INTEGRATION_API_TOKEN comes first…' and 'refuses an inbound secret equal to ERP_API_TOKEN' RED→GREEN, suite 25/26 — cost if wrong: a Vercel project with only INTEGRATION_API_TOKEN set makes the queue fall back to the ERP's value, which the equality check then refuses (503).
