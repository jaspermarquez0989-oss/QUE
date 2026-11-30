import bcrypt from "bcryptjs";
import inquirer from "inquirer";
import { User } from "./models/userModel.js";
import { sequelize } from "./models/db.js";

try {
  await sequelize.authenticate();
  await User.sync();

  const answers = await inquirer.prompt([
    {
      type: "input",
      name: "name",
      message: "Staff member name:",
      validate: (value) => value.trim().length > 0 || "Enter a name."
    },
    {
      type: "input",
      name: "email",
      message: "Staff email:",
      validate: (value) =>
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) || "Enter a valid email address."
    },
    {
      type: "password",
      name: "password",
      message: "Password (at least 12 characters):",
      mask: "*",
      validate: (value) =>
        value.length >= 12 || "Use at least 12 characters."
    },
    {
      type: "password",
      name: "passwordConfirmation",
      message: "Confirm password:",
      mask: "*"
    }
  ]);

  if (answers.password !== answers.passwordConfirmation) {
    throw new Error("Passwords do not match.");
  }

  const email = answers.email.trim().toLowerCase();
  const existingUser = await User.findOne({ where: { email } });
  if (existingUser) {
    throw new Error("An account with that email already exists.");
  }

  const password = await bcrypt.hash(answers.password, 12);
  await User.create({
    name: answers.name.trim(),
    email,
    password,
    role: "staff"
  });
  console.log("Staff account created. Sign in at /staff/login.");
} catch (error) {
  console.error("Could not create staff account:", error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
