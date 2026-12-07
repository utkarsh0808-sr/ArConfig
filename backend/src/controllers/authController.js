// const { buildClient, verifyAuth } = require("../auth");
// const { applyFusionCredentials, loadConfig } = require("../config");
// const { createSession, getSession } = require("../sessionStore");
// const { writeAudit } = require("../auditService");
// const { errorResponse } = require("../errors");
// const { sendOtp, verifyOtp } = require("../otpService");
// const { httpUrl } = require("../validation");

// async function requestOtp(req, res) {
//   try {
//     const result = await sendOtp(req.body?.email);
//     return res.json({ message: "OTP sent to your email.", ...result });
//   } catch (error) {
//     const response = errorResponse(error);
//     return res.status(response.status).json(response.body);
//   }
// }

// async function confirmOtp(req, res) {
//   try {
//     const result = verifyOtp(req.body?.email, req.body?.otp);
//     return res.json({ message: "Email verified.", ...result });
//   } catch (error) {
//     const response = errorResponse(error);
//     return res.status(response.status).json(response.body);
//   }
// }

// async function login(req, res) {
//   let cfg;
//   try {
//     cfg = applyFusionCredentials(loadConfig(), req.body);
//     cfg.baseUrl = httpUrl(cfg.baseUrl, "Oracle Fusion URL");
//   } catch (error) {
//     return res.status(error.status || 400).json({ error: error.message, code: error.code || "INVALID_CONNECTION" });
//   }

//   if (cfg.missing.length > 0) {
//     return res.status(400).json({
//       error: `Missing required Fusion credentials: ${cfg.missing.join(", ")}`,
//     });
//   }

//   try {
//     const client = buildClient(cfg);
//     const authResult = await verifyAuth(client, cfg);

//     if (!authResult.ok) {
//       await writeAudit({ action: "CONNECTION_LOGIN", status: "FAILED", metadata: { baseUrl: cfg.baseUrl, username: cfg.username, httpStatus: authResult.status } });
//       return res.status(authResult.status === 403 ? 403 : 401).json({
//         error: authResult.message || "Authentication with Oracle Fusion failed. Check credentials.",
//         status: authResult.status,
//       });
//     }

//     const session = createSession(cfg);
//     await writeAudit({ ownerId: session.ownerId, action: "CONNECTION_LOGIN", metadata: { baseUrl: cfg.baseUrl, username: cfg.username } });
//     return res.status(200).json({
//       message: "Login successful",
//       sessionToken: session.token,
//       expiresAt: session.expiresAt,
//       fusion: {
//         baseUrl: cfg.baseUrl,
//         username: cfg.username,
//       },
//     });
//   } catch (err) {
//     await writeAudit({ action: "CONNECTION_LOGIN", status: "FAILED", metadata: { baseUrl: cfg.baseUrl, username: cfg.username, message: err.message } });
//     return res.status(500).json({ error: err.message });
//   }
// }

// async function testSession(req, res) {
//   const session = getSession(req);
//   if (!session) return res.status(401).json({ error: "Sign in again to test this connection.", code: "AUTHENTICATION_FAILED" });
//   try {
//     const authResult = await verifyAuth(buildClient(session.cfg), session.cfg);
//     return res.status(authResult.ok ? 200 : authResult.status || 502).json({ ok: authResult.ok, error: authResult.message });
//   } catch (error) {
//     return res.status(502).json({ error: error.message, code: "CONNECTION_FAILED" });
//   }
// }

// module.exports = { confirmOtp, login, requestOtp, testSession };
















/**
 * Sign-in flow (Firebase identity + Oracle credentials + approved device).
 * The email-OTP endpoints (requestOtp / confirmOtp) are kept unchanged.
 *
 *   1. Browser signs in with Firebase.
 *   2. POST /api/auth/firebase-login { firebaseIdToken }
 *        -> verifies the token, registers the user on first sign-in, returns
 *           the user and (when ACTIVE) a one-time deviceChallenge.
 *   3. POST /api/auth/login { firebaseIdToken, baseUrl, username, password, device }
 *        -> user ACTIVE -> device proof + device APPROVED -> Oracle credentials
 *           -> Oracle access check -> session.
 */
const crypto = require("crypto");
const { buildClient, verifyAuth } = require("../auth");
const { applyFusionCredentials, loadConfig } = require("../config");
const { bearerToken, createSession, destroySession, getSession, ownerIdFor } = require("../sessionStore");
const { writeAudit } = require("../auditService");
const { AppError, errorResponse } = require("../errors");
const { httpUrl } = require("../validation");
const { sendOtp, verifyOtp } = require("../otpService");
const { verifyFirebaseIdentity } = require("../firebaseAdmin");
const LoginChallenge = require("../models/LoginChallenge");
const { assertIpAllowed, clientIp, verifyDeviceProof } = require("../deviceService");
const { assertDeviceApproved, assertUserActive, deviceBindingEnabled, getOrRegisterUser, publicUser, recordLogin } = require("../userService");
const { checkOracleAccess } = require("../accessCheck");


async function requestOtp(req, res) {
  try {
    const result = await sendOtp(req.body?.email);
    return res.json({ message: "OTP sent to your email.", ...result });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

async function confirmOtp(req, res) {
  try {
    const result = verifyOtp(req.body?.email, req.body?.otp);
    return res.json({ message: "Email verified.", ...result });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}


const CHALLENGE_TTL_MS = 10 * 60 * 1000;

function sendError(res, error) {
  if (error.status && ["FIREBASE_AUTH_FAILED", "FIREBASE_NOT_CONFIGURED", "EMAIL_NOT_VERIFIED", "INVALID_EMAIL_DOMAIN"].includes(error.code)) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  const response = errorResponse(error);
  return res.status(response.status).json(response.body);
}

async function issueChallenge(email) {
  const nonce = crypto.randomBytes(32).toString("base64url");
  await LoginChallenge.create({ email, nonce, expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) });
  return nonce;
}

/** Single use: the challenge is deleted as it is read. */
async function consumeChallenge(email, nonce) {
  if (!nonce) return null;
  const record = await LoginChallenge.findOneAndDelete({ email, nonce: String(nonce) });
  if (!record || record.expiresAt <= new Date()) return null;
  return record.nonce;
}

async function firebaseLogin(req, res) {
  try {
    const identity = await verifyFirebaseIdentity(req.body?.firebaseIdToken);
    const user = await getOrRegisterUser(identity.email, identity);
    assertUserActive(user);
    const deviceChallenge = deviceBindingEnabled() ? await issueChallenge(identity.email) : "";
    return res.status(200).json({ ok: true, user: publicUser(user), deviceChallenge });
  } catch (error) {
    return sendError(res, error);
  }
}

async function login(req, res) {
  const ip = clientIp(req);
  let email = "";
  try {
    const identity = await verifyFirebaseIdentity(req.body?.firebaseIdToken);
    email = identity.email;
    const user = await getOrRegisterUser(email, identity);
    assertUserActive(user);

    let deviceId = "";
    if (deviceBindingEnabled()) {
      const challenge = await consumeChallenge(email, req.body?.device?.challenge);
      if (!challenge) throw new AppError("DEVICE_PROOF_INVALID", "The device challenge expired. Sign in again.");
      const proof = verifyDeviceProof({
        publicKeyJwk: req.body?.device?.publicKeyJwk,
        signature: req.body?.device?.signature,
        challenge,
      });
      await assertDeviceApproved(user, { ...proof, label: req.body?.device?.label, ip });
      deviceId = proof.deviceId;
    }
    assertIpAllowed(ip);

    // Oracle credentials come only from the request body, never from .env.
    const cfg = applyFusionCredentials({ ...loadConfig(), baseUrl: "", username: "", password: "" }, {
      baseUrl: req.body?.baseUrl,
      username: req.body?.username,
      password: req.body?.password,
    });
    cfg.baseUrl = httpUrl(cfg.baseUrl, "Oracle Fusion URL");
    if (cfg.missing.length) throw new AppError("MISSING_PARAMETER", `Missing required Fusion credentials: ${cfg.missing.join(", ")}`);

    const client = buildClient(cfg);
    const authResult = await verifyAuth(client, cfg);
    if (!authResult.ok) {
      await writeAudit({ ownerId: ownerIdFor(email), action: "CONNECTION_LOGIN", status: "FAILED", metadata: { email, baseUrl: cfg.baseUrl, username: cfg.username, httpStatus: authResult.status, ip } });
      return res.status(authResult.status === 403 ? 403 : 401).json({ error: authResult.message || "Oracle Fusion rejected these credentials.", code: "AUTHENTICATION_FAILED" });
    }

    const access = await checkOracleAccess(client);
    const session = await createSession({ cfg, email, deviceId, ip });
    await recordLogin(user, ip);
    await writeAudit({ ownerId: session.ownerId, action: "CONNECTION_LOGIN", metadata: { email, baseUrl: cfg.baseUrl, username: cfg.username, deviceId, ip, access: { canBrowse: access.canBrowse, canExport: access.canExport, canImport: access.canImport } } });

    return res.status(200).json({
      message: "Login successful",
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      user: publicUser(user),
      access,
      fusion: { baseUrl: cfg.baseUrl, username: cfg.username },
    });
  } catch (error) {
    if (email) await writeAudit({ ownerId: ownerIdFor(email), action: "CONNECTION_LOGIN", status: "FAILED", metadata: { email, ip, code: error.code, message: error.message } });
    return sendError(res, error);
  }
}

async function testSession(req, res) {
  const session = getSession(req);
  try {
    const client = buildClient(session.cfg);
    const authResult = await verifyAuth(client, session.cfg);
    const access = authResult.ok ? await checkOracleAccess(client) : null;
    return res.status(authResult.ok ? 200 : authResult.status || 502).json({ ok: authResult.ok, error: authResult.message, access });
  } catch (error) {
    return res.status(502).json({ error: error.message, code: "CONNECTION_FAILED" });
  }
}

async function me(req, res) {
  return res.json({ user: publicUser(req.arcUser), fusion: { baseUrl: req.arcSession.cfg.baseUrl, username: req.arcSession.cfg.username } });
}

async function logout(req, res) {
  await destroySession(bearerToken(req)).catch(() => {});
  return res.status(204).end();
}

module.exports = { confirmOtp, firebaseLogin, login, logout, me, requestOtp, testSession };
