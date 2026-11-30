import { Op } from "sequelize";
import { syncKioskTickets } from "../services/kioskSync.js";
import { sequelize } from "../models/db.js";
import {
  Prescription,
  PrescriptionItem,
  QueueEntry,
  QueueStatusHistory
} from "../models/queueModel.js";
import {
  findErpMedicineMatch,
  findErpMedicineMatches,
  normalizeMedicineName
} from "../services/erpInventory.js";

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
    // close kiosk tickets whose order was paid or cancelled in the ERP before drawing the board
    await syncKioskTickets().catch((error) => console.error("Could not sync kiosk tickets with the ERP:", error));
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

    const prescriptionMedicineNames = queues.flatMap((entry) =>
      (entry.prescription?.items || []).map((item) => item.medicineName)
    );
    let erpMatches = new Map();
    let erpInventoryUnavailable = false;
    try {
      erpMatches = await findErpMedicineMatches(prescriptionMedicineNames);
    } catch (error) {
      erpInventoryUnavailable = true;
      console.error("Could not check staff prescriptions against ERP inventory:", error);
    }

    const plainQueues = queues.map((entry) => {
      const queue = entry.get({ plain: true });
      queue.canStart = queue.status === "CALLED";
      queue.canSkip = queue.status === "CALLED";
      queue.canRecall = queue.status === "SKIPPED";
      queue.canSetPriority = queue.status === "WAITING";
      const hasDispensedItems = queue.prescription?.items.some((item) => item.isDispensed);
      queue.canReady = queue.status === "PROCESSING" && (
        !queue.hasPrescription ||
        (
          queue.prescription?.status === "VERIFIED" &&
          queue.prescription.items.length > 0 &&
          queue.prescription.items.every((item) => item.isDispensed)
        )
      );
      queue.canComplete = queue.status === "READY";
      queue.canCancel = !["COMPLETED", "CANCELLED"].includes(queue.status) &&
        !hasDispensedItems;
      if (queue.prescription) {
        queue.prescription.isPending = queue.prescription.status === "PENDING";
        queue.prescription.items = queue.prescription.items.map((item) => {
          const matchedMedicine = erpMatches.get(normalizeMedicineName(item.medicineName));
          return {
            ...item,
            matchedMedicineName: matchedMedicine?.name,
            matchedToErp: Boolean(matchedMedicine),
            canDispense: queue.status === "PROCESSING" &&
              queue.prescription.status === "VERIFIED" &&
              !item.isDispensed &&
              Boolean(matchedMedicine)
          };
        });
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
      record.changedBy = record.changedBy || "Customer / system";
      return record;
    });

    res.render("home", {
      title: "Pharmacy Staff Dashboard",
      queues: plainQueues,
      history: plainHistory,
      erpInventoryUnavailable,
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
        order: [["isPriority", "DESC"], ["createdAt", "ASC"], ["id", "ASC"]],
        transaction,
        lock: transaction.LOCK.UPDATE
      });

      if (!queue) return null;

      await queue.update({ status: "CALLED" }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: queue.id,
        fromStatus: "WAITING",
        toStatus: "CALLED",
        changedBy: req.session.userName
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

export const dispensePrescriptionItem = async (req, res) => {
  const prescriptionId = Number(req.params.id);
  const itemId = Number(req.params.itemId);

  if (
    !Number.isSafeInteger(prescriptionId) || prescriptionId < 1 ||
    !Number.isSafeInteger(itemId) || itemId < 1
  ) {
    req.flash("error_msg", "Select a valid prescription item.");
    return res.redirect("/");
  }

  let itemReference;
  try {
    await sequelize.sync();
    itemReference = await PrescriptionItem.findOne({
      where: { id: itemId, prescriptionId },
      attributes: ["id", "medicineName"]
    });
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not load the prescription item.");
    return res.redirect("/");
  }
  if (!itemReference) {
    req.flash("error_msg", "Prescription item not found.");
    return res.redirect("/");
  }

  try {
    const medicine = await findErpMedicineMatch(itemReference.medicineName);
    if (!medicine) {
      req.flash("error_msg", "This medicine does not match ERP inventory.");
      return res.redirect("/");
    }
  } catch (error) {
    console.error("Could not verify the prescription item against ERP inventory:", error);
    req.flash(
      "error_msg",
      "ERP inventory is unavailable. The prescription item was not marked as prepared."
    );
    return res.redirect("/");
  }

  try {
    const result = await sequelize.transaction(async (transaction) => {
      const prescriptionReference = await Prescription.findByPk(prescriptionId, {
        attributes: ["id", "queueEntryId"],
        transaction
      });
      if (!prescriptionReference) return "prescription-missing";

      const queue = await QueueEntry.findByPk(prescriptionReference.queueEntryId, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!queue || queue.status !== "PROCESSING") return "not-processing";

      const prescription = await Prescription.findByPk(prescriptionId, {
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!prescription || prescription.queueEntryId !== queue.id) return "prescription-missing";
      if (prescription.status !== "VERIFIED") return "not-verified";

      const item = await PrescriptionItem.findOne({
        where: { id: itemId, prescriptionId },
        transaction,
        lock: transaction.LOCK.UPDATE
      });
      if (!item) return "item-missing";
      if (item.isDispensed) return "already-dispensed";

      await item.update({
        isDispensed: true,
        dispensedAt: new Date(),
        dispensedBy: req.session.userName
      }, { transaction });
      return "dispensed";
    });

    const messages = {
      "prescription-missing": ["error_msg", "Prescription not found."],
      "not-verified": ["error_msg", "Verify the original prescription before dispensing."],
      "item-missing": ["error_msg", "Prescription item not found."],
      "already-dispensed": ["error_msg", "This prescription item has already been dispensed."],
      "not-processing": ["error_msg", "The queue ticket must be in service before dispensing."],
      dispensed: ["success_msg", "Prescription item marked as prepared."]
    };
    const [type, message] = messages[result];
    req.flash(type, message);
  } catch (error) {
    reportDatabaseError(error);
    req.flash("error_msg", "Could not dispense the prescription item.");
  }

  res.redirect("/");
};

const queueTransitions = {
  skip: { from: "CALLED", to: "SKIPPED" },
  recall: { from: "SKIPPED", to: "CALLED" },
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
  const isPriorityAction = req.params.action === "priority";
  const id = Number(req.params.id);
  if ((!transition && !isPriorityAction) || !Number.isSafeInteger(id) || id < 1) {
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
      if (isPriorityAction) {
        if (queue.status !== "WAITING") return "invalid";
        const isPriority = !queue.isPriority;
        await queue.update({ isPriority }, { transaction });
        await QueueStatusHistory.create({
          queueEntryId: queue.id,
          fromStatus: "WAITING",
          toStatus: "WAITING",
          changedBy: req.session.userName,
          remarks: isPriority ? "Marked priority" : "Priority removed"
        }, { transaction });
        return isPriority ? "priority-added" : "priority-removed";
      }

      const allowedStatuses = Array.isArray(transition.from)
        ? transition.from
        : [transition.from];
      if (!allowedStatuses.includes(queue.status)) return "invalid";
      if (transition.to === "CANCELLED" && queue.hasPrescription) {
        const prescription = await Prescription.findOne({
          where: { queueEntryId: queue.id },
          attributes: ["id"],
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (prescription) {
          const items = await PrescriptionItem.findAll({
            where: { prescriptionId: prescription.id },
            attributes: ["isDispensed"],
            transaction,
            lock: transaction.LOCK.UPDATE
          });
          if (items.some((item) => item.isDispensed)) return "already-dispensed";
        }
      }
      if (transition.to === "READY" && queue.hasPrescription) {
        const prescription = await Prescription.findOne({
          where: { queueEntryId: queue.id },
          attributes: ["id", "status"],
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (!prescription) return "prescription-missing";
        const items = await PrescriptionItem.findAll({
          where: { prescriptionId: prescription.id },
          attributes: ["isDispensed"],
          transaction,
          lock: transaction.LOCK.UPDATE
        });
        if (
          prescription.status !== "VERIFIED" ||
          items.length === 0 ||
          items.some((item) => !item.isDispensed)
        ) {
          return "prescription-incomplete";
        }
      }

      const fromStatus = queue.status;
      await queue.update({ status: transition.to }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: queue.id,
        fromStatus,
        toStatus: transition.to,
        changedBy: req.session.userName
      }, { transaction });
      return "updated";
    });

    if (result === "missing") {
      req.flash("error_msg", "That queue ticket could not be found.");
    } else if (result === "invalid") {
      req.flash("error_msg", "That action is not available for the ticket’s current status.");
    } else if (result === "prescription-missing") {
      req.flash("error_msg", "This customer declared a prescription. Ask them to provide it before marking the ticket ready.");
    } else if (result === "prescription-incomplete") {
      req.flash("error_msg", "Verify the prescription and mark every item prepared before marking the ticket ready.");
    } else if (result === "already-dispensed") {
      req.flash("error_msg", "A prescription item has already been prepared. Ask a pharmacist for help before cancelling this ticket.");
    } else if (result === "priority-added") {
      req.flash("success_msg", "Ticket marked as priority.");
    } else if (result === "priority-removed") {
      req.flash("success_msg", "Priority removed from ticket.");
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

      await prescription.update({
        status: nextStatus,
        reviewedBy: req.session.userName,
        reviewedAt: new Date()
      }, { transaction });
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
