/**
 * src/deviceService.js
 *
 * Device binding ("one user, approved laptop only").
 *
 * Why not IP address: a laptop's public IP changes between office WiFi, home,
 * hotspot and VPN, many laptops in one office share the same public IP, and a
 * browser cannot read a MAC address. IP is therefore logged, not enforced.
 *
 * How it works:
 * 1. The browser creates a non-extractable ECDSA P-256 key pair once
 *    (frontend/src/deviceKey.js) and keeps it in IndexedDB. The private key
 *    cannot be copied out of that browser profile.
 * 2. After OTP verification the server issues a one-time challenge.
 * 3. At login the browser signs "arconfig-login:<challenge>" and sends the
 *    signature plus its public key.
 * 4. The server verifies the signature. The device id is the RFC 7638
 *    thumbprint of the public key. Unknown devices are registered as PENDING
 *    and must be approved by an admin before that device can sign in.
 */

const crypto = require("crypto");
const { AppError } = require("./errors");

const SIGNATURE_PREFIX = "arconfig-login:";
const B64URL = /^[A-Za-z0-9_-]+$/;

function assertPublicKeyJwk(jwk) {
  if (!jwk || typeof jwk !== "object") throw new AppError("DEVICE_PROOF_INVALID", "Device key is missing.");
  const { kty, crv, x, y } = jwk;
  if (kty !== "EC" || crv !== "P-256" || !B64URL.test(String(x || "")) || !B64URL.test(String(y || ""))) {
    throw new AppError("DEVICE_PROOF_INVALID", "Device key must be an EC P-256 public key.");
  }
  if (jwk.d) throw new AppError("DEVICE_PROOF_INVALID", "A private key must never be sent to the server.");
  return { kty, crv, x, y };
}

/** RFC 7638 JWK thumbprint (members in lexicographic order). */
function deviceIdFor(jwk) {
  const { crv, kty, x, y } = assertPublicKeyJwk(jwk);
  return crypto.createHash("sha256").update(JSON.stringify({ crv, kty, x, y })).digest("base64url");
}

/**
 * Verifies the browser's signature over the issued challenge.
 * WebCrypto ECDSA signatures use IEEE P1363 (r||s) encoding.
 */
function verifyDeviceProof({ publicKeyJwk, signature, challenge }) {
  const jwk = assertPublicKeyJwk(publicKeyJwk);
  if (!challenge) throw new AppError("DEVICE_PROOF_INVALID", "No device challenge was issued. Verify your email again.");
  if (!B64URL.test(String(signature || ""))) throw new AppError("DEVICE_PROOF_INVALID", "Device signature is missing.");
  let valid = false;
  try {
    const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
    valid = crypto.verify(
      "sha256",
      Buffer.from(`${SIGNATURE_PREFIX}${challenge}`, "utf8"),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url")
    );
  } catch {
    valid = false;
  }
  if (!valid) throw new AppError("DEVICE_PROOF_INVALID", "This browser could not prove its device identity.");
  return { deviceId: deviceIdFor(jwk), publicKeyJwk: jwk };
}

/**
 * Returns the client IP. Only trustworthy when Express "trust proxy" is set to
 * the real number of proxies in front of the app (TRUST_PROXY env), otherwise
 * X-Forwarded-For can be spoofed by the caller.
 */
function clientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
}

/** Optional IP allowlist: ALLOWED_IP_PREFIXES="203.0.113.,198.51.100.24" */
function assertIpAllowed(ip) {
  const prefixes = String(process.env.ALLOWED_IP_PREFIXES || "").split(",").map((v) => v.trim()).filter(Boolean);
  if (!prefixes.length) return;
  if (!prefixes.some((prefix) => ip.startsWith(prefix))) {
    throw new AppError("IP_NOT_ALLOWED", "Sign-in is not allowed from this network.");
  }
}

module.exports = { SIGNATURE_PREFIX, assertIpAllowed, clientIp, deviceIdFor, verifyDeviceProof };
