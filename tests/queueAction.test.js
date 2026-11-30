import assert from "node:assert/strict";
import test from "node:test";
import { queueAction } from "../controllers/homeController.js";
import { sequelize } from "../models/db.js";
import {
  Prescription,
  PrescriptionItem,
  QueueEntry,
  QueueStatusHistory
} from "../models/queueModel.js";

const setupQueueAction = (t, { action, status, itemStates }) => {
  const transaction = { LOCK: { UPDATE: "UPDATE" } };
  const queue = {
    id: 1,
    status,
    hasPrescription: true,
    update: async function (changes) {
      Object.assign(this, changes);
    }
  };
  const prescription = { id: 2, status: "VERIFIED" };
  const history = [];
  const prescriptionQueries = [];
  const itemQueries = [];

  t.mock.method(sequelize, "sync", async () => {});
  t.mock.method(sequelize, "transaction", async (work) => work(transaction));
  t.mock.method(QueueEntry, "findByPk", async () => queue);
  t.mock.method(Prescription, "findOne", async (options) => {
    prescriptionQueries.push(options);
    return prescription;
  });
  t.mock.method(PrescriptionItem, "findAll", async (options) => {
    itemQueries.push(options);
    return itemStates.map((isDispensed) => ({ isDispensed }));
  });
  t.mock.method(QueueStatusHistory, "create", async (values) => {
    history.push(values);
  });

  const flashes = [];
  const req = {
    params: { id: "1", action },
    session: { userName: "Pharmacy Staff" },
    flash: (...args) => flashes.push(args)
  };
  const res = {
    redirect: (location) => {
      res.location = location;
    }
  };

  return {
    req,
    res,
    queue,
    history,
    flashes,
    prescriptionQueries,
    itemQueries,
    transaction
  };
};

test("marks a prescription ticket ready using separate row-lock queries", async (t) => {
  const context = setupQueueAction(t, {
    action: "ready",
    status: "PROCESSING",
    itemStates: [true]
  });

  await queueAction(context.req, context.res);

  assert.equal(context.queue.status, "READY");
  assert.deepEqual(context.flashes, [["success_msg", "Ticket updated to READY."]]);
  assert.equal(context.history.length, 1);
  assert.equal(context.prescriptionQueries.length, 1);
  assert.equal("include" in context.prescriptionQueries[0], false);
  assert.equal(context.prescriptionQueries[0].lock, context.transaction.LOCK.UPDATE);
  assert.equal(context.itemQueries.length, 1);
  assert.equal("include" in context.itemQueries[0], false);
  assert.equal(context.itemQueries[0].lock, context.transaction.LOCK.UPDATE);
});

test("prevents cancelling a ticket when a prescription item is prepared", async (t) => {
  const context = setupQueueAction(t, {
    action: "cancel",
    status: "PROCESSING",
    itemStates: [true]
  });

  await queueAction(context.req, context.res);

  assert.equal(context.queue.status, "PROCESSING");
  assert.deepEqual(context.flashes, [[
    "error_msg",
    "A prescription item has already been prepared. Ask a pharmacist for help before cancelling this ticket."
  ]]);
  assert.equal(context.history.length, 0);
  assert.equal("include" in context.prescriptionQueries[0], false);
  assert.equal("include" in context.itemQueries[0], false);
});
