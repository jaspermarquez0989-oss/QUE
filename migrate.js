import { DataTypes, Sequelize } from "sequelize";
import { sequelize } from "./models/db.js";
import { sessionStore } from "./models/sessionStore.js";
import "./models/userModel.js";
import {
  Customer,
  Prescription,
  PrescriptionItem,
  QueueEntry,
  QueueStatusHistory
} from "./models/queueModel.js";

const shouldCreateDatabase =
  sequelize.getDialect() === "mysql" && process.env.DB_CREATE_DATABASE !== "false";
const database = shouldCreateDatabase
  ? new Sequelize({
    dialect: "mysql",
    host: sequelize.config.host,
    port: sequelize.config.port,
    username: sequelize.config.username,
    password: sequelize.config.password,
    dialectOptions: process.env.DB_SSL === "true" ? { ssl: {} } : undefined,
    logging: false
  })
  : null;

const addColumnIfMissing = async (table, name, definition) => {
  const columns = await sequelize.getQueryInterface().describeTable(table);
  if (!columns[name]) {
    await sequelize.getQueryInterface().addColumn(table, name, definition);
  }
};

try {
  if (database) {
    await database.authenticate();
    await database.getQueryInterface().createDatabase(sequelize.config.database);
  }
  await sequelize.authenticate();
  await sequelize.sync();
  await sessionStore.sync();

  await addColumnIfMissing(QueueEntry.getTableName(), "customerId", {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: Customer.getTableName(), key: "id" },
    onUpdate: "CASCADE",
    onDelete: "SET NULL"
  });
  await addColumnIfMissing(QueueEntry.getTableName(), "hasPrescription", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  });
  await addColumnIfMissing(QueueEntry.getTableName(), "isPriority", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  });
  await addColumnIfMissing(QueueEntry.getTableName(), "kioskOrderReference", {
    type: DataTypes.STRING(64),
    allowNull: true,
    unique: true
  });
  const queueColumns = await sequelize.getQueryInterface().describeTable(
    QueueEntry.getTableName()
  );
  if (
    sequelize.getDialect() === "mysql" &&
    !queueColumns.status.type.includes("SKIPPED")
  ) {
    await sequelize.getQueryInterface().changeColumn(QueueEntry.getTableName(), "status", {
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
    });
  }

  await addColumnIfMissing(QueueStatusHistory.getTableName(), "changedBy", {
    type: DataTypes.STRING(120),
    allowNull: true
  });
  await addColumnIfMissing(QueueStatusHistory.getTableName(), "remarks", {
    type: DataTypes.STRING(200),
    allowNull: true
  });
  await addColumnIfMissing(Prescription.getTableName(), "reviewedBy", {
    type: DataTypes.STRING(120),
    allowNull: true
  });
  await addColumnIfMissing(Prescription.getTableName(), "reviewedAt", {
    type: DataTypes.DATE,
    allowNull: true
  });
  await addColumnIfMissing(PrescriptionItem.getTableName(), "isDispensed", {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  });
  await addColumnIfMissing(PrescriptionItem.getTableName(), "dispensedAt", {
    type: DataTypes.DATE,
    allowNull: true
  });
  await addColumnIfMissing(PrescriptionItem.getTableName(), "dispensedBy", {
    type: DataTypes.STRING(120),
    allowNull: true
  });

  console.log("Pharmacy queue, customer, and prescription schema is up to date.");
} catch (error) {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
} finally {
  if (database) await database.close();
  await sequelize.close();
}
