const test = require("node:test");
const assert = require("node:assert/strict");
const { getConfigurationItem } = require("../src/configurationRegistry");
const { normalizeExtraction, resolveKeyMap } = require("../src/normalizationService");
const { compareConfigurations } = require("../src/comparisonEngine");
const { duplicateKeyBlockingErrors } = require("../src/migrationService");

// Column layout of the real Manage Purchasing Account Rules export
// (XLA_ADR_RULE), which produced "SOURCE contains 12 records for comparison
// key ...::XLA_ADR_RULE:: | DEFAULT | SEGMENT3". Values are synthetic.
const HEADERS = ["Amb Context Code", "Application Short Name", "Segment Rule Code", "Segment Rule Type Code", "Created By", "Creation Date", "Description", "Enabled Flag", "Flexfield Assign Mode Code", "Flexfield Segment Code", "Last Update Date", "Name", "Version Num", "Value Set Code", "Key Flexfield Code", "Structure Instance Code"];
function adrRows(ruleCodes, extra = []) {
  const rows = [HEADERS];
  ruleCodes.forEach((code, i) => {
    rows.push(["DEFAULT", "PJC", code, "C", "SEED", "2025/04/11 10:53:33.0", "desc", "Y", "S", `SEGMENT${(i % 3) + 1}`, "2025/04/11 10:53:33.0", `Rule ${code}`, "1", "", "", ""]);
  });
  return rows.concat(extra);
}
const task = (rows) => [{ code: "PJC_MANAGE_PURCHASING_ACCOUNT_RULES", name: "Manage Account Rules: Purchasing", status: "success", files: [{ name: "XLA_ADR_RULE.csv", rows }] }];
const SOURCE_CODES = Array.from({ length: 30 }, (_, i) => `PO_RULE_${i + 1}`);

test("account rules use the rule's business key, not the loose flexfield guess", () => {
  const item = getConfigurationItem({ code: "PJC_MANAGE_PURCHASING_ACCOUNT_RULES", name: "Manage Account Rules: Purchasing" }, { dataset: "XLA_ADR_RULE" }, HEADERS);
  assert.deepEqual(item.comparisonKeys, ["Application Short Name", "Amb Context Code", "Segment Rule Type Code", "Segment Rule Code"]);
  // Unknown task with the same columns: the composite guess must no longer
  // map FlexfieldCode/ContextCode/SegmentCode onto unrelated columns.
  const guessed = getConfigurationItem({ code: "X_UNKNOWN", name: "Unknown" }, { dataset: "XLA_ADR_RULE" }, HEADERS).comparisonKeys;
  assert.ok(!guessed.includes("Key Flexfield Code"), `guessed: ${guessed}`);
});

test("descriptive flexfield segments are keyed by flexfield + context + segment", () => {
  const headers = ["Segment Code", "Display Name", "Value Set", "Value Set Code", "Default Value", "Descriptive Flexfield Code", "Application ID", "Context Code", "Column Name"];
  const item = getConfigurationItem({ code: "PO_MANAGE_PURCHASING_DESCRIPTIVE_FLEXFIELDS", name: "Manage Purchasing Descriptive Flexfields" }, { dataset: "ORA_FND_APP_DESCRIPTIVE_FLEXFIELD_SEGMENT" }, headers);
  assert.deepEqual(item.comparisonKeys, ["Application ID", "Descriptive Flexfield Code", "Context Code", "Segment Code"]);
  const guessed = getConfigurationItem({ code: "X_UNKNOWN", name: "Unknown" }, { dataset: "SEG" }, headers).comparisonKeys;
  assert.ok(!(guessed.includes("Value Set Code") && guessed.includes("Default Value")), `guessed: ${guessed}`);
});

test("resolver repairs a non-unique key using both sides, ignoring timestamps and empty columns", () => {
  const unknown = (rows) => [{ code: "X_UNKNOWN_RULES", name: "Unknown Rules", status: "success", files: [{ name: "XLA_ADR_RULE.csv", rows }] }];
  const sourceTasks = unknown(adrRows(SOURCE_CODES));
  const targetTasks = unknown(adrRows([...SOURCE_CODES.slice(0, 25), "TARGET_ONLY_1"]));
  const keyMap = resolveKeyMap(sourceTasks, targetTasks);
  const entry = keyMap["X_UNKNOWN_RULES::XLA_ADR_RULE"];
  const keys = entry ? entry.keys : getConfigurationItem(sourceTasks[0], { dataset: "XLA_ADR_RULE" }, HEADERS).comparisonKeys;
  assert.ok(keys.includes("Segment Rule Code"), `keys: ${keys}`);
  assert.ok(!keys.some((key) => /date|created|update|description|Key Flexfield/i.test(key)), `keys: ${keys}`);

  const source = normalizeExtraction(sourceTasks, { keyMap });
  const target = normalizeExtraction(targetTasks, { keyMap });
  const comparison = compareConfigurations(source.items, target.items);
  assert.deepEqual(duplicateKeyBlockingErrors(comparison.warnings), []);
  const byStatus = comparison.results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
  // 25 rules match, 5 exist only in the source (to be created), 1 only in the target.
  assert.deepEqual(byStatus, { UNCHANGED: 25, REMOVED: 5, ADDED: 1 });
});

test("repeated column names no longer overwrite each other", () => {
  const { normalizeHeaders } = require("../src/headerUtils");
  assert.deepEqual(normalizeHeaders(["User Sequence", "Name", "User Sequence", ""]), ["User Sequence", "Name", "User Sequence #2", "Column 4"]);
});

test("keys that are already unique are not changed", () => {
  const rows = [["Lookup Type", "Lookup Code", "Meaning"], ["PO_STATUS", "OPEN", "Open"], ["PO_STATUS", "CLOSED", "Closed"]];
  const keyMap = resolveKeyMap([{ code: "PO_MANAGE_LOOKUPS", name: "Manage Purchasing Lookups", status: "success", files: [{ name: "FND_LOOKUP_VALUES.csv", rows }] }]);
  assert.equal(keyMap["PO_MANAGE_LOOKUPS::FND_LOOKUP_VALUES"], undefined);
});

test("true duplicate rows are still reported, not hidden", () => {
  const rows = adrRows(SOURCE_CODES);
  const keyMap = resolveKeyMap(task(rows.concat([rows[1].slice()])));
  assert.ok(keyMap["PJC_MANAGE_PURCHASING_ACCOUNT_RULES::XLA_ADR_RULE"].remainingDuplicates > 0);
});
