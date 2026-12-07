/**
 * src/outputCleanup.js
 *
 * Deletes generated reports and stored Oracle task packages after a retention
 * period so the disk does not fill up. Run history keeps the metadata; a run
 * whose file has been cleaned up simply can no longer be downloaded / migrated.
 *
 * OUTPUT_RETENTION_DAYS   (default 30) for .xlsx / .zip reports
 * PACKAGE_RETENTION_DAYS  (default 90) for output/oracle-packages
 *
 * Oracle task packages and uploaded migration workbooks now live in MongoDB
 * GridFS (buckets oracleTaskPackages / migrationWorkbooks). They are swept
 * with the same retention so database storage does not grow forever
 * (MongoDB Atlas plans have hard storage limits).
 * WORKBOOK_RETENTION_DAYS (default 14) for uploaded migration workbooks.
 *
 * NOTE: on Render / containers the local disk is wiped on redeploy. Point
 * OUTPUT_DIR at a persistent volume (Render Disk, OCI Block Volume, GCS FUSE)
 * or move storage to Object Storage - see docs/DEPLOYMENT.md.
 */

const fs = require("fs/promises");
const path = require("path");
const mongoose = require("mongoose");
const logger = require("./logger");

const OUTPUT_DIR = path.join(__dirname, "..", "output");
const DAY_MS = 24 * 60 * 60 * 1000;

async function sweep(directory, maxAgeMs, pattern) {
  let removed = 0;
  let entries = [];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of entries) {
    if (!entry.isFile() || !pattern.test(entry.name)) continue;
    const filePath = path.join(directory, entry.name);
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs < cutoff) {
        await fs.unlink(filePath);
        removed += 1;
      }
    } catch {
      // ignore races with concurrent writers
    }
  }
  return removed;
}

async function sweepGridFs(bucketName, maxAgeMs) {
  if (mongoose.connection.readyState !== 1) return 0;
  const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName });
  const cutoff = new Date(Date.now() - maxAgeMs);
  const files = await bucket.find({ uploadDate: { $lt: cutoff } }, { projection: { _id: 1 } }).toArray();
  let removed = 0;
  for (const file of files) {
    try {
      await bucket.delete(file._id);
      removed += 1;
    } catch {
      // already removed by another instance
    }
  }
  return removed;
}

async function runCleanup() {
  const reportDays = Number(process.env.OUTPUT_RETENTION_DAYS || 30);
  const packageDays = Number(process.env.PACKAGE_RETENTION_DAYS || 90);
  const reports = await sweep(OUTPUT_DIR, reportDays * DAY_MS, /\.(xlsx|zip)$/i);
  const stale = await sweep(OUTPUT_DIR, DAY_MS, /^\.building_/);
  const packages = await sweep(path.join(OUTPUT_DIR, "oracle-packages"), packageDays * DAY_MS, /\.zip$/i);
  const workbookDays = Number(process.env.WORKBOOK_RETENTION_DAYS || 14);
  const gridPackages = await sweepGridFs("oracleTaskPackages", packageDays * DAY_MS);
  const gridWorkbooks = await sweepGridFs("migrationWorkbooks", workbookDays * DAY_MS);
  if (reports || stale || packages || gridPackages || gridWorkbooks) {
    logger.info(`Output cleanup removed ${reports} reports, ${stale} temp files, ${packages + gridPackages} Oracle packages, ${gridWorkbooks} uploaded workbooks.`);
  }
  return { reports, stale, packages, gridPackages, gridWorkbooks };
}

function startOutputCleanup() {
  runCleanup().catch((error) => logger.error(`Output cleanup failed: ${error.message}`));
  setInterval(() => runCleanup().catch((error) => logger.error(`Output cleanup failed: ${error.message}`)), 6 * 60 * 60 * 1000).unref();
}

module.exports = { runCleanup, startOutputCleanup };
