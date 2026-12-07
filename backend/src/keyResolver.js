/**
 * src/keyResolver.js
 *
 * Data-driven comparison keys.
 *
 * Why: for tasks without a hand-written key in configurationRegistry.js the
 * key was guessed from column names (first 3 headers ending in Code / Name /
 * Number). For Manage Purchasing Account Rules (XLA_ADR_RULE) that guess
 * picked e.g. [<empty column>, AMB context "DEFAULT", segment "SEGMENT3"] and
 * missed the rule's own code, so 7-14 different rules shared one key and the
 * plan was blocked with DUPLICATE_COMPARISON_KEY (1,242 times across tasks).
 *
 * What it does: starting from the registry key (hand-written or guessed), it
 * looks at the actual rows of BOTH environments and, only when the key is not
 * unique, adds the column that removes the most duplicates, repeating until
 * every record is unique on each side (max 8 columns). Columns that are empty
 * in every row are dropped from the key. Because the same key set is used for
 * source and target, records still line up across environments.
 *
 * Hand-written keys that are already unique are never changed.
 */

const { getConfigurationItem } = require("./configurationRegistry");
const { normalizeHeaders } = require("./headerUtils");

const MAX_KEY_COLUMNS = 8;
const AUDIT = /^(created ?by|creation ?date|last ?updated? ?by|last ?update ?date|last ?update ?login|object ?version ?number)$/i;
const NEVER_KEY = /description|meaning|comments?|notes?|help|tooltip|created|updated|creation|last ?update|status$|enabled|_flag$|flag$|date$/i;

// Columns that usually distinguish records inside one business object, in
// order of preference (most "business key"-like first).
const PREFERRED = [
  /(^|[\s_])(code|short ?code|number|num|key|identifier)$/i,
  /(rule|segment|context|flexfield|structure|value ?set|lookup|profile|category|set|class|template|source|event|application|ledger|chart|coa|business ?unit|organization|level)[\s_]*(code|name|type|value)?$/i,
  /(type|level|sequence|seq|priority|order|line|position|language|lang|owner|condition|value)$/i,
  /name$/i,
];

function headerRank(header) {
  const index = PREFERRED.findIndex((pattern) => pattern.test(header));
  return index === -1 ? PREFERRED.length : index;
}

function cell(row, index) {
  const value = row?.[index];
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function datasetName(file) {
  return String(file?.name || "Data").replace(/\.csv$/i, "");
}

function mapKey(taskResult, dataset) {
  return `${String(taskResult?.code || taskResult?.name || "").toUpperCase()}::${String(dataset).toUpperCase()}`;
}

/** Number of surplus records sharing a key, counted separately per side. */
function duplicateCount(sides, indexes) {
  let duplicates = 0;
  for (const rows of sides) {
    const seen = new Set();
    for (const row of rows) {
      const key = indexes.map((index) => cell(row, index)).join("␟");
      if (seen.has(key)) duplicates += 1;
      else seen.add(key);
    }
  }
  return duplicates;
}

// Values that look like timestamps (creation / update dates) never identify a
// record across environments, whatever the column is called.
const TIMESTAMP_VALUE = /^\d{4}[-/]\d{2}[-/]\d{2}([ T]\d{1,2}:\d{2})?/;

function looksLikeTimestampColumn(sides, index) {
  let filled = 0;
  let stamps = 0;
  for (const rows of sides) {
    for (const row of rows) {
      const value = cell(row, index);
      if (!value) continue;
      filled += 1;
      if (TIMESTAMP_VALUE.test(value)) stamps += 1;
    }
  }
  return filled > 0 && stamps / filled > 0.8;
}

function resolveDatasetKeys(headers, sides, startKeys, excluded = []) {
  const nonEmpty = headers
    .map((header, index) => ({ header, index }))
    .filter(({ index }) => sides.some((rows) => rows.some((row) => cell(row, index) !== "")))
    .filter(({ header, index }) => startKeys.includes(header) || !looksLikeTimestampColumn(sides, index));
  const usable = new Map(nonEmpty.map((item) => [item.header, item.index]));

  let keys = startKeys.filter((header) => usable.has(header));
  let indexes = keys.map((header) => usable.get(header));
  let duplicates = indexes.length ? duplicateCount(sides, indexes) : Infinity;
  if (duplicates === 0) return { keys, extended: keys.length !== startKeys.length, remainingDuplicates: 0 };

  const candidates = nonEmpty
    .filter(({ header }) => !keys.includes(header) && !excluded.includes(header) && !AUDIT.test(header.replace(/[_\s]/g, " ")) && !NEVER_KEY.test(header))
    .sort((a, b) => headerRank(a.header) - headerRank(b.header) || a.index - b.index);

  while (duplicates > 0 && keys.length < MAX_KEY_COLUMNS && candidates.length) {
    let best = null;
    for (const candidate of candidates) {
      const score = duplicateCount(sides, [...indexes, candidate.index]);
      if (!best || score < best.score) best = { candidate, score };
      if (score === 0) break; // candidates are in preference order
    }
    if (!best || best.score >= duplicates) break;
    keys = [...keys, best.candidate.header];
    indexes = [...indexes, best.candidate.index];
    duplicates = best.score;
    candidates.splice(candidates.indexOf(best.candidate), 1);
  }
  return { keys, extended: true, remainingDuplicates: duplicates };
}

/**
 * Builds { "TASKCODE::DATASET": { keys, extended, remainingDuplicates } }
 * from one or more extraction results (e.g. source and target task results).
 * Pass the result to normalizeExtraction(..., { keyMap }) for every side.
 */
function resolveKeyMap(...taskResultLists) {
  const datasets = new Map();
  taskResultLists.forEach((list, sideIndex) => {
    for (const taskResult of list || []) {
      if (taskResult?.status === "failed") continue;
      for (const file of taskResult.files || []) {
        const table = Array.isArray(file.rows) ? file.rows : [];
        if (table.length < 2) continue;
        const dataset = datasetName(file);
        const key = mapKey(taskResult, dataset);
        const headers = normalizeHeaders(table[0]);
        const entry = datasets.get(key) || { taskResult, dataset, headers, sides: [] };
        // Only combine sides whose columns line up with the first side seen.
        if (headers.join("|") !== entry.headers.join("|")) continue;
        entry.sides[sideIndex] = (entry.sides[sideIndex] || []).concat(table.slice(1));
        datasets.set(key, entry);
      }
    }
  });

  const keyMap = {};
  for (const [key, entry] of datasets) {
    const registry = getConfigurationItem(entry.taskResult, { dataset: entry.dataset }, entry.headers);
    const sides = entry.sides.filter(Boolean);
    const resolved = resolveDatasetKeys(entry.headers, sides, registry.comparisonKeys, registry.ignoredFields || []);
    if (resolved.extended) keyMap[key] = resolved;
  }
  return keyMap;
}

module.exports = { mapKey, resolveDatasetKeys, resolveKeyMap };
