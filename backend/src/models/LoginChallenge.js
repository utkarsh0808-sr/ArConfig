const mongoose = require("mongoose");

/**
 * One-time device challenge issued by /api/auth/firebase-login and consumed
 * by /api/auth/login. Expires automatically (TTL index).
 */
const LoginChallengeSchema = new mongoose.Schema({
  email: { type: String, required: true, index: true },
  nonce: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });

LoginChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("LoginChallenge", LoginChallengeSchema);
