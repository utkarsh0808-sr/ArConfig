const admin = require("firebase-admin");

let initialized = false;
function getFirebaseAdmin() {
  if (initialized) return admin;
  if (!admin.apps.length) {
    const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    if (rawServiceAccount) {
      let serviceAccount;
      try { serviceAccount = JSON.parse(rawServiceAccount); }
      catch { throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON must contain valid JSON."); }
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount), projectId: projectId || serviceAccount.project_id });
    } else {
      admin.initializeApp({ credential: admin.credential.applicationDefault(), ...(projectId ? { projectId } : {}) });
    }
  }
  initialized = true;
  return admin;
}

async function verifyApprovedFirebaseUser(idToken) {
  if (!idToken || typeof idToken !== "string") {
    const error = new Error("Sign in with your approved ArConfig account first."); error.status = 401; throw error;
  }
  let firebaseAdmin;
  try { firebaseAdmin = getFirebaseAdmin(); }
  catch (cause) {
    const error = new Error(`Firebase Admin is not configured on the server: ${cause.message}`);
    error.status = 500; error.cause = cause; throw error;
  }
  let decoded;
  try { decoded = await firebaseAdmin.auth().verifyIdToken(idToken, true); }
catch (cause) {
  console.error("[Firebase token verification failed]", {
    code: cause.code,
    message: cause.message,
  });

  const error = new Error(
    "Your Firebase session is invalid or expired. Please sign in again."
  );
  error.status = 401;
  error.cause = cause;
  throw error;
}
  const email = String(decoded.email || "").trim().toLowerCase();
  if (!email || decoded.email_verified !== true) {
    const error = new Error("Verify your email address before accessing ArConfig."); error.status = 403; throw error;
  }
  const approvedEmails = String(process.env.ADMIN_EMAILS || "automations@arctrs.com")
    .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const isAdminClaim = decoded.admin === true || decoded.arconfigAdmin === true;
  if (!isAdminClaim && !approvedEmails.includes(email)) {
    const error = new Error("Access denied. Your account has not been approved by an ArConfig administrator."); error.status = 403; throw error;
  }
  return { uid: decoded.uid, email };
}

// ---------------------------------------------------------------------------
// Added for the Admin dashboard. verifyApprovedFirebaseUser above is kept
// unchanged. The new sign-in flow uses verifyFirebaseIdentity (who the person
// is) + the User record (whether an admin approved them).
// ---------------------------------------------------------------------------
const logger = require("./logger");

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  return error;
}

function allowedDomains() {
  return String(process.env.ALLOWED_EMAIL_DOMAINS || "")
    .split(",").map((value) => value.trim().toLowerCase().replace(/^@/, "")).filter(Boolean);
}

/**
 * Verifies the Firebase ID token (checkRevoked = true) and returns the
 * identity. Optional ALLOWED_EMAIL_DOMAINS restricts which domains may sign in.
 */
async function verifyFirebaseIdentity(idToken) {
  if (!idToken || typeof idToken !== "string") {
    throw httpError(401, "Sign in with your ArConfig account first.", "FIREBASE_AUTH_FAILED");
  }
  let firebaseAdmin;
  try {
    firebaseAdmin = getFirebaseAdmin();
  } catch (cause) {
    throw httpError(500, `Firebase Admin is not configured on the server: ${cause.message}`, "FIREBASE_NOT_CONFIGURED");
  }
  let decoded;
  try {
    decoded = await firebaseAdmin.auth().verifyIdToken(idToken, true);
  } catch (cause) {
    logger.error(`Firebase token verification failed: ${cause.code || ""} ${cause.message}`);
    throw httpError(401, "Your Firebase session is invalid or expired. Please sign in again.", "FIREBASE_AUTH_FAILED");
  }
  const email = String(decoded.email || "").trim().toLowerCase();
  if (!email || decoded.email_verified !== true) {
    throw httpError(403, "Verify your email address before accessing ArConfig.", "EMAIL_NOT_VERIFIED");
  }
  const domains = allowedDomains();
  if (domains.length && !domains.includes(email.split("@").pop())) {
    throw httpError(403, `Only ${domains.map((d) => `@${d}`).join(", ")} accounts can use ArConfig.`, "INVALID_EMAIL_DOMAIN");
  }
  return {
    uid: decoded.uid,
    email,
    isAdminClaim: decoded.admin === true || decoded.arconfigAdmin === true,
  };
}

/**
 * Disables / re-enables the user in Firebase. Disabling also revokes refresh
 * tokens so any open Firebase session ends immediately.
 */
async function setFirebaseDisabled({ email, uid }, disabled) {
  let firebaseAdmin;
  try {
    firebaseAdmin = getFirebaseAdmin();
  } catch (error) {
    return { synced: false, reason: error.message };
  }
  let resolvedUid = uid;
  if (!resolvedUid) {
    try {
      resolvedUid = (await firebaseAdmin.auth().getUserByEmail(email)).uid;
    } catch (error) {
      if (error.code === "auth/user-not-found") return { synced: false, reason: "No Firebase user for this email" };
      throw error;
    }
  }
  await firebaseAdmin.auth().updateUser(resolvedUid, { disabled });
  if (disabled) await firebaseAdmin.auth().revokeRefreshTokens(resolvedUid);
  logger.info(`Firebase user ${email} ${disabled ? "disabled" : "enabled"}`);
  return { synced: true, uid: resolvedUid };
}

module.exports = { getFirebaseAdmin, setFirebaseDisabled, verifyApprovedFirebaseUser, verifyFirebaseIdentity };
