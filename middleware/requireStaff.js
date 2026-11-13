import { randomBytes, timingSafeEqual } from "crypto";

const isStaff = (req) =>
  req.session.userId && ["admin", "staff"].includes(req.session.userRole);

export const requireStaff = (req, res, next) => {
  if (!isStaff(req)) return res.redirect("/staff/login");
  return issueCsrfToken(req, res, next);
};

export const issueCsrfToken = (req, res, next) => {
  if (!req.session.csrfToken) {
    req.session.csrfToken = randomBytes(32).toString("hex");
  }
  res.locals.csrfToken = req.session.csrfToken;
  res.locals.staffName = req.session.userName;
  next();
};

export const verifyCsrfToken = (req, res, next) => {
  const expected = req.session.csrfToken;
  const submitted = req.body?._csrf;

  if (
    typeof expected !== "string" ||
    typeof submitted !== "string" ||
    expected.length !== submitted.length ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(submitted))
  ) {
    return res.status(403).send("Invalid or expired request token. Reload the page and try again.");
  }

  next();
};
