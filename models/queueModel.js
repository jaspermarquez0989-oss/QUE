import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

export const Customer = sequelize.define("Customer", {
  name: {
    type: DataTypes.STRING(80),
    allowNull: false
  },
  contactNumber: {
    type: DataTypes.STRING(32),
    allowNull: true
  }
}, {
  indexes: [
    { unique: true, fields: ["contactNumber", "name"] }
  ]
});

export const QueueEntry = sequelize.define("QueueEntry", {
  queueNumber: {
    type: DataTypes.STRING(20),
    allowNull: true,
    unique: true
  },
  customerName: {
    type: DataTypes.STRING(80),
    allowNull: false
  },
  hasPrescription: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  isPriority: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  // The kiosk order this ticket was issued for; one ticket per order.
  kioskOrderReference: {
    type: DataTypes.STRING(64),
    allowNull: true,
    unique: true
  },
  status: {
    type: DataTypes.ENUM(
      "WAITING",
      "CALLED",
      "SKIPPED",
      "PROCESSING",
      "READY",
      "COMPLETED",
      "CANCELLED"
    ),
    allowNull: false,
    defaultValue: "WAITING"
  }
});

export const QueueStatusHistory = sequelize.define("QueueStatusHistory", {
  fromStatus: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  toStatus: {
    type: DataTypes.STRING(20),
    allowNull: false
  },
  changedBy: {
    type: DataTypes.STRING(120),
    allowNull: true
  },
  remarks: {
    type: DataTypes.STRING(200),
    allowNull: true
  }
});

export const Prescription = sequelize.define("Prescription", {
  doctorName: {
    type: DataTypes.STRING(120),
    allowNull: false
  },
  diagnosis: {
    type: DataTypes.STRING(500),
    allowNull: true
  },
  prescriptionDate: {
    type: DataTypes.DATEONLY,
    allowNull: false
  },
  status: {
    type: DataTypes.ENUM("PENDING", "VERIFIED", "REJECTED"),
    allowNull: false,
    defaultValue: "PENDING"
  },
  reviewedBy: {
    type: DataTypes.STRING(120),
    allowNull: true
  },
  reviewedAt: {
    type: DataTypes.DATE,
    allowNull: true
  }
});

export const PrescriptionItem = sequelize.define("PrescriptionItem", {
  medicineName: {
    type: DataTypes.STRING(120),
    allowNull: false
  },
  dosage: {
    type: DataTypes.STRING(100),
    allowNull: false
  },
  quantity: {
    type: DataTypes.INTEGER.UNSIGNED,
    allowNull: false
  },
  instructions: {
    type: DataTypes.STRING(300),
    allowNull: true
  },
  isDispensed: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  dispensedAt: {
    type: DataTypes.DATE,
    allowNull: true
  },
  dispensedBy: {
    type: DataTypes.STRING(120),
    allowNull: true
  }
});

Customer.hasMany(QueueEntry, {
  as: "queues",
  foreignKey: { name: "customerId", allowNull: true }
});
QueueEntry.belongsTo(Customer, {
  as: "customer",
  foreignKey: { name: "customerId", allowNull: true }
});
QueueEntry.hasOne(Prescription, {
  as: "prescription",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
Prescription.belongsTo(QueueEntry, {
  as: "queue",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
Prescription.hasMany(PrescriptionItem, {
  as: "items",
  foreignKey: { name: "prescriptionId", allowNull: false }
});
PrescriptionItem.belongsTo(Prescription, {
  as: "prescription",
  foreignKey: { name: "prescriptionId", allowNull: false }
});
QueueEntry.hasMany(QueueStatusHistory, {
  as: "history",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
QueueStatusHistory.belongsTo(QueueEntry, {
  as: "queue",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
