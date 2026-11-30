// Keeps kiosk tickets in step with their kiosk orders in the ERP: when the cashier completes the sale
// the ticket is COMPLETED, and when the ERP cancels the order (cancelled at the till, or expired) the
// ticket is CANCELLED. It reads the ERP's status endpoint with the same token as the medicine check,
// and runs before the staff screen is drawn. Best effort: an ERP that does not answer changes nothing.
import { Op } from "sequelize";
import { sequelize } from "../models/db.js";
import { QueueEntry, QueueStatusHistory } from "../models/queueModel.js";

const OPEN_STATUSES = ["WAITING", "CALLED", "SKIPPED", "PROCESSING", "READY"];
const ERP_TO_TICKET = { COMPLETED: "COMPLETED", CANCELLED: "CANCELLED" };
const MAX_TICKETS = 50;

const erpConfig = () => {
  const baseText = String(process.env.ERP_API_BASE_URL || "").trim();
  if (!baseText) return null;
  let baseUrl;
  try {
    baseUrl = new URL(baseText);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) return null;
  const token = String(process.env.ERP_API_TOKEN || "");
  const header = String(process.env.ERP_API_TOKEN_HEADER || "Authorization").trim();
  const prefix = process.env.ERP_API_TOKEN_PREFIX === undefined ? "Bearer " : String(process.env.ERP_API_TOKEN_PREFIX);
  if (token && (!/^[A-Za-z0-9-]+$/.test(header) || /[\r\n]/.test(prefix))) return null;
  const timeoutMs = Number(process.env.ERP_API_TIMEOUT_MS || 5000);
  return {
    baseUrl,
    headers: { Accept: "application/json", ...(token ? { [header]: `${prefix}${token}` } : {}) },
    timeoutMs: Number.isInteger(timeoutMs) && timeoutMs >= 250 && timeoutMs <= 30000 ? timeoutMs : 5000
  };
};

/** The ERP's status of one kiosk order ("PENDING", "COMPLETED", "CANCELLED"), or null if unknown. */
export async function erpKioskOrderStatus(reference, fetchImpl = fetch) {
  const config = erpConfig();
  if (!config) return null;
  try {
    const url = new URL(`/api/v1/integrations/kiosk-orders/${encodeURIComponent(reference)}`, config.baseUrl);
    const response = await fetchImpl(url, { headers: config.headers, signal: AbortSignal.timeout(config.timeoutMs) });
    if (!response.ok) return null;
    const body = await response.json().catch(() => null);
    return typeof body?.data?.status === "string" ? body.data.status : null;
  } catch {
    return null;
  }
}

/**
 * Moves an open ticket to `toStatus` with a history row. Locks the ticket, so a staff action at the
 * same moment is not overwritten; returns false when the ticket was no longer open.
 */
export async function closeTicket(ticketId, toStatus, { changedBy, remarks }) {
  return sequelize.transaction(async (transaction) => {
    const ticket = await QueueEntry.findByPk(ticketId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!ticket || !OPEN_STATUSES.includes(ticket.status)) return false;
    const fromStatus = ticket.status;
    await ticket.update({ status: toStatus }, { transaction });
    await QueueStatusHistory.create({ queueEntryId: ticket.id, fromStatus, toStatus, changedBy, remarks }, { transaction });
    return true;
  });
}

/** Closes open kiosk tickets whose ERP order is completed or cancelled. Returns how many changed. */
export async function syncKioskTickets({ fetchImpl = fetch, budgetMs = 3000 } = {}) {
  if (!erpConfig()) return 0;
  const tickets = await QueueEntry.findAll({
    where: { kioskOrderReference: { [Op.ne]: null }, status: { [Op.in]: OPEN_STATUSES } },
    attributes: ["id", "kioskOrderReference"],
    order: [["createdAt", "ASC"]],
    limit: MAX_TICKETS
  });
  if (tickets.length === 0) return 0;

  const work = Promise.all(tickets.map(async (ticket) => {
    const erpStatus = await erpKioskOrderStatus(ticket.kioskOrderReference, fetchImpl);
    const toStatus = ERP_TO_TICKET[erpStatus];
    if (!toStatus) return false;
    return closeTicket(ticket.id, toStatus, {
      changedBy: "erp",
      remarks: `Kiosk order ${ticket.kioskOrderReference} ${erpStatus.toLowerCase()} in the ERP`
    });
  }));
  // the staff screen never waits long for a slow ERP
  const changed = await Promise.race([work, new Promise((resolve) => setTimeout(() => resolve(null), budgetMs))]);
  return Array.isArray(changed) ? changed.filter(Boolean).length : 0;
}
