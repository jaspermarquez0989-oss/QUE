import bcrypt from "bcryptjs";
import { randomBytes, timingSafeEqual } from "crypto";
import { User } from "../models/userModel.js";
import { sequelize } from "../models/db.js";

const validCsrfToken = (expected, submitted) =>
  typeof expected === "string" &&
  typeof submitted === "string" &&
  expected.length === submitted.length &&
  timingSafeEqual(Buffer.from(expected), Buffer.from(submitted));

export const staffLoginPage = (req, res) => {
  if (req.session.userId && ["admin", "staff"].includes(req.session.userRole)) {
    return res.redirect("/");
  }

  if (!req.session.csrfToken) {
    req.session.regenerate((error) => {
      if (error) {
        console.error("Could not start staff login session:", error);
        return res.status(500).send("Unable to start a login session. Please try again.");
      }
      req.session.csrfToken = randomBytes(32).toString("hex");
      req.session.save((saveError) => {
        if (saveError) {
          console.error("Could not save staff login session:", saveError);
          return res.status(500).send("Unable to start a login session. Please try again.");
        }
        res.render("staff-login", {
          title: "Staff Sign In",
          csrfToken: req.session.csrfToken
        });
      });
    });
    return;
  }

  res.render("staff-login", {
    title: "Staff Sign In",
    csrfToken: req.session.csrfToken
  });
};

export const staffLogin = async (req, res) => {
  if (!validCsrfToken(req.session.csrfToken, req.body?._csrf)) {
    return res.status(403).send("Invalid or expired request token. Reload the login page and try again.");
  }

  const email = String(req.body.email || "").trim().toLowerCase();
  const password = typeof req.body.password === "string" ? req.body.password : "";

  if (!email || email.length > 255 || !password || password.length > 200) {
    req.flash("error_msg", "Enter your staff email and password.");
    return res.redirect("/staff/login");
  }

  try {
    await sequelize.authenticate();
    const user = await User.findOne({
      where: { email },
      attributes: ["id", "name", "email", "password", "role"]
    });

    const allowedRole = user && ["admin", "staff"].includes(user.role);
    const validPassword = allowedRole &&
      await bcrypt.compare(password, user.password);

    if (!validPassword) {
      req.flash("error_msg", "The email or password is incorrect, or the account is not a staff account.");
      return res.redirect("/staff/login");
    }

    req.session.regenerate((error) => {
      if (error) {
        console.error("Could not establish staff login session:", error);
        return res.status(500).send("Unable to sign in. Please try again.");
      }
      req.session.userId = user.id;
      req.session.userRole = user.role;
      req.session.userName = user.name;
      req.session.csrfToken = randomBytes(32).toString("hex");
      req.session.save((saveError) => {
        if (saveError) {
          console.error("Could not save staff login session:", saveError);
          return res.status(500).send("Unable to sign in. Please try again.");
        }
        return res.redirect("/");
      });
    });
  } catch (error) {
    console.error("Staff sign-in failed:", error);
    res.status(503).render("staff-login", {
      title: "Staff Sign In",
      csrfToken: req.session.csrfToken,
      loginError: "Staff sign-in is temporarily unavailable. Please try again."
    });
  }
};

export const staffLogout = (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      console.error("Could not end staff session:", error);
      return res.status(500).send("Unable to sign out. Please try again.");
    }
    res.clearCookie("pharmacy.sid");
    res.redirect("/customer");
  });
};
