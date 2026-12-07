const mongoose = require("mongoose");

/**
 * Persistent API session. The Oracle connection config (including the Oracle
 * password) is stored only as an AES-256-GCM encrypted blob. Mongo's TTL index
 * removes expired sessions automatically, so sessions survive restarts and
 * work across multiple app instances.
 */
const SessionSchema = new mongoose.Schema({
  tokenHash: { type: String, required: true, unique: true },
  ownerId: { type: String, required: true, index: true },
  email: { type: String, required: true, index: true },
  deviceId: { type: String, default: "" },
  ip: { type: String, default: "" },
  encryptedCfg: { type: String, required: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("Session", SessionSchema);
