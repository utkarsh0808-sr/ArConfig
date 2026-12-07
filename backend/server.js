
/**
 * server.js
 *
 * Express app entry point. Connects to MongoDB, mounts API routes,
 * serves generated Excel files statically from /output, and starts
 * listening.
 *
 * Run with: npm run dev
 */

const dns = require("dns");
dns.setServers(["8.8.8.8", "8.8.4.4"]);

const express = require("express");
const cors = require("cors");
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");

const { loadConfig } = require("./src/config");
const authRoutes = require("./src/routes/auth");
const extractionRoutes = require("./src/routes/extraction");
const setupRoutes = require("./src/routes/setup");
const comparisonRoutes = require("./src/routes/comparison");
const migrationRoutes = require("./src/routes/migration");
const environmentRoutes = require("./src/routes/environments");
const reportRoutes = require("./src/routes/reports");
// Added: Admin dashboard, session check on every API route, file cleanup.
const adminRoutes = require("./src/routes/admin");
const { requireSession } = require("./src/middleware/requireSession");
const { startOutputCleanup } = require("./src/outputCleanup");
const logger = require("./src/logger");

// Migration validation background worker
const {
  startMigrationJobWorker,
} = require("./src/migrationJobWorker");

const cfg = loadConfig();
const app = express();

const allowedOrigins = String(
  process.env.CORS_ORIGINS || "http://localhost:3000"
)
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

app.disable("x-powered-by");

// Number of proxies in front of the app (Render / OCI LB / Cloud Run = 1), so
// req.ip is the user's real IP (shown in the Admin dashboard).
if (process.env.TRUST_PROXY) {
  app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);
}

app.use(
  cors({
    origin: (origin, callback) =>
      callback(null, !origin || allowedOrigins.includes(origin)),
  })
);

app.use(express.json({ limit: "2mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use("/api/auth", authRoutes);
// Every other API route needs a signed-in session (re-checked on each call,
// so Deactivate / Revoke in the Admin dashboard take effect immediately).
app.use("/api/admin", requireSession, adminRoutes);
app.use("/api/extraction", requireSession, extractionRoutes);
app.use("/api/setup", requireSession, setupRoutes);
app.use("/api/comparison", requireSession, comparisonRoutes);
app.use("/api/migration", requireSession, migrationRoutes);
app.use("/api/environments", requireSession, environmentRoutes);
app.use("/api/reports", requireSession, reportRoutes);

app.get("/api/health", (req, res) => {
  res.json({ status: "ok" });
});

const frontendBuildPath = path.join(
  __dirname,
  "..",
  "frontend",
  "build"
);

if (fs.existsSync(frontendBuildPath)) {
  app.use(express.static(frontendBuildPath));

  app.get("*", (req, res) => {
    res.sendFile(path.join(frontendBuildPath, "index.html"));
  });
}

async function start() {
  try {
    await mongoose.connect(cfg.mongoUri);
    logger.info("Connected to MongoDB");
  } catch (err) {
    logger.error(`MongoDB connection failed: ${err.message}`);
    logger.error(
      "Check MONGODB_URI in .env — is MongoDB running?"
    );
    process.exit(1);
  }

  // Start the migration validation worker after MongoDB connects.
  // startMigrationJobWorker();
  // logger.info("Migration validation worker initialized.");

  // Start the migration validation worker only when explicitly enabled.
if (process.env.ENABLE_MIGRATION_WORKER === "true") {
  startMigrationJobWorker();
  logger.info("Migration validation worker initialized.");
} else {
  logger.info("Migration validation worker disabled for this server.");
}

  startOutputCleanup();

  app.listen(cfg.port, () => {
    logger.info(`Server listening on port ${cfg.port}`);

    if (cfg.missing.length > 0) {
      logger.error(
        `Note: missing Fusion config (${cfg.missing.join(", ")}) — ` +
          `enter these values on the website login page before running extraction.`
      );
    }
  });
}

if (require.main === module) start();

module.exports = { app, start };
