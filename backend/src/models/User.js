const mongoose = require("mongoose");

/**
 * Application user (the Arcturus / client person signing in), separate from
 * the Oracle Fusion user they connect with. Status is controlled from the
 * Admin dashboard: PENDING users cannot sign in until an admin approves them.
 */
const DeviceSchema = new mongoose.Schema({
  deviceId: { type: String, required: true },          // SHA-256 thumbprint of the device public key
  publicKeyJwk: { type: mongoose.Schema.Types.Mixed, required: true },
  label: { type: String, default: "" },                 // browser / OS summary for the admin
  status: { type: String, enum: ["PENDING", "APPROVED", "REVOKED"], default: "PENDING" },
  firstSeenIp: { type: String, default: "" },
  lastSeenIp: { type: String, default: "" },
  firstSeenAt: { type: Date, default: Date.now },
  lastSeenAt: { type: Date, default: Date.now },
  approvedBy: { type: String, default: "" },
  approvedAt: { type: Date, default: null },
}, { _id: false });

const UserSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  displayName: { type: String, default: "" },
  role: { type: String, enum: ["ADMIN", "USER"], default: "USER" },
  status: { type: String, enum: ["PENDING", "ACTIVE", "DEACTIVATED", "DECLINED"], default: "PENDING", index: true },
  firebaseUid: { type: String, default: "" },
  devices: { type: [DeviceSchema], default: [] },
  lastLoginAt: { type: Date, default: null },
  lastLoginIp: { type: String, default: "" },
  statusChangedBy: { type: String, default: "" },
  statusChangedAt: { type: Date, default: null },
}, { timestamps: true });

module.exports = mongoose.model("User", UserSchema);
