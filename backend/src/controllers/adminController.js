/**
 * src/controllers/adminController.js
 *
 * Admin dashboard API: approve / decline / activate / deactivate users and
 * approve / revoke their devices, without opening the Firebase console.
 */

const AuditLog = require("../models/AuditLog");
const { errorResponse } = require("../errors");
const { listUsers, setDeviceStatus, setUserRole, setUserStatus } = require("../userService");

function actor(req) {
  return { email: req.arcUser.email, ownerId: req.arcSession.ownerId };
}

function handle(fn) {
  return async (req, res) => {
    try {
      return await fn(req, res);
    } catch (error) {
      const response = errorResponse(error);
      return res.status(response.status).json(response.body);
    }
  };
}

const users = handle(async (req, res) => res.json({ users: await listUsers() }));

const updateStatus = handle(async (req, res) => {
  const result = await setUserStatus({ actor: actor(req), userId: req.params.id, status: req.body?.status });
  return res.json(result);
});

const updateRole = handle(async (req, res) => {
  const user = await setUserRole({ actor: actor(req), userId: req.params.id, role: req.body?.role });
  return res.json({ user });
});

const updateDevice = handle(async (req, res) => {
  const user = await setDeviceStatus({ actor: actor(req), userId: req.params.id, deviceId: req.params.deviceId, status: req.body?.status });
  return res.json({ user });
});

const audit = handle(async (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  const entries = await AuditLog.find({}).sort({ createdAt: -1 }).limit(limit);
  return res.json({ entries });
});

module.exports = { audit, updateDevice, updateRole, updateStatus, users };
