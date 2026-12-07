// const express = require("express");
// const router = express.Router();
// const { confirmOtp, login, requestOtp, testSession } = require("../controllers/authController");

// router.post("/request-otp", requestOtp);
// router.post("/verify-otp", confirmOtp);
// router.post("/login", login);
// router.post("/test", testSession);

// module.exports = router;
const express = require("express");
const router = express.Router();
const { confirmOtp, firebaseLogin, login, logout, me, requestOtp, testSession } = require("../controllers/authController");
const { requireSession } = require("../middleware/requireSession");
const { rateLimit } = require("../middleware/rateLimit");

// Unchanged public endpoints (now rate limited per IP).
router.post("/request-otp", rateLimit({ name: "otp-request", windowMs: 15 * 60 * 1000, max: 5 }), requestOtp);
router.post("/verify-otp", rateLimit({ name: "otp-verify", windowMs: 15 * 60 * 1000, max: 10 }), confirmOtp);
router.post("/firebase-login", rateLimit({ name: "firebase-login", windowMs: 15 * 60 * 1000, max: 20 }), firebaseLogin);
router.post("/login", rateLimit({ name: "login", windowMs: 15 * 60 * 1000, max: 10 }), login);

// Require a signed-in session.
router.post("/test", requireSession, testSession);
router.get("/me", requireSession, me);
router.post("/logout", requireSession, logout);

module.exports = router;
