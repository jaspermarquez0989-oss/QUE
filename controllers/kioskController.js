import { sequelize } from "../models/db.js";
import { QueueEntry, QueueStatusHistory } from "../models/queueModel.js";
import { closeTicket } from "../services/kioskSync.js";

const queueDateStamp = () => {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
};

const ticketJson = (entry) => ({
  queueNumber: entry.queueNumber,
  status: entry.status,
  kioskOrderReference: entry.kioskOrderReference
});

// POST /api/v1/kiosk-tickets  { reference, customerName? }
//   -> 201 { queueNumber, status, kioskOrderReference }   (200 with the same ticket on a retry)
export const createKioskTicket = async (req, res) => {
  const reference = String(req.body?.reference || "").trim();
  const customerName = String(req.body?.customerName || "").trim() || "Kiosk customer";

  if (!/^[A-Za-z0-9_-]{1,64}$/.test(reference)) {
    return res.status(422).json({ error: "reference must be 1 to 64 letters, digits, - or _." });
  }
  if (customerName.length > 80) {
    return res.status(422).json({ error: "customerName must be 80 characters or fewer." });
  }

  try {
    const known = await QueueEntry.findOne({ where: { kioskOrderReference: reference } });
    if (known) return res.status(200).json(ticketJson(known));

    const ticket = await sequelize.transaction(async (transaction) => {
      const entry = await QueueEntry.create({
        queueNumber: null,
        customerName,
        customerId: null,
        hasPrescription: false,
        kioskOrderReference: reference,
        status: "WAITING"
      }, { transaction });
      const number = `P-${queueDateStamp()}-${String(entry.id).padStart(3, "0")}`;
      await entry.update({ queueNumber: number }, { transaction });
      await QueueStatusHistory.create({
        queueEntryId: entry.id,
        fromStatus: null,
        toStatus: "WAITING",
        changedBy: "kiosk",
        remarks: `Kiosk order ${reference}`
      }, { transaction });
      return entry;
    });
    return res.status(201).json(ticketJson(ticket));
  } catch (error) {
    // two retries racing: the unique reference let only one in, so answer with that one
    if (error?.name === "SequelizeUniqueConstraintError") {
      const stored = await QueueEntry.findOne({ where: { kioskOrderReference: reference } });
      if (stored) return res.status(200).json(ticketJson(stored));
    }
    console.error("Could not create a kiosk queue ticket:", error);
    return res.status(503).json({ error: "Could not create a queue ticket." });
  }
};

// POST /api/v1/kiosk-tickets/:reference/cancel   (the pharmacist rejected the kiosk order)
//   -> 200 { queueNumber, status, kioskOrderReference }; a ticket already closed is left as it is
export const cancelKioskTicket = async (req, res) => {
  const reference = String(req.params.reference || "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(reference)) {
    return res.status(422).json({ error: "reference must be 1 to 64 letters, digits, - or _." });
  }
  try {
    const ticket = await QueueEntry.findOne({ where: { kioskOrderReference: reference } });
    if (!ticket) return res.status(404).json({ error: "No ticket for that kiosk order." });
    await closeTicket(ticket.id, "CANCELLED", { changedBy: "kiosk", remarks: `Kiosk order ${reference} rejected` });
    await ticket.reload();
    return res.status(200).json(ticketJson(ticket));
  } catch (error) {
    console.error("Could not cancel a kiosk queue ticket:", error);
    return res.status(503).json({ error: "Could not cancel the queue ticket." });
  }
};
