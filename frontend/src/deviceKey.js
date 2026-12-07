/**
 * deviceKey.js
 *
 * Creates (once) and keeps a non-extractable ECDSA P-256 key pair for this
 * browser in IndexedDB. The private key never leaves the browser and cannot
 * be exported, so the device identity cannot be copied to another laptop.
 * At login we sign the server's one-time challenge with it.
 *
 * Note: clearing site data / using a different browser profile creates a new
 * device, which an admin must approve again. That is intended.
 */

const DB_NAME = "arconfig-device";
const STORE = "keys";
const KEY_ID = "device-key-v1";
const SIGNATURE_PREFIX = "arconfig-login:";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idb(mode, action) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const request = action(tx.objectStore(STORE));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }));
}

function toBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function getOrCreateKeyPair() {
  if (!window.crypto?.subtle || !window.indexedDB) {
    throw new Error("This browser does not support secure device keys. Use a current version of Chrome, Edge, Firefox or Safari over HTTPS.");
  }
  const existing = await idb("readonly", (store) => store.get(KEY_ID));
  if (existing?.privateKey && existing?.publicKey) return existing;
  const pair = await window.crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false, // private key is NOT extractable
    ["sign", "verify"]
  );
  await idb("readwrite", (store) => store.put({ privateKey: pair.privateKey, publicKey: pair.publicKey }, KEY_ID));
  return pair;
}

function deviceLabel() {
  const ua = navigator.userAgent || "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Unknown OS";
  return `${browser} on ${os}`;
}

/** Returns the device proof to send with /api/auth/login. */
export async function createDeviceProof(challenge) {
  const pair = await getOrCreateKeyPair();
  const jwk = await window.crypto.subtle.exportKey("jwk", pair.publicKey);
  const signature = await window.crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    pair.privateKey,
    new TextEncoder().encode(`${SIGNATURE_PREFIX}${challenge}`)
  );
  return {
    publicKeyJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    signature: toBase64Url(signature),
    label: deviceLabel(),
  };
}
