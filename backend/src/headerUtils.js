/**
 * src/headerUtils.js
 *
 * Oracle FSM task CSVs often repeat a column name (e.g. XLA_ADR_RULE_DETAIL
 * has "Amb Context Code", "Segment Rule Code", ... twice: once for the parent
 * rule and once for the row itself). Previously the second column silently
 * overwrote the first when rows were turned into objects. Duplicates now get
 * a stable suffix: "User Sequence", "User Sequence #2", ...
 */
function normalizeHeaders(row = []) {
  const seen = new Map();
  return row.map((value, index) => {
    const base = String(value ?? "").trim() || `Column ${index + 1}`;
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} #${count}`;
  });
}

module.exports = { normalizeHeaders };
