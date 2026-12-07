/**
 * src/accessCheck.js
 *
 * Oracle access preflight (segregation of duties).
 *
 * Many companies do not give every user Setup and Maintenance access. Rather
 * than failing in the middle of an extraction or migration, we probe the three
 * Functional Setup Manager REST resources right after login and tell the user
 * up front which ArConfig features will work with their Oracle user.
 *
 * A 401/403 means the privilege is missing. Any other non-5xx status means
 * the resource is reachable with this user.
 */

const BASE = "/fscmRestApi/resources/11.13.18.05";

const PROBES = [
  { key: "browse", path: `${BASE}/setupTasks`, feature: "Browse setup tasks" },
  { key: "export", path: `${BASE}/setupTaskCSVExports`, feature: "Config Snapshot and Config Compare" },
  { key: "import", path: `${BASE}/setupTaskCSVImports`, feature: "Config Migration" },
];

function interpret(status) {
  if (status === 401 || status === 403) return "DENIED";
  if (status >= 500 || !status) return "UNKNOWN";
  return "ALLOWED";
}

async function checkOracleAccess(client) {
  const results = {};
  await Promise.all(PROBES.map(async (probe) => {
    let status = 0;
    try {
      const response = await client.get(probe.path, { params: { limit: 1, onlyData: true } });
      status = response.status;
    } catch (error) {
      status = error.response?.status || 0;
    }
    results[probe.key] = { feature: probe.feature, status: interpret(status), httpStatus: status };
  }));

  const messages = [];
  if (results.browse.status === "DENIED") messages.push("This Oracle user cannot read setup tasks. Assign the Functional Setups User role (ORA_ASM_FUNCTIONAL_SETUPS_USER_ABSTRACT).");
  if (results.export.status === "DENIED") messages.push("Config Snapshot and Compare will not work: the Oracle user lacks setup data export privileges.");
  if (results.import.status === "DENIED") messages.push("Config Migration will not work: the Oracle user lacks setup data import privileges. Extract and Compare can still be used.");
  messages.push("Task-level privileges are still checked per task; some tasks may need additional application administrator roles.");

  return {
    canBrowse: results.browse.status !== "DENIED",
    canExport: results.export.status !== "DENIED",
    canImport: results.import.status !== "DENIED",
    probes: results,
    messages,
  };
}

module.exports = { checkOracleAccess };
