
const mongoose = require("mongoose");

const BUCKET_NAME = "migrationWorkbooks";

function getBucket() {
  if (
    mongoose.connection.readyState !== 1 ||
    !mongoose.connection.db
  ) {
    throw new Error(
      "MongoDB must be connected before storing migration workbooks."
    );
  }

  return new mongoose.mongo.GridFSBucket(
    mongoose.connection.db,
    { bucketName: BUCKET_NAME }
  );
}

async function storeMigrationWorkbook(buffer, filename, ownerId) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new Error("A valid workbook buffer is required.");
  }

  if (!ownerId) {
    throw new Error("Workbook owner is required.");
  }

  const safeFilename = String(filename || "uploaded.xlsx")
    .split(/[\\/]/)
    .pop()
    .replace(/[^a-zA-Z0-9_.-]/g, "_")
    .slice(0, 150) || "uploaded.xlsx";

  const bucket = getBucket();

  const upload = bucket.openUploadStream(safeFilename, {
    metadata: {
      ownerId: String(ownerId),
      originalFilename: safeFilename,
      contentType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    },
  });

  try {
    await new Promise((resolve, reject) => {
      upload.once("error", reject);
      upload.once("finish", resolve);
      upload.end(buffer);
    });

    return {
      fileId: upload.id.toString(),
      filename: safeFilename,
      storage: "gridfs",
    };
  } catch (error) {
    if (upload.id) {
      await bucket.delete(upload.id).catch(() => {});
    }
    throw error;
  }
}

async function readMigrationWorkbook(fileId, ownerId) {
  let objectId;

  try {
    objectId = new mongoose.Types.ObjectId(String(fileId));
  } catch {
    throw new Error("The stored migration workbook reference is invalid.");
  }

  const bucket = getBucket();
  const files = await bucket.find({ _id: objectId }).toArray();
  const file = files[0];

  if (!file || String(file.metadata?.ownerId) !== String(ownerId)) {
    const error = new Error(
      "The stored migration workbook was not found."
    );
    error.code = "MIGRATION_WORKBOOK_MISSING";
    throw error;
  }

  const download = bucket.openDownloadStream(objectId);
  const chunks = [];

  for await (const chunk of download) {
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

module.exports = {
  readMigrationWorkbook,
  storeMigrationWorkbook,
};
