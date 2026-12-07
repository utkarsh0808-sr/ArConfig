
const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);

require("dotenv").config({
  path: require("path").join(__dirname, ".env")
});

const { MongoClient, ObjectId } = require("mongodb");
const { isDeepStrictEqual } = require("node:util");

function binaryToBuffer(value) {
  if (Buffer.isBuffer(value)) {
    return value;
  }

  if (value && Buffer.isBuffer(value.buffer)) {
    const length = Number.isInteger(value.position)
      ? value.position
      : value.buffer.length;

    return value.buffer.subarray(0, length);
  }

  if (value && typeof value.value === "function") {
    return Buffer.from(value.value(true));
  }

  return Buffer.from(value);
}

async function main() {
  const sourceUri = process.env.MONGODB_URI;
  const targetUri = process.env.MONGODB_TEST_URI;

  if (!sourceUri || !targetUri) {
    throw new Error("A database URI is missing.");
  }

  const sourceName = new URL(sourceUri).pathname.replace(/^\//, "");
  const targetName = new URL(targetUri).pathname.replace(/^\//, "");

  if (
    sourceName !== "configsnapshot" ||
    targetName !== "configsnapshot_test"
  ) {
    throw new Error("Unexpected database names. Stopping.");
  }

  const sourceClient = new MongoClient(sourceUri);
  const targetClient = new MongoClient(targetUri);

  try {
    await sourceClient.connect();
    await targetClient.connect();

    const source = sourceClient.db(sourceName);
    const target = targetClient.db(targetName);

    const ownerId =
      "90d65e477a2b1fc6ad2e77415a356d41a75282602fb8860e0091be8fb03e099f";

    const runId = new ObjectId("6b0032044e7c76798916aa1c");

    const sourceConnections = await source
      .collection("environmentconnections")
      .find({ ownerId })
      .toArray();

    const targetConnections = await target
      .collection("environmentconnections")
      .find({ ownerId })
      .toArray();

    if (sourceConnections.length !== 2) {
      throw new Error("Expected exactly two source environment connections.");
    }

    if (targetConnections.length !== 2) {
      throw new Error("Expected exactly two target environment connections.");
    }

    const connectionFields = [
      "_id",
      "ownerId",
      "name",
      "environmentType",
      "baseUrl",
      "username",
      "encryptedCredential"
    ];

    for (const original of sourceConnections) {
      const copied = targetConnections.find(
        item => item._id.toString() === original._id.toString()
      );

      if (!copied) {
        throw new Error(
          `Environment connection missing in target: ${original._id}`
        );
      }

      for (const field of connectionFields) {
        if (!isDeepStrictEqual(original[field], copied[field])) {
          throw new Error(
            `Environment connection mismatch: ${original.name}, field: ${field}`
          );
        }
      }
    }

    const sourceRun = await source.collection("runhistories").findOne({
      _id: runId,
      ownerId,
      operation: "EXTRACT",
      lifecycleStatus: "COMPLETED"
    });

    if (!sourceRun) {
      throw new Error("Completed source extraction was not found.");
    }

    const targetRun = await target.collection("runhistories").findOne({
      _id: runId
    });

    if (!targetRun) {
      throw new Error("Extraction record is missing in target.");
    }

    for (const field of [
      "ownerId",
      "operation",
      "lifecycleStatus",
      "requestedBy"
    ]) {
      if (!isDeepStrictEqual(sourceRun[field], targetRun[field])) {
        throw new Error(`RunHistory mismatch: ${field}`);
      }
    }

    const sourcePackages = sourceRun.parameters?.oraclePackages || [];
    const targetPackages = targetRun.parameters?.oraclePackages || [];

    if (
      sourcePackages.length !== 6 ||
      targetPackages.length !== 6
    ) {
      throw new Error("Expected six package references in both databases.");
    }

    for (let i = 0; i < sourcePackages.length; i++) {
      if (
        sourcePackages[i].fileId !== targetPackages[i].fileId
      ) {
        throw new Error(`Package reference mismatch at index ${i}.`);
      }
    }

    const fileIds = sourcePackages.map(
      item => new ObjectId(item.fileId)
    );

    const sourceFiles = await source
      .collection("oracleTaskPackages.files")
      .find({ _id: { $in: fileIds } })
      .toArray();

    const targetFiles = await target
      .collection("oracleTaskPackages.files")
      .find({ _id: { $in: fileIds } })
      .toArray();

    if (sourceFiles.length !== 6 || targetFiles.length !== 6) {
      throw new Error("Not all six GridFS file documents exist.");
    }

    for (const original of sourceFiles) {
      const copied = targetFiles.find(
        item => item._id.toString() === original._id.toString()
      );

      if (!copied) {
        throw new Error(`GridFS file missing: ${original._id}`);
      }

      for (const field of [
        "filename",
        "length",
        "chunkSize"
      ]) {
        if (!isDeepStrictEqual(original[field], copied[field])) {
          throw new Error(
            `GridFS file metadata mismatch: ${original.filename}, ${field}`
          );
        }
      }
    }

    const sourceChunks = source.collection("oracleTaskPackages.chunks");
    const targetChunks = target.collection("oracleTaskPackages.chunks");

    let verifiedChunks = 0;

    for (const fileId of fileIds) {
      const original = await sourceChunks
        .find({ files_id: fileId })
        .sort({ n: 1 })
        .toArray();

      const copied = await targetChunks
        .find({ files_id: fileId })
        .sort({ n: 1 })
        .toArray();

      if (
        original.length === 0 ||
        original.length !== copied.length
      ) {
        throw new Error(
          `GridFS chunk count mismatch: ${fileId}`
        );
      }

      for (let i = 0; i < original.length; i++) {
        if (
          original[i].n !== copied[i].n ||
          !binaryToBuffer(original[i].data).equals(
            binaryToBuffer(copied[i].data)
          )
        ) {
          throw new Error(
            `GridFS chunk content mismatch: ${fileId}`
          );
        }
      }

      verifiedChunks += original.length;

      console.log(
        "PACKAGE VERIFIED:",
        sourceFiles.find(
          file => file._id.toString() === fileId.toString()
        ).filename
      );

      console.log("  Chunks:", original.length);
    }

    const sourceChunkCount = await sourceChunks.countDocuments({
      files_id: { $in: fileIds }
    });

    const targetChunkCount = await targetChunks.countDocuments({
      files_id: { $in: fileIds }
    });

    if (
      sourceChunkCount !== verifiedChunks ||
      targetChunkCount !== verifiedChunks
    ) {
      throw new Error("GridFS total chunk count mismatch.");
    }

    const targetJobs = await target
      .collection("migrationjobs")
      .countDocuments({});

    console.log("\nSOURCE:", sourceName);
    console.log("TARGET:", targetName);

    console.log(
      "ENVIRONMENT CONNECTIONS VERIFIED:",
      targetConnections.length
    );

    for (const connection of targetConnections) {
      console.log(
        " -",
        connection.name,
        "|",
        connection.environmentType
      );
    }

    console.log("EXTRACTION VERIFIED:", runId.toString());
    console.log("PACKAGE REFERENCES VERIFIED:", targetPackages.length);
    console.log("GRIDFS FILES VERIFIED:", targetFiles.length);
    console.log("GRIDFS CHUNKS VERIFIED:", verifiedChunks);
    console.log("TARGET MIGRATION JOBS:", targetJobs);

    if (targetJobs !== 0) {
      throw new Error(
        "Test database contains migration jobs. Stopping."
      );
    }

    console.log(
      "\nPREFLIGHT PASSED. ALL CHECKED DATA MATCHES. NO DATA WAS MODIFIED."
    );
  } finally {
    await sourceClient.close();
    await targetClient.close();
  }
}

main().catch(error => {
  console.error("\nPREFLIGHT FAILED:", error.message);
  process.exitCode = 1;
});
