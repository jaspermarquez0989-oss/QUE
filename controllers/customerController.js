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

const statusDetails = {
  WAITING: {
    label: "Waiting",
    message: "Your ticket is in line. Please wait for your number to be called.",
    color: "amber"
  },
  CALLED: {
    label: "Now called",
    message: "Your number has been called. Please proceed to the pharmacy counter.",
    color: "emerald"
  },
  SKIPPED: {
    label: "Skipped",
    message: "Your number was skipped. Please ask pharmacy staff for assistance.",
    color: "rose"
  },
  PROCESSING: {
    label: "In service",
    message: "The pharmacy team is assisting you.",
    color: "blue"
  },
  READY: {
    label: "Ready",
    message: "Your order is ready. Please follow the pharmacy team's instructions.",
    color: "emerald"
  },
  COMPLETED: {
    label: "Completed",
    message: "Your pharmacy visit is complete. Thank you.",
    color: "slate"
  },
  CANCELLED: {
    label: "Cancelled",
    message: "This ticket has been cancelled. Please contact pharmacy staff if you need help.",
    color: "slate"
  }
};

const getCustomerTicket = async (ticketNumber) => {
  if (!ticketNumber) return null;

  const ticket = await QueueEntry.findOne({
    where: { queueNumber: ticketNumber }
  });

  if (!ticket) return { notFound: true };

  return {
    ...ticket.get({ plain: true }),
    ...(statusDetails[ticket.status] || statusDetails.WAITING)
  };
};

export const customerPage = async (req, res) => {
  try {
    await ensureQueueTables();

    const queues = await QueueEntry.findAll({
      where: {
        createdAt: { [Op.gte]: startOfToday() },
        status: { [Op.in]: ["WAITING", "CALLED", "PROCESSING", "READY"] }
      },
      attributes: ["queueNumber", "status", "createdAt"],
      order: [
        ["isPriority", "DESC"],
        ["createdAt", "ASC"],
        ["id", "ASC"]
      ]
    });
    const ticketNumber = String(req.query.ticket || "").trim().toUpperCase();
    const ticket = /^[A-Z0-9-]{1,20}$/.test(ticketNumber)
      ? await getCustomerTicket(ticketNumber)
      : ticketNumber
        ? { notFound: true }
        : null;

    res.render("customer", {
      title: "Customer Queue",
      ticket,
      queueBoard: queues.map((queue) => ({
        queueNumber: queue.queueNumber,
        status: statusDetails[queue.status]?.label || queue.status
      })),
      waitingCount: queues.filter((queue) => queue.status === "WAITING").length,
      servingCount: queues.filter((queue) =>
        ["CALLED", "PROCESSING", "READY"].includes(queue.status)
      ).length
    });
  } catch (error) {
    console.error("Could not load the customer queue:", error);
    res.status(503).render("customer", {
      title: "Customer Queue",
      queueBoard: [],
      waitingCount: 0,
      servingCount: 0,
      loadError: "The queue is temporarily unavailable. Please try again or ask pharmacy staff for help."
    });
  }
};

export const createCustomerTicket = async (req, res) => {
  const customerName = String(req.body.customerName || "").trim();

  if (!customerName || customerName.length > 80) {
    req.flash("error_msg", "Enter your name using no more than 80 characters.");
    return res.redirect("/customer");
  }

  try {
    await ensureQueueTables();
    const ticketNumber = await sequelize.transaction(async (transaction) => {
      const ticket = await QueueEntry.create({
        queueNumber: null,
        customerName,
        isPriority: false,
        status: "WAITING"
      }, { transaction });

      const number = `P-${queueDateStamp()}-${String(ticket.id).padStart(3, "0")}`;
      await ticket.update({ queueNumber: number }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: ticket.id,
        fromStatus: null,
        toStatus: "WAITING"
      }, { transaction });

      return number;
    });

    return res.redirect(`/customer?ticket=${encodeURIComponent(ticketNumber)}`);
  } catch (error) {
    console.error("Could not create a customer queue ticket:", error);
    req.flash("error_msg", "Could not create your ticket. Please try again or ask pharmacy staff for help.");
    return res.redirect("/customer");
  }
};
