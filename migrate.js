import { Sequelize } from "sequelize";
import { sequelize } from "./models/db.js";
import "./models/userModel.js";
import "./models/queueModel.js";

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
  console.log(`Database "${sequelize.config.database}" is ready.`);

  await sequelize.authenticate();
  console.log("Connected to MySQL database.");

  await sequelize.sync();
  console.log("Database tables are up to date.");
} catch (error) {
  console.error("Migration failed:", error.message);
  process.exitCode = 1;
} finally {
  await database.close();
  await sequelize.close();
}
