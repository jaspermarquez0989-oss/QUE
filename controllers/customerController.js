import { Op } from "sequelize";
import { sequelize } from "../models/db.js";
import {
  Customer,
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

const queueDateStamp = () => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
};

const normalizeList = (value) => {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map((item) =>
    String(item || "").trim()
  );
};

const parsePrescription = (body) => {
  const doctorName = String(body.doctorName || "").trim();
  const diagnosis = String(body.diagnosis || "").trim();
  const prescriptionDate = String(body.prescriptionDate || "").trim();
  const medicineNames = normalizeList(body.medicineName);
  const dosages = normalizeList(body.dosage);
  const quantities = normalizeList(body.quantity);
  const instructions = normalizeList(body.instructions);

  if (!doctorName || doctorName.length > 120) {
    return { error: "Enter the prescriber’s name (up to 120 characters)." };
  }
  if (diagnosis.length > 500) {
    return { error: "The diagnosis must be 500 characters or fewer." };
  }

  const [, yearText, monthText, dayText] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(
    prescriptionDate
  ) || [];
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== prescriptionDate ||
    prescriptionDate > today
  ) {
    return { error: "Enter a valid prescription date that is not in the future." };
  }

  const itemCount = Math.max(
    medicineNames.length,
    dosages.length,
    quantities.length,
    instructions.length
  );
  if (itemCount < 1 || itemCount > 20) {
    return { error: "Add between 1 and 20 prescription items." };
  }

  const items = [];
  for (let index = 0; index < itemCount; index += 1) {
    const medicineName = medicineNames[index] || "";
    const dosage = dosages[index] || "";
    const quantityText = quantities[index] || "";
    const quantity = Number(quantityText);
    const itemInstructions = instructions[index] || "";

    if (!medicineName || medicineName.length > 120) {
      return { error: `Enter a medicine name (up to 120 characters) for item ${index + 1}.` };
    }
    if (!dosage || dosage.length > 100) {
      return { error: `Enter a dosage (up to 100 characters) for item ${index + 1}.` };
    }
    if (!/^\d+$/.test(quantityText) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
      return { error: `Enter a quantity from 1 to 10,000 for item ${index + 1}.` };
    }
    if (itemInstructions.length > 300) {
      return { error: `Instructions must be 300 characters or fewer for item ${index + 1}.` };
    }

    items.push({
      medicineName,
      dosage,
      quantity,
      instructions: itemInstructions || null
    });
  }

  return {
    value: {
      doctorName,
      diagnosis: diagnosis || null,
      prescriptionDate,
      items
    }
  };
};

const renderCustomerPage = async (req, res, statusCode = 200) => {
  await sequelize.sync();
  const queues = await QueueEntry.findAll({
    where: {
      createdAt: { [Op.gte]: startOfToday() },
      status: { [Op.in]: ["WAITING", "CALLED", "PROCESSING", "READY"] }
    },
    attributes: ["queueNumber", "status"],
    order: [["createdAt", "ASC"]]
  });

  const ticketNumber = String(req.query.ticket || "").trim().toUpperCase();
  let ticket = null;
  if (ticketNumber && /^[A-Z0-9-]{1,20}$/.test(ticketNumber)) {
    const record = await QueueEntry.findOne({
      where: { queueNumber: ticketNumber },
      attributes: ["queueNumber", "status"]
    });
    ticket = record
      ? { queueNumber: record.queueNumber, status: record.status }
      : { notFound: true, queueNumber: ticketNumber };
  }

  res.status(statusCode).render("customer", {
    title: "Pharmacy Customer Queue",
    ticket,
    queueBoard: queues,
    waitingCount: queues.filter((queue) => queue.status === "WAITING").length,
    servingCount: queues.filter((queue) =>
      ["CALLED", "PROCESSING", "READY"].includes(queue.status)
    ).length
  });
};

export const customerPage = async (req, res) => {
  try {
    await renderCustomerPage(req, res);
  } catch (error) {
    console.error("Could not load the customer queue:", error);
    res.status(503).render("customer", {
      title: "Pharmacy Customer Queue",
      queueBoard: [],
      waitingCount: 0,
      servingCount: 0,
      loadError: "The queue is temporarily unavailable. Please try again or ask pharmacy staff for help."
    });
  }
};

export const checkMedicineMatch = async (req, res) => {
  const medicineName = String(req.query.name || "").trim();
  if (!medicineName || medicineName.length > 120) {
    return res.status(400).json({ matched: false });
  }

  try {
    const medicine = await findErpMedicineMatch(medicineName);
    return res.json({
      matched: Boolean(medicine),
      medicineName: medicine ? medicine.name : null
    });
  } catch (error) {
    console.error("Could not check ERP inventory:", error);
    return res.status(503).json({
      error: "ERP inventory is unavailable. Please try again."
    });
  }
};

export const createCustomerTicket = async (req, res) => {
  const customerName = String(req.body.customerName || "").trim();
  const contactNumber = String(req.body.contactNumber || "").trim();
  const hasPrescription = req.body.hasPrescription === "on";

  if (!customerName || customerName.length > 80) {
    req.flash("error_msg", "Enter your name using no more than 80 characters.");
    return res.redirect("/customer");
  }
  if (contactNumber.length > 32) {
    req.flash("error_msg", "Enter a contact number using no more than 32 characters.");
    return res.redirect("/customer");
  }

  const prescription = hasPrescription ? parsePrescription(req.body) : null;
  if (prescription?.error) {
    req.flash("error_msg", prescription.error);
    return res.redirect("/customer");
  }

  let matchedItems = [];
  if (prescription) {
    try {
      const matches = await findErpMedicineMatches(
        prescription.value.items.map((item) => item.medicineName)
      );
      matchedItems = prescription.value.items.map((item) => ({
        item,
        medicine: matches.get(normalizeMedicineName(item.medicineName))
      }));
    } catch (error) {
      console.error("Could not verify prescription medicines against ERP inventory:", error);
      req.flash(
        "error_msg",
        "Could not verify medicine names against ERP inventory. Please try again or ask pharmacy staff."
      );
      return res.redirect("/customer");
    }

    const unmatchedItem = matchedItems.find(({ medicine }) => !medicine);
    if (unmatchedItem) {
      req.flash(
        "error_msg",
        `"${unmatchedItem.item.medicineName}" does not match ERP inventory. Check the name or ask pharmacy staff.`
      );
      return res.redirect("/customer");
    }
  }

  try {
    await sequelize.sync();
    const ticketNumber = await sequelize.transaction(async (transaction) => {
      let customer;
      if (contactNumber) {
        [customer] = await Customer.findOrCreate({
          where: { contactNumber, name: customerName },
          defaults: { name: customerName },
          transaction
        });
      } else {
        customer = await Customer.create({
          name: customerName,
          contactNumber: null
        }, { transaction });
      }

      const ticket = await QueueEntry.create({
        queueNumber: null,
        customerName,
        customerId: customer.id,
        hasPrescription,
        status: "WAITING"
      }, { transaction });

      const number = `P-${queueDateStamp()}-${String(ticket.id).padStart(3, "0")}`;
      await ticket.update({ queueNumber: number }, { transaction });
      if (prescription) {
        const prescriptionRecord = await Prescription.create({
          queueEntryId: ticket.id,
          doctorName: prescription.value.doctorName,
          diagnosis: prescription.value.diagnosis,
          prescriptionDate: prescription.value.prescriptionDate,
          status: "PENDING"
        }, { transaction });
        await PrescriptionItem.bulkCreate(
          prescription.value.items.map((item) => ({
            ...item,
            prescriptionId: prescriptionRecord.id
          })),
          { transaction }
        );
      }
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
