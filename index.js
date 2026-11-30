/*
    MIT License
    
    Copyright (c) 2025 Christian I. Cabrera || XianFire Framework
    Mindoro State University - Philippines

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
    */
    
import express from "express";
import "dotenv/config";
import { assertIntegrationToken } from "./middleware/kioskToken.js";
import { randomBytes } from "crypto";
import path from "path";
import session from "express-session";
import flash from "connect-flash";
import router from "./routes/index.js";
import { readdir, readFile } from "node:fs/promises";
import hbs from "hbs";
import { fileURLToPath, pathToFileURL } from "url";
import { dirname } from "path";
import { sessionStore } from "./models/sessionStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const sessionSecret = process.env.SESSION_SECRET ||
  (process.env.NODE_ENV === "production" ? "" : randomBytes(32).toString("hex"));

if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be set in production.");
}

// Behind a reverse proxy (cloudflared in Docker), the app is reached over plain HTTP; trusting the
// proxy's X-Forwarded-Proto lets express-session send the secure cookie. TRUST_PROXY = number of proxies.
if (process.env.TRUST_PROXY) {
  const proxies = Number(process.env.TRUST_PROXY);
  app.set("trust proxy", Number.isNaN(proxies) ? process.env.TRUST_PROXY : proxies);
} else if (process.env.VERCEL === "1") {
  app.set("trust proxy", 1);
}

// Secure cookie by default in production; SESSION_COOKIE_SECURE=true|false overrides it.
const cookieSecureOverride = process.env.SESSION_COOKIE_SECURE;
const secureCookie = cookieSecureOverride === undefined || cookieSecureOverride === ""
  ? process.env.NODE_ENV === "production"
  : cookieSecureOverride === "true";

// Container health check: answered before the session middleware so probes never create sessions.
app.get("/health", (req, res) => res.json({ status: "ok" }));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

const sessionOptions = {
  name: "pharmacy.sid",
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: secureCookie,
    maxAge: 8 * 60 * 60 * 1000
  }
};

if (process.env.VERCEL === "1") {
  sessionOptions.store = sessionStore;
}

app.use(session(sessionOptions));
app.use(flash());

app.engine("xian", async (filePath, options, callback) => {
  try {
     const originalPartialsDir = hbs.partialsDir;
    hbs.partialsDir = path.join(__dirname, 'views');

    const result = await new Promise((resolve, reject) => {
      hbs.__express(filePath, options, (err, html) => {
        if (err) return reject(err);
        resolve(html);
      });
    });

    hbs.partialsDir = originalPartialsDir;
    callback(null, result);
  } catch (err) {
    callback(err);
  }
});
app.use((req, res, next) => {
  res.locals.success_msg = req.flash("success_msg");
  res.locals.error_msg = req.flash("error_msg");
  next();
});


app.set("views", path.join(__dirname, "views"));
app.set("view engine", "xian");
const partialsDir = path.join(__dirname, "views/partials");
const partialFiles = await readdir(partialsDir);
await Promise.all(
  partialFiles
    .filter((file) => file.endsWith(".xian"))
    .map(async (file) => {
      const partialName = file.replace(".xian", "");
      const content = await readFile(path.join(partialsDir, file), "utf8");
      hbs.registerPartial(partialName, content);
    })
);

app.use("/", router);

export default app;

// Start the HTTP server; resolves once the server is listening.
// Exported so the Electron main process can control startup itself.
export const startServer = (port = PORT) => {
  return new Promise((resolve, reject) => {
    // a malformed integration token stops start-up, as in the ERP
    try {
      assertIntegrationToken();
    } catch (error) {
      reject(error);
      return;
    }
    const server = app.listen(port, () => {
      console.log(`🔥 XianFire running at http://localhost:${port}`);
      resolve(server);
    });
    server.on("error", reject);
  });
};

// Auto-start only when executed directly (node index.js).
// When imported by electron/main.js, Electron manages the server lifecycle.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun && !process.env.XIAN_ELECTRON) {
  startServer();
}
