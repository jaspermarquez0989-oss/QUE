// Run with: node --test tests/   (no database: model calls are stubbed)
import assert from "node:assert/strict";
import test from "node:test";
import { sequelize } from "../models/db.js";
import { QueueEntry, QueueStatusHistory } from "../models/queueModel.js";
import { createKioskTicket } from "../controllers/kioskController.js";
import { requireKioskToken } from "../middleware/kioskToken.js";

const response = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};
const request = (headers = {}, body = {}) => ({
  body,
  get: (name) => headers[name.toLowerCase()]
});

test("the token guard is off without INTEGRATION_API_TOKEN and refuses a wrong token", () => {
  delete process.env.KIOSK_API_TOKEN;
  delete process.env.INTEGRATION_API_TOKEN;
  let res = response();
  requireKioskToken(request({ authorization: "Bearer x" }), res, () => assert.fail("must not pass"));
  assert.equal(res.statusCode, 503);

  process.env.INTEGRATION_API_TOKEN = "k".repeat(40);
  res = response();
  requireKioskToken(request({ authorization: "Bearer nope" }), res, () => assert.fail("must not pass"));
  assert.equal(res.statusCode, 401);

  let passed = 0;
  requireKioskToken(request({ authorization: `Bearer ${"k".repeat(40)}` }), response(), () => { passed += 1; });
  requireKioskToken(request({ "x-api-key": "k".repeat(40) }), response(), () => { passed += 1; });
  assert.equal(passed, 2);
});

test("a bad reference is a 422", async () => {
  const res = response();
  await createKioskTicket(request({}, { reference: "has spaces!" }), res);
  assert.equal(res.statusCode, 422);
});

test("a retry gets the same ticket back", async (t) => {
  t.mock.method(QueueEntry, "findOne", async () => ({ queueNumber: "P-1-007", status: "WAITING", kioskOrderReference: "ORD-1" }));
  const res = response();
  await createKioskTicket(request({}, { reference: "ORD-1" }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queueNumber, "P-1-007");
});

test("a new order gets a WAITING ticket numbered like the counter's", async (t) => {
  t.mock.method(QueueEntry, "findOne", async () => null);
  const created = [];
  t.mock.method(sequelize, "transaction", async (work) => work({}));
  t.mock.method(QueueEntry, "create", async (values) => {
    const entry = { id: 12, ...values, update: async (changes) => Object.assign(entry, changes) };
    created.push(entry);
    return entry;
  });
  const history = [];
  t.mock.method(QueueStatusHistory, "create", async (values) => history.push(values));

  const res = response();
  await createKioskTicket(request({}, { reference: "ORD-2", customerName: "Ana" }), res);
  assert.equal(res.statusCode, 201);
  assert.match(res.body.queueNumber, /^P-\d{8}-012$/);
  assert.equal(created[0].kioskOrderReference, "ORD-2");
  assert.equal(created[0].customerName, "Ana");
  assert.equal(history[0].changedBy, "kiosk");
});
