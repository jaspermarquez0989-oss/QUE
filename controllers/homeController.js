import { Op } from "sequelize";
import { sequelize } from "../models/db.js";
import { QueueEntry, QueueStatusHistory } from "../models/queueModel.js";

let queueTablesReady;

const ensureQueueTables = () => {
  if (!queueTablesReady) {
    queueTablesReady = sequelize.sync().catch((error) => {
      queueTablesReady = undefined;
      throw error;
    });
  }
  return queueTablesReady;
};

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

const queueDateStamp = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
};

const reportDatabaseError = (error) => {
  console.error("Pharmacy queue database operation failed:", error);
};

export const homePage = async (req, res) => {
  try {
    await ensureQueueTables();

    const today = startOfToday();
    const queues = await QueueEntry.findAll({
      where: { createdAt: { [Op.gte]: today } },
      order: [["createdAt", "DESC"]]
    });
    const history = await QueueStatusHistory.findAll({
      where: { createdAt: { [Op.gte]: today } },
      include: [{
        model: QueueEntry,
        as: "queue",
        attributes: ["queueNumber", "customerName"]
      }],
      order: [["createdAt", "DESC"]],
      limit: 20
    });
    const stats = {
      waiting: queues.filter((queue) => queue.status === "WAITING").length,
      serving: queues.filter((queue) =>
        ["CALLED", "PROCESSING", "READY"].includes(queue.status)
      ).length,
      completed: queues.filter((queue) => queue.status === "COMPLETED").length
    };

    res.render("home", {
      title: "Pharmacy Queue",
      queues: queues.map((queue) => {
        const row = queue.get({ plain: true });
        row.canSkip = row.status === "CALLED";
        row.canRecall = row.status === "SKIPPED";
        row.canStart = row.status === "CALLED";
        row.canReady = row.status === "PROCESSING";
        row.canComplete = row.status === "READY";
        row.canCancel = !["COMPLETED", "CANCELLED"].includes(row.status);
        return row;
      }),
      history: history.map((entry) => {
        const row = entry.get({ plain: true });
        row.timeLabel = new Date(row.createdAt).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit"
        });
        return row;
      }),
      stats
    });
  } catch (error) {
    reportDatabaseError(error);
    res.status(503).render("home", {
      title: "Pharmacy Queue",
      queues: [],
      history: [],
      stats: { waiting: 0, serving: 0, completed: 0 },
      loadError: "The queue database is unavailable. Check the MySQL connection and reload."
    });
  }
};

export const createQueue = async (req, res) => {
  const customerName = String(req.body.customerName || "").trim();

  if (!customerName || customerName.length > 80) {
    req.flash("error_msg", "Enter a customer name no longer than 80 characters.");
    return res.redirect("/");
  }

  try {
    await ensureQueueTables();
    await sequelize.transaction(async (transaction) => {
      const queue = await QueueEntry.create({
        queueNumber: null,
        customerName,
        isPriority: req.body.isPriority === "on",
        status: "WAITING"
      }, { transaction });

      await queue.update({
        queueNumber: `P-${queueDateStamp()}-${String(queue.id).padStart(3, "0")}`
      }, { transaction });

      await QueueStatusHistory.create({
        queueEntryId: queue.id,
        fromStatus: null,
        toStatus: "WAITING"
      }, { transaction });

      req.flash("success_msg", `Queue ticket ${queue.queueNumber} was created.`);
    });
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not create the queue ticket. Check the database and try again.");
  }

  res.redirect("/");
};

export const callNext = async (req, res) => {
  try {
    await ensureQueueTables();
    const calledNumber = await sequelize.transaction(async (transaction) => {
      const queue = await QueueEntry.findOne({
        where: { status: "WAITING" },
        order: [
          ["isPriority", "DESC"],
          ["createdAt", "ASC"],
          ["id", "ASC"]
        ],
        transaction,
        lock: transaction.LOCK.UPDATE
      });

      if (!queue) return null;

      await queue.update({ status: "CALLED" }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: queue.id,
        fromStatus: "WAITING",
        toStatus: "CALLED"
      }, { transaction });

      return queue.queueNumber;
    });

    if (calledNumber) {
      req.flash("success_msg", `Now calling ${calledNumber}.`);
    } else {
      req.flash("error_msg", "There are no waiting customers to call.");
    }
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not call the next customer. Check the database and try again.");
  }

  res.redirect("/");
};

const transitions = {
  skip: { from: ["CALLED"], to: "SKIPPED" },
  recall: { from: ["SKIPPED"], to: "CALLED" },
  start: { from: ["CALLED"], to: "PROCESSING" },
  ready: { from: ["PROCESSING"], to: "READY" },
  complete: { from: ["READY"], to: "COMPLETED" },
  cancel: {
    from: ["WAITING", "CALLED", "SKIPPED", "PROCESSING", "READY"],
    to: "CANCELLED"
  }
};

export const queueAction = async (req, res) => {
  const transition = transitions[req.params.action];
  const id = Number(req.params.id);

  if (!transition || !Number.isSafeInteger(id) || id < 1) {
    req.flash("error_msg", "That queue action is not valid.");
    return res.redirect("/");
  }

  try {
    await ensureQueueTables();
    const result = await sequelize.transaction(async (transaction) => {
      const queue = await QueueEntry.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });

      if (!queue) return "missing";
      if (!transition.from.includes(queue.status)) return "invalid-status";

      const fromStatus = queue.status;
      await queue.update({ status: transition.to }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: queue.id,
        fromStatus,
        toStatus: transition.to
      }, { transaction });

      return "updated";
    });

    if (result === "missing") {
      req.flash("error_msg", "That queue ticket could not be found.");
    } else if (result === "invalid-status") {
      req.flash("error_msg", "That action is not available for the ticket's current status.");
    } else {
      req.flash("success_msg", `Queue ticket updated to ${transition.to}.`);
    }
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not update the queue ticket. Check the database and try again.");
  }

  res.redirect("/");
};
