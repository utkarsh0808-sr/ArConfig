
const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);
require("dotenv").config();

const { MongoClient, ObjectId } = require("mongodb");

const ids = [
  "6b0031fa4e7c76798916aa10",
  "6b0031fa4e7c76798916aa12",
  "6b0031fb4e7c76798916aa14",
  "6b0031fc4e7c76798916aa16",
  "6b0031fc4e7c76798916aa18",
  "6b0031fd4e7c76798916aa1a"
];

async function main() {
  const sourceClient = new MongoClient(process.env.MONGODB_URI);
  const targetClient = new MongoClient(process.env.MONGODB_TEST_URI);

  try {
    await sourceClient.connect();
    await targetClient.connect();

    const source = sourceClient.db("configsnapshot");
    const target = targetClient.db("configsnapshot_test");

    const sourceChunks = source.collection("oracleTaskPackages.chunks");
    const targetChunks = target.collection("oracleTaskPackages.chunks");

    const copies = [];

    for (const value of ids) {
      const fileId = new ObjectId(value);

      const original = await sourceChunks
        .find({ files_id: fileId })
        .toArray();

      const existing = await targetChunks.countDocuments({
        files_id: fileId
      });

      if (original.length !== 1 || existing !== 0) {
        throw new Error(
          `Safety check failed for ${value}: source=${original.length}, target=${existing}`
        );
      }

      for (const chunk of original) {
        const collision = await targetChunks.findOne({
          _id: chunk._id
        });

        if (collision) {
          throw new Error(`Chunk ID collision: ${chunk._id}`);
        }
      }

      copies.push(...original);
    }

    if (copies.length !== 6) {
      throw new Error("Expected exactly six chunks. Nothing copied.");
    }

    const result = await targetChunks.insertMany(copies);

    console.log("COPIED CHUNKS:", result.insertedCount);

    for (const value of ids) {
      const fileId = new ObjectId(value);
      const count = await targetChunks.countDocuments({
        files_id: fileId
      });
      console.log(value, "TEST CHUNKS:", count);
    }

    console.log("SOURCE DATABASE WAS NOT MODIFIED.");
  } finally {
    await sourceClient.close();
    await targetClient.close();
  }
}

main().catch(error => {
  console.error("COPY FAILED:", error.message);
  process.exitCode = 1;
});
