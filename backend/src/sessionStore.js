/**
 * src/sessionStore.js
 *
 * MongoDB-backed API sessions (previously an in-memory Map).
 *
 * - Identity (ownerId) is derived from the OTP-verified email address, NOT the
 *   Oracle username. Two clients who both use "INTEGRATION.USER" on different
 *   Oracle pods no longer share environments, history or reports.
 * - The Oracle connection config is encrypted at rest with the credential vault.
 * - Only a SHA-256 hash of the bearer token is stored.
 * - Sessions survive restarts and work across several app instances.
 *
 * Controllers keep calling getSession(req) synchronously: the requireSession
 * middleware loads the session once per request and attaches it to req.
 */

const crypto = require("crypto");
const Session = require("./models/Session");
const { decryptSecret, encryptSecret } = require("./credentialVault");

const SESSION_TTL_MS = Number(process.env.SESSION_TTL_HOURS || 8) * 60 * 60 * 1000;

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function ownerIdFor(email) {
  return crypto.createHash("sha256").update(String(email || "").trim().toLowerCase()).digest("hex");
}

function bearerToken(req) {
  const header = String(req.headers?.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

async function createSession({ cfg, email, deviceId = "", ip = "" }) {
  if (!email) throw new Error("A verified email is required to create a session.");
  const token = crypto.randomBytes(32).toString("base64url");
  const ownerId = ownerIdFor(email);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await Session.create({
    tokenHash: hashToken(token),
    ownerId,
    email: String(email).toLowerCase(),
    deviceId,
    ip,
    encryptedCfg: encryptSecret(JSON.stringify({ ...cfg, missing: [] })),
    expiresAt,
  });
  return { token, ownerId, expiresAt };
}

async function loadSession(token) {
  if (!token) return null;
  const record = await Session.findOne({ tokenHash: hashToken(token) });
  if (!record) return null;
  if (record.expiresAt <= new Date()) {
    await Session.deleteOne({ _id: record._id }).catch(() => {});
    return null;
  }
  return {
    id: record.id,
    ownerId: record.ownerId,
    verifiedEmail: record.email,
    deviceId: record.deviceId,
    cfg: JSON.parse(decryptSecret(record.encryptedCfg)),
    expiresAt: record.expiresAt,
  };
}

/** Synchronous accessor used by controllers (populated by requireSession). */
function getSession(req) {
  return req?.arcSession || null;
}

async function destroySession(token) {
  if (!token) return;
  await Session.deleteOne({ tokenHash: hashToken(token) });
}

/** Ends every live session for a user (used by Deactivate / device revoke). */
async function revokeSessionsForOwner(ownerId, { deviceId } = {}) {
  const query = { ownerId };
  if (deviceId) query.deviceId = deviceId;
  const result = await Session.deleteMany(query);
  return result.deletedCount || 0;
}

module.exports = {
  bearerToken,
  createSession,
  destroySession,
  getSession,
  hashToken,
  loadSession,
  ownerIdFor,
  revokeSessionsForOwner,
};
