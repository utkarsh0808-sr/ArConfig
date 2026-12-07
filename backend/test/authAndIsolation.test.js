const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");


const { app } = require("../server");
const { verifyDeviceProof, deviceIdFor, SIGNATURE_PREFIX } = require("../src/deviceService");
const { ownerIdFor } = require("../src/sessionStore");
const { isProtectedHost } = require("../src/migrationService");
const { getConfigurationItem } = require("../src/configurationRegistry");
const { getProgress, startProgress } = require("../src/extractionProgress");

async function withServer(fn) {
  const server = app.listen(0);
  try {
    await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

test("protected API routes reject requests without a session (no .env fallback)", async () => {
  await withServer(async (base) => {
    const calls = [
      ["POST", "/api/extraction/run"],
      ["POST", "/api/extraction/complete-setup"],
      ["GET", "/api/extraction/history"],
      ["GET", "/api/extraction/progress/abcdefgh123"],
      ["POST", "/api/extraction/cancel/abcdefgh123"],
      ["POST", "/api/setup/offerings"],
      ["POST", "/api/comparison/run"],
      ["GET", "/api/migration/sources"],
      ["GET", "/api/migration/progress/abc"],
      ["GET", "/api/environments"],
      ["GET", "/api/reports/x.xlsx"],
      ["GET", "/api/admin/users"],
      ["GET", "/api/migration/jobs/abc"],
      ["POST", "/api/migration/validate"],
      ["POST", "/api/migration/plans/abc/execute"],
      ["POST", "/api/auth/test"],
    ];
    for (const [method, path] of calls) {
      const response = await fetch(`${base}${path}`, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? JSON.stringify({ fusionCredentials: { baseUrl: "https://x", username: "a", password: "b" } }) : undefined });
      assert.equal(response.status, 401, `${method} ${path} should be 401`);
    }
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
  });
});



test("identity comes from the verified email, not the Oracle username", () => {
  assert.equal(ownerIdFor("A@arctrs.com"), ownerIdFor("a@arctrs.com"));
  assert.notEqual(ownerIdFor("a@arctrs.com"), ownerIdFor("b@arctrs.com"));
});

test("device proof: valid WebCrypto signature passes, tampering fails", async () => {
  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
  const challenge = "challenge-123";
  const sig = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(`${SIGNATURE_PREFIX}${challenge}`))).toString("base64url");
  const publicKeyJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };

  const result = verifyDeviceProof({ publicKeyJwk, signature: sig, challenge });
  assert.equal(result.deviceId, deviceIdFor(publicKeyJwk));
  assert.throws(() => verifyDeviceProof({ publicKeyJwk, signature: sig, challenge: "other" }), /device identity/);
  assert.throws(() => verifyDeviceProof({ publicKeyJwk: { ...publicKeyJwk, d: "secret" }, signature: sig, challenge }), /private key/);
});

test("protected Oracle hosts block migration regardless of label", () => {
  process.env.PROTECTED_FUSION_HOSTS = "fa-prod.oraclecloud.com,.prodclient.com";
  assert.equal(isProtectedHost("https://fa-prod.oraclecloud.com"), true);
  assert.equal(isProtectedHost("https://erp.prodclient.com"), true);
  assert.equal(isProtectedHost("https://fa-test.oraclecloud.com"), false);
  delete process.env.PROTECTED_FUSION_HOSTS;
});

test("comparison ignores Oracle internal IDs and keys locators by locator", () => {
  const locators = getConfigurationItem({ name: "Configure Subinventories" }, { dataset: "Locators" }, ["Organization Code", "Subinventory Code", "Locator Value", "InventoryLocationId", "OrganizationId"]);
  assert.deepEqual(locators.comparisonKeys, ["Organization Code", "Subinventory Code", "Locator Value"]);
  assert.ok(locators.ignoredFields.includes("InventoryLocationId"));
  const orgs = getConfigurationItem({ name: "Manage Inventory Organizations" }, { dataset: "InventoryOrganizations" }, ["Organization", "Picking Rule", "Organization API: OrganizationId", "Organization API: LegalEntityName"]);
  assert.ok(orgs.ignoredFields.includes("Organization API: OrganizationId"));
  assert.ok(orgs.ignoredFields.includes("Picking Rule"));
  assert.ok(!orgs.ignoredFields.includes("Organization API: LegalEntityName"));
});

test("extraction progress is visible only to its owner", () => {
  const id = startProgress("progress_owner_test", { ownerId: "owner-a", totalTasks: 1 });
  assert.ok(getProgress(id, "owner-a"));
  assert.equal(getProgress(id, "owner-b"), null);
  assert.equal(getProgress(id, "owner-a").ownerId, undefined);
});

test("translation datasets include Language in the comparison key (Line Types fix)", () => {
  const lineTypes = getConfigurationItem({ name: "Manage Purchasing Line Types" }, { dataset: "PO_LINE_TYPE_TRANSLATION" }, ["Line Type Code", "Created By", "Description", "Language", "Last Updated By", "Line Type", "Source Lang"]);
  assert.deepEqual(lineTypes.comparisonKeys, ["Line Type Code", "Language"]);
  const base = getConfigurationItem({ name: "Manage Purchasing Line Types" }, { dataset: "PO_LINE_TYPE" }, ["Line Type Code", "Attribute1"]);
  assert.deepEqual(base.comparisonKeys, ["Line Type Code"]);
  const lookups = getConfigurationItem({ name: "Manage Supplier Lookups" }, { dataset: "FND_LOOKUP_VALUES_TL" }, ["Lookup Type", "Lookup Code", "Meaning", "Language", "Source Lang"]);
  assert.ok(lookups.comparisonKeys.includes("Language"));
});
