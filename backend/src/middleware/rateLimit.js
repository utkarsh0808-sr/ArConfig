/**
 * src/middleware/rateLimit.js
 *
 * Small fixed-window limiter for the public auth endpoints (OTP request,
 * OTP verify, login). Keyed by client IP + route (+ email when present).
 *
 * In-memory, so limits are per app instance. When running more than one
 * instance, swap the Map for Redis or a Mongo collection with a TTL index.
 */

const { AppError, errorResponse } = require("../errors");

const buckets = new Map();

function rateLimit({ windowMs, max, name }) {
  return (req, res, next) => {
    const now = Date.now();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const key = `${name}|${req.ip}|${email}`;
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.setHeader("Retry-After", Math.ceil((bucket.resetAt - now) / 1000));
      const response = errorResponse(new AppError("RATE_LIMITED", "Too many attempts. Please wait and try again."));
      return res.status(response.status).json(response.body);
    }
    return next();
  };
}

// Periodic sweep so the map does not grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(key);
}, 60 * 1000).unref();

module.exports = { rateLimit };
