import { Sequelize } from "sequelize";
import { sequelize } from "./models/db.js";
import "./models/userModel.js";
import { QueueEntry } from "./models/queueModel.js";

const database = new Sequelize({
  dialect: "mysql",
  host: sequelize.config.host,
  port: sequelize.config.port,
  username: sequelize.config.username,
  password: sequelize.config.password,
  logging: false
});

try {
  await database.authenticate();
  await database.getQueryInterface().createDatabase(sequelize.config.database);
  await sequelize.authenticate();
  await sequelize.sync();

  const queueColumns = await sequelize.getQueryInterface().describeTable(
    QueueEntry.getTableName()
  );
  if (!queueColumns.hasPrescription) {
    await sequelize.getQueryInterface().addColumn(
      QueueEntry.getTableName(),
      "hasPrescription",
      {
        type: QueueEntry.rawAttributes.hasPrescription.type,
        allowNull: false,
        defaultValue: false
      }
    );
  }

  console.log("Database and customer prescription queue tables are up to date.");
} catch (error) {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
} finally {
  await database.close();
  await sequelize.close();
}
