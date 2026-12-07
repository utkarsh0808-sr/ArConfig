/**
 * src/middleware/requireSession.js
 *
 * Every /api route except health and the public auth steps goes through this.
 * It replaces the old behaviour where routes silently fell back to the Fusion
 * credentials in .env when no session was present.
 *
 * On each request it also re-checks the user's status and device approval, so
 * Deactivate / Revoke in the Admin dashboard take effect immediately.
 */

const User = require("../models/User");
const { bearerToken, loadSession } = require("../sessionStore");
const { deviceBindingEnabled } = require("../userService");
const { errorResponse, AppError } = require("../errors");

function reject(res, error) {
  const response = errorResponse(error);
  return res.status(response.status).json(response.body);
}

async function requireSession(req, res, next) {
  try {
    const session = await loadSession(bearerToken(req));
    if (!session) return reject(res, new AppError("AUTHENTICATION_FAILED", "Sign in again to continue."));
    const user = await User.findOne({ email: session.verifiedEmail });
    if (!user || user.status !== "ACTIVE") {
      return reject(res, new AppError("USER_DEACTIVATED", "Your ArConfig access is not active."));
    }
    if (deviceBindingEnabled() && session.deviceId) {
      const device = user.devices.find((item) => item.deviceId === session.deviceId);
      if (!device || device.status !== "APPROVED") {
        return reject(res, new AppError("DEVICE_REVOKED", "This device is no longer approved for your account."));
      }
    }
    req.arcSession = session;
    req.arcUser = user;
    return next();
  } catch (error) {
    return reject(res, error);
  }
}

function requireAdmin(req, res, next) {
  if (req.arcUser?.role !== "ADMIN") {
    return reject(res, new AppError("ADMIN_REQUIRED", "Administrator access is required."));
  }
  return next();
}

module.exports = { requireAdmin, requireSession };
