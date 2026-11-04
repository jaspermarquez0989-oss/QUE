import { Op } from "sequelize";
import { sequelize } from "../models/db.js";
import {
  Prescription,
  PrescriptionItem,
  QueueEntry,
  QueueStatusHistory
} from "../models/queueModel.js";

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

const reportDatabaseError = (error) => {
  console.error("Staff queue operation failed:", error);
};

export const homePage = async (req, res) => {
  try {
    await sequelize.sync();
    const [queues, history] = await Promise.all([
      QueueEntry.findAll({
        where: { createdAt: { [Op.gte]: startOfToday() } },
        include: [{
          model: Prescription,
          as: "prescription",
          required: false,
          include: [{
            model: PrescriptionItem,
            as: "items",
            required: false
          }]
        }],
        order: [["createdAt", "ASC"]]
      }),
      QueueStatusHistory.findAll({
        where: { createdAt: { [Op.gte]: startOfToday() } },
        include: [{
          model: QueueEntry,
          as: "queue",
          attributes: ["queueNumber", "customerName"]
        }],
        order: [["createdAt", "DESC"], ["id", "DESC"]],
        limit: 30
      })
    ]);

    const plainQueues = queues.map((entry) => {
      const queue = entry.get({ plain: true });
      queue.canStart = queue.status === "CALLED";
      queue.canReady = queue.status === "PROCESSING";
      queue.canComplete = queue.status === "READY";
      queue.canCancel = !["COMPLETED", "CANCELLED"].includes(queue.status);
      if (queue.prescription) {
        queue.prescription.isPending = queue.prescription.status === "PENDING";
      }
      queue.prescriptionDateLabel = queue.prescription
        ? new Date(`${queue.prescription.prescriptionDate}T00:00:00`).toLocaleDateString()
        : null;
      return queue;
    });
    const plainHistory = history.map((entry) => {
      const record = entry.get({ plain: true });
      record.timeLabel = new Date(record.createdAt).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit"
      });
      return record;
    });

    res.render("home", {
      title: "Pharmacy Staff Dashboard",
      queues: plainQueues,
      history: plainHistory,
      stats: {
        waiting: plainQueues.filter((queue) => queue.status === "WAITING").length,
        serving: plainQueues.filter((queue) =>
          ["CALLED", "PROCESSING", "READY"].includes(queue.status)
        ).length,
        completed: plainQueues.filter((queue) => queue.status === "COMPLETED").length,
        prescriptions: plainQueues.filter((queue) =>
          queue.prescription?.status === "PENDING"
        ).length
      },
      staffName: req.session.userName
    });
  } catch (error) {
    reportDatabaseError(error);
    res.status(503).render("home", {
      title: "Pharmacy Staff Dashboard",
      queues: [],
      history: [],
      stats: { waiting: 0, serving: 0, completed: 0, prescriptions: 0 },
      staffName: req.session.userName,
      loadError: "The queue database is unavailable. Check the connection and reload."
    });
  }
};

export const callNext = async (req, res) => {
  try {
    await sequelize.sync();
    const queueNumber = await sequelize.transaction(async (transaction) => {
      const queue = await QueueEntry.findOne({
        where: { status: "WAITING" },
        order: [["createdAt", "ASC"], ["id", "ASC"]],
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

    req.flash(
      queueNumber ? "success_msg" : "error_msg",
      queueNumber ? `Now calling ${queueNumber}.` : "There are no waiting customers to call."
    );
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not call the next customer.");
  }

  res.redirect("/");
};

const queueTransitions = {
  start: { from: "CALLED", to: "PROCESSING" },
  ready: { from: "PROCESSING", to: "READY" },
  complete: { from: "READY", to: "COMPLETED" },
  cancel: {
    from: ["WAITING", "CALLED", "PROCESSING", "READY"],
    to: "CANCELLED"
  }
};

export const queueAction = async (req, res) => {
  const transition = queueTransitions[req.params.action];
  const id = Number(req.params.id);
  if (!transition || !Number.isSafeInteger(id) || id < 1) {
    req.flash("error_msg", "That queue action is not valid.");
    return res.redirect("/");
  }

  try {
    await sequelize.sync();
    const result = await sequelize.transaction(async (transaction) => {
      const queue = await QueueEntry.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!queue) return "missing";
      const allowedStatuses = Array.isArray(transition.from)
        ? transition.from
        : [transition.from];
      if (!allowedStatuses.includes(queue.status)) return "invalid";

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
    } else if (result === "invalid") {
      req.flash("error_msg", "That action is not available for the ticket’s current status.");
    } else {
      req.flash("success_msg", `Ticket updated to ${transition.to}.`);
    }
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not update the queue ticket.");
  }

  res.redirect("/");
};

export const prescriptionAction = async (req, res) => {
  const nextStatus = {
    verify: "VERIFIED",
    reject: "REJECTED"
  }[req.params.action];
  const id = Number(req.params.id);

  if (!nextStatus || !Number.isSafeInteger(id) || id < 1) {
    req.flash("error_msg", "That prescription action is not valid.");
    return res.redirect("/");
  }

  try {
    await sequelize.sync();
    const result = await sequelize.transaction(async (transaction) => {
      const prescription = await Prescription.findByPk(id, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!prescription) return "missing";
      if (prescription.status !== "PENDING") return "already-reviewed";

      await prescription.update({ status: nextStatus }, { transaction });
      return "updated";
    });

    if (result === "missing") {
      req.flash("error_msg", "That prescription could not be found.");
    } else if (result === "already-reviewed") {
      req.flash("error_msg", "That prescription has already been reviewed.");
    } else {
      req.flash("success_msg", `Prescription marked ${nextStatus.toLowerCase()}.`);
    }
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not update the prescription status.");
  }

  res.redirect("/");
};
