// Run with: node --test tests/   (no database or ERP: model calls and fetch are stubbed)
import assert from "node:assert/strict";
import test from "node:test";
import { sequelize } from "../models/db.js";
import { QueueEntry, QueueStatusHistory } from "../models/queueModel.js";
import { cancelKioskTicket } from "../controllers/kioskController.js";
import { erpKioskOrderStatus, syncKioskTickets } from "../services/kioskSync.js";

const response = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

// an in-memory ticket table behind the model calls that closeTicket makes
const stubTickets = (t, rows) => {
  const history = [];
  t.mock.method(sequelize, "transaction", async (work) => work({ LOCK: { UPDATE: "UPDATE" } }));
  t.mock.method(QueueEntry, "findByPk", async (id) => {
    const row = rows.find((r) => r.id === id);
    return row && { ...row, update: async (changes) => Object.assign(row, changes) };
  });
  t.mock.method(QueueStatusHistory, "create", async (values) => history.push(values));
  return history;
};

const erpAnswering = (statuses) => async (url) => {
  const reference = decodeURIComponent(new URL(url).pathname.split("/").pop());
  const status = statuses[reference];
  return status
    ? { ok: true, status: 200, json: async () => ({ data: { reference, status } }) }
    : { ok: false, status: 404, json: async () => ({}) };
};

test.beforeEach(() => {
  process.env.ERP_API_BASE_URL = "http://erp.test";
  process.env.ERP_API_TOKEN = "erp-token";
});

test("reads the kiosk order status from the ERP with the ERP token", async () => {
  let seen;
  const status = await erpKioskOrderStatus("ORD-1", async (url, init) => {
    seen = { url: new URL(url), init };
    return { ok: true, status: 200, json: async () => ({ data: { status: "COMPLETED" } }) };
  });
  assert.equal(status, "COMPLETED");
  assert.equal(seen.url.pathname, "/api/v1/integrations/kiosk-orders/ORD-1");
  assert.equal(seen.init.headers.Authorization, "Bearer erp-token");
  assert.equal(await erpKioskOrderStatus("ORD-1", async () => { throw new Error("down"); }), null);
});

test("sync completes paid tickets, cancels cancelled ones, leaves pending and unknown alone", async (t) => {
  const rows = [
    { id: 1, kioskOrderReference: "PAID", status: "PROCESSING" },
    { id: 2, kioskOrderReference: "GONE", status: "WAITING" },
    { id: 3, kioskOrderReference: "OPEN", status: "WAITING" },
    { id: 4, kioskOrderReference: "UNKNOWN", status: "CALLED" }
  ];
  t.mock.method(QueueEntry, "findAll", async () => rows.map((r) => ({ ...r })));
  const history = stubTickets(t, rows);
  const changed = await syncKioskTickets({
    fetchImpl: erpAnswering({ PAID: "COMPLETED", GONE: "CANCELLED", OPEN: "PENDING" })
  });
  assert.equal(changed, 2);
  assert.deepEqual(rows.map((r) => r.status), ["COMPLETED", "CANCELLED", "WAITING", "CALLED"]);
  assert.deepEqual(history.map((h) => [h.fromStatus, h.toStatus, h.changedBy]), [
    ["PROCESSING", "COMPLETED", "erp"], ["WAITING", "CANCELLED", "erp"]
  ]);
});

test("sync does nothing without an ERP address", async (t) => {
  process.env.ERP_API_BASE_URL = "";
  t.mock.method(QueueEntry, "findAll", async () => assert.fail("must not query"));
  assert.equal(await syncKioskTickets(), 0);
});

test("a ticket a staff member closed meanwhile is not reopened or changed", async (t) => {
  const rows = [{ id: 1, kioskOrderReference: "PAID", status: "PROCESSING" }];
  t.mock.method(QueueEntry, "findAll", async () => rows.map((r) => ({ ...r })));
  rows[0].status = "COMPLETED"; // closed by staff after the list was read
  const history = stubTickets(t, rows);
  assert.equal(await syncKioskTickets({ fetchImpl: erpAnswering({ PAID: "CANCELLED" }) }), 0);
  assert.equal(rows[0].status, "COMPLETED");
  assert.equal(history.length, 0);
});

test("cancel endpoint: open ticket -> CANCELLED, unknown 404, bad reference 422", async (t) => {
  const rows = [{ id: 7, queueNumber: "P-1-007", kioskOrderReference: "ORD-9", status: "WAITING" }];
  t.mock.method(QueueEntry, "findOne", async ({ where }) => {
    const row = rows.find((r) => r.kioskOrderReference === where.kioskOrderReference);
    return row && { ...row, reload: async function () { Object.assign(this, row); } };
  });
  stubTickets(t, rows);

  let res = response();
  await cancelKioskTicket({ params: { reference: "ORD-9" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "CANCELLED");

  res = response();
  await cancelKioskTicket({ params: { reference: "NOPE" } }, res);
  assert.equal(res.statusCode, 404);

  res = response();
  await cancelKioskTicket({ params: { reference: "bad ref" } }, res);
  assert.equal(res.statusCode, 422);
});
