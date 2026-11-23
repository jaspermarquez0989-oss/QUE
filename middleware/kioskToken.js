import { createHash, timingSafeEqual } from "node:crypto";

const digest = (value) => createHash("sha256").update(value).digest();

// Reads `Authorization: Bearer <token>` or `X-API-Key: <token>`.
const presentedToken = (req) => {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
  return bearer ? bearer[1].trim() : String(req.get("x-api-key") || "").trim();
};

/**
 * Guards the kiosk ticket endpoint with a shared secret (KIOSK_API_TOKEN). With no token
 * configured the endpoint is switched off (503), never open.
 */
export const requireKioskToken = (req, res, next) => {
  const expected = String(process.env.KIOSK_API_TOKEN || "");
  if (!expected) {
    return res.status(503).json({ error: "The kiosk ticket API is not enabled." });
  }
  const presented = presentedToken(req);
  // hashing first makes both sides the same length, so the comparison leaks nothing about the token
  if (!presented || !timingSafeEqual(digest(presented), digest(expected))) {
    return res.status(401).json({ error: "A valid kiosk token is required." });
  }
  return next();
};
