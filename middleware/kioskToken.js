import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value) => createHash("sha256").update(value).digest();
const TOKEN_FORMAT = /^[\x21-\x7e]{32,}$/;

// Reads `Authorization: Bearer <token>` or `X-API-Key: <token>`.
const presentedToken = (req) => {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
  return bearer ? bearer[1].trim() : String(req.get("x-api-key") || "").trim();
};

/**
 * The secret other systems (the PharmaSafe kiosk) present to this queue. The first one set wins:
 * QUEUE_INTEGRATION_API_TOKEN (its own name, so one Vercel project can also hold the ERP's
 * INTEGRATION_API_TOKEN), then INTEGRATION_API_TOKEN (a stack of its own), then KIOSK_API_TOKEN
 * (the old name). Returns { name, value } or null when none is set.
 */
export const integrationToken = (env = process.env) => {
  for (const name of ["QUEUE_INTEGRATION_API_TOKEN", "INTEGRATION_API_TOKEN", "KIOSK_API_TOKEN"]) {
    const value = String(env[name] ?? "");
    if (value !== "") return { name, value };
  }
  return null;
};

// What is wrong with the token, or null. Equal to ERP_API_TOKEN means one secret opens both apps.
const tokenProblem = (token, env = process.env) => {
  if (!TOKEN_FORMAT.test(token.value)) {
    return `${token.name} must be at least 32 visible characters without spaces (openssl rand -hex 32)`;
  }
  if (token.value === String(env.ERP_API_TOKEN ?? "")) {
    return `${token.name} must differ from ERP_API_TOKEN (the ERP's secret): set QUEUE_INTEGRATION_API_TOKEN to a new secret`;
  }
  return null;
};

/**
 * Start-up check: the inbound token, when set, must be 32+ visible characters without spaces and
 * must not be the ERP's secret. The old KIOSK_API_TOKEN never stops start-up: a bad one only keeps
 * the kiosk endpoints off.
 */
export const assertIntegrationToken = (env = process.env) => {
  const token = integrationToken(env);
  const problem = token && token.name !== "KIOSK_API_TOKEN" ? tokenProblem(token, env) : null;
  if (problem) throw new Error(problem);
};

/**
 * Guards the kiosk ticket endpoints with the integration token. With no token configured the
 * endpoints are switched off (503), never open.
 */
export const requireKioskToken = (req, res, next) => {
  const token = integrationToken();
  if (!token) {
    return res.status(503).json({ error: "The integration API is not enabled." });
  }
  // checked here too: a serverless deploy (Vercel) never runs the start-up check
  const problem = tokenProblem(token);
  if (problem) {
    console.error(`Kiosk endpoints are off: ${problem}`);
    return res.status(503).json({ error: `The integration API is misconfigured: ${problem}` });
  }
  const expected = token.value;
  const presented = presentedToken(req);
  // hashing first makes both sides the same length, so the comparison leaks nothing about the token
  if (!presented || !timingSafeEqual(digest(presented), digest(expected))) {
    return res.status(401).json({ error: "A valid integration token is required." });
  }
  return next();
};
