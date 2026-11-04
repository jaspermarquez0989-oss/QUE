import { DataTypes } from "sequelize";
import { sequelize } from "./db.js";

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
  isPriority: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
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
}, {
  indexes: [
    { fields: ["status", "createdAt"] },
    { fields: ["isPriority", "status"] }
  ]
});

export const QueueStatusHistory = sequelize.define("QueueStatusHistory", {
  fromStatus: {
    type: DataTypes.STRING(20),
    allowNull: true
  },
  toStatus: {
    type: DataTypes.STRING(20),
    allowNull: false
  }
});

QueueEntry.hasMany(QueueStatusHistory, {
  as: "history",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
QueueStatusHistory.belongsTo(QueueEntry, {
  as: "queue",
  foreignKey: { name: "queueEntryId", allowNull: false }
});
