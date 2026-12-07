/**
 * src/userService.js
 *
 * Application users, approval workflow and device approvals behind the
 * Admin dashboard.
 *
 * Bootstrap: emails listed in ADMIN_EMAILS (comma separated), or Firebase
 * users with the admin / arconfigAdmin custom claim, are created as
 * ACTIVE admins and their first device is approved automatically, so the
 * first admin can never be locked out. Everyone else starts PENDING.
 */

const User = require("./models/User");
const { AppError } = require("./errors");
const { writeAudit } = require("./auditService");
const { ownerIdFor, revokeSessionsForOwner } = require("./sessionStore");
const { setFirebaseDisabled } = require("./firebaseAdmin");

const USER_STATUSES = ["PENDING", "ACTIVE", "DEACTIVATED", "DECLINED"];
const DEVICE_STATUSES = ["APPROVED", "REVOKED"];

function adminEmails() {
  return String(process.env.ADMIN_EMAILS || "automations@arctrs.com").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
}

function deviceBindingEnabled() {
  return String(process.env.DEVICE_BINDING || "on").toLowerCase() !== "off";
}

function publicUser(user) {
  const value = user.toObject ? user.toObject() : user;
  return {
    id: String(value._id),
    email: value.email,
    displayName: value.displayName,
    role: value.role,
    status: value.status,
    lastLoginAt: value.lastLoginAt,
    lastLoginIp: value.lastLoginIp,
    statusChangedBy: value.statusChangedBy,
    statusChangedAt: value.statusChangedAt,
    createdAt: value.createdAt,
    devices: (value.devices || []).map(({ publicKeyJwk, ...device }) => device),
  };
}

/**
 * Creates the user on first Firebase sign-in. ADMIN_EMAILS and the existing
 * Firebase custom claims (admin / arconfigAdmin) make the user an ACTIVE
 * admin; everyone else starts PENDING until approved in the Admin dashboard.
 */
async function getOrRegisterUser(email, { uid = "", isAdminClaim = false } = {}) {
  const normalized = String(email).toLowerCase();
  const isBootstrapAdmin = adminEmails().includes(normalized) || isAdminClaim;
  let user = await User.findOne({ email: normalized });
  if (!user) {
    user = await User.create({
      email: normalized,
      firebaseUid: uid,
      role: isBootstrapAdmin ? "ADMIN" : "USER",
      status: isBootstrapAdmin ? "ACTIVE" : "PENDING",
    });
    await writeAudit({ ownerId: ownerIdFor(normalized), action: "USER_REGISTERED", metadata: { email: normalized, status: user.status } });
  } else {
    let changed = false;
    if (uid && user.firebaseUid !== uid) { user.firebaseUid = uid; changed = true; }
    // Bootstrap admins are promoted, but an admin who was explicitly
    // deactivated in the dashboard stays deactivated.
    if (isBootstrapAdmin && user.role !== "ADMIN") { user.role = "ADMIN"; changed = true; }
    if (isBootstrapAdmin && user.status === "PENDING") { user.status = "ACTIVE"; changed = true; }
    if (changed) await user.save();
  }
  return user;
}

function assertUserActive(user) {
  if (user.status === "ACTIVE") return;
  const messages = {
    PENDING: "Your access request is waiting for an administrator to approve it.",
    DECLINED: "Your access request was declined. Contact your ArConfig administrator.",
    DEACTIVATED: "Your ArConfig access has been deactivated. Contact your administrator.",
  };
  throw new AppError(user.status === "PENDING" ? "USER_PENDING_APPROVAL" : "USER_DEACTIVATED", messages[user.status] || "Access denied.");
}

/**
 * Registers the device on first sight and enforces approval.
 * Returns the device record when it is approved; otherwise throws.
 */
async function assertDeviceApproved(user, { deviceId, publicKeyJwk, label, ip }) {
  if (!deviceBindingEnabled()) return null;
  let device = user.devices.find((item) => item.deviceId === deviceId);
  const now = new Date();
  if (!device) {
    const autoApprove = user.role === "ADMIN" && !user.devices.some((item) => item.status === "APPROVED");
    user.devices.push({
      deviceId,
      publicKeyJwk,
      label: String(label || "").slice(0, 200),
      status: autoApprove ? "APPROVED" : "PENDING",
      firstSeenIp: ip,
      lastSeenIp: ip,
      firstSeenAt: now,
      lastSeenAt: now,
      approvedBy: autoApprove ? "bootstrap" : "",
      approvedAt: autoApprove ? now : null,
    });
    await user.save();
    device = user.devices.find((item) => item.deviceId === deviceId);
    await writeAudit({ ownerId: ownerIdFor(user.email), action: "DEVICE_REGISTERED", metadata: { email: user.email, deviceId, ip, status: device.status } });
  } else {
    device.lastSeenIp = ip;
    device.lastSeenAt = now;
    await user.save();
  }
  if (device.status === "APPROVED") return device;
  if (device.status === "REVOKED") throw new AppError("DEVICE_REVOKED", "This device has been blocked for your account. Contact your administrator.");
  throw new AppError("DEVICE_PENDING_APPROVAL", "This device is not approved yet. An administrator must approve it in ArConfig > Admin before you can sign in.");
}

async function recordLogin(user, ip) {
  user.lastLoginAt = new Date();
  user.lastLoginIp = ip;
  await user.save();
}

async function listUsers() {
  const users = await User.find({}).sort({ status: 1, email: 1 });
  return users.map(publicUser);
}

async function findUserOrThrow(userId) {
  if (!String(userId || "").match(/^[a-f\d]{24}$/i)) throw new AppError("MISSING_PARAMETER", "Invalid user id.");
  const user = await User.findById(userId);
  if (!user) throw new AppError("MISSING_PARAMETER", "User not found.");
  return user;
}

async function setUserStatus({ actor, userId, status }) {
  const next = String(status || "").toUpperCase();
  if (!USER_STATUSES.includes(next) || next === "PENDING") throw new AppError("MISSING_PARAMETER", "Status must be ACTIVE, DEACTIVATED or DECLINED.");
  const user = await findUserOrThrow(userId);
  if (user.email === actor.email && next !== "ACTIVE") throw new AppError("MISSING_PARAMETER", "You cannot deactivate your own account.");
  user.status = next;
  user.statusChangedBy = actor.email;
  user.statusChangedAt = new Date();
  await user.save();
  let revokedSessions = 0;
  if (next !== "ACTIVE") revokedSessions = await revokeSessionsForOwner(ownerIdFor(user.email));
  const firebase = await setFirebaseDisabled({ email: user.email, uid: user.firebaseUid }, next !== "ACTIVE")
    .catch((error) => ({ synced: false, reason: error.message }));
  await writeAudit({ ownerId: actor.ownerId, action: `USER_${next}`, metadata: { targetEmail: user.email, revokedSessions, firebaseSynced: firebase.synced } });
  return { user: publicUser(user), revokedSessions, firebase };
}

async function setUserRole({ actor, userId, role }) {
  const next = String(role || "").toUpperCase();
  if (!["ADMIN", "USER"].includes(next)) throw new AppError("MISSING_PARAMETER", "Role must be ADMIN or USER.");
  const user = await findUserOrThrow(userId);
  if (user.email === actor.email && next !== "ADMIN") throw new AppError("MISSING_PARAMETER", "You cannot remove your own admin role.");
  user.role = next;
  await user.save();
  await writeAudit({ ownerId: actor.ownerId, action: "USER_ROLE_CHANGED", metadata: { targetEmail: user.email, role: next } });
  return publicUser(user);
}

async function setDeviceStatus({ actor, userId, deviceId, status }) {
  const next = String(status || "").toUpperCase();
  if (!DEVICE_STATUSES.includes(next)) throw new AppError("MISSING_PARAMETER", "Device status must be APPROVED or REVOKED.");
  const user = await findUserOrThrow(userId);
  const device = user.devices.find((item) => item.deviceId === deviceId);
  if (!device) throw new AppError("MISSING_PARAMETER", "Device not found for this user.");
  device.status = next;
  device.approvedBy = actor.email;
  device.approvedAt = new Date();
  await user.save();
  let revokedSessions = 0;
  if (next === "REVOKED") revokedSessions = await revokeSessionsForOwner(ownerIdFor(user.email), { deviceId });
  await writeAudit({ ownerId: actor.ownerId, action: `DEVICE_${next}`, metadata: { targetEmail: user.email, deviceId, revokedSessions } });
  return publicUser(user);
}

module.exports = {
  assertDeviceApproved,
  assertUserActive,
  deviceBindingEnabled,
  getOrRegisterUser,
  listUsers,
  publicUser,
  recordLogin,
  setDeviceStatus,
  setUserRole,
  setUserStatus,
};
