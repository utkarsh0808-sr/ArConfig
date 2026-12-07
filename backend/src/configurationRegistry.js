
const { getCatalogTasks } = require("./setupTaskCatalog");

const BUSINESS_UNIT_ITEM = {
  id: "FUN_MANAGE_BUSINESS_UNIT",
  module: "Organization Structures",
  functionalArea: "Organization Structures",
  comparisonKeysByDataset: {
    FUN_BUSINESS_UNIT: ["Name"],
    FUN_BU_USAGE: ["FUN_BUSINESS_UNIT.Name", "ModuleId"],
    FUN_BU_SERVICE_PROVIDERS: [
      "ClientBuName",
      "ProviderBuName",
      "UpstreamFunctionId",
      "DownstreamFunctionId",
    ],
    "LE_*": ["Name", "ReferenceGroupName"],
  },
  ignoredFieldsByDataset: {
    FUN_BUSINESS_UNIT: ["OrganizationCode"],
    FUN_BU_SERVICE_PROVIDERS: [
      "ClientOrganizationCode",
      "ProviderOrganizationCode",
      "SysEffectiveDate",
    ],
    "LE_*": ["OrganizationCode", "SysEffectiveDate"],
  },
};

const INVENTORY_LOCATOR_KEY_FLEXFIELD_ITEM = {
  id: "INV_MANAGE_INVENTORY_LOCATOR_KEY_FLEXFIELD",
  module: "Inventory Management",
  functionalArea: "Inventory Management",
  comparisonKeysByDataset: {
    FND_APP_KEY_FLEXFIELD: ["KeyFlexfieldCode", "ApplicationId"],
    KEY_FLEXFIELD_STRUCTURE: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "StructureCode",
    ],
    ORA_FND_APP_KEY_FLEXFIELD_SEGMENT_LABEL: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "SegmentLabelCode",
    ],
    ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "StructureInstanceCode",
    ],
    ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE_SEGMENT: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE.StructureInstanceCode",
      "SegmentCode",
    ],
    ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "KEY_FLEXFIELD_STRUCTURE.StructureCode",
      "SegmentCode",
    ],
    ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT_LABEL: [
      "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
      "FND_APP_KEY_FLEXFIELD.ApplicationId",
      "KEY_FLEXFIELD_STRUCTURE.StructureCode",
      "ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT.SegmentCode",
      "SegmentLabelCode",
    ],
  },
};

/**
 * Oracle surrogate IDs differ between pods (DEV vs UAT vs PROD) for the same
 * business record, so comparing them always reports MODIFIED. The REST-based
 * extractors return many of them; exclude them from comparison.
 */
const REST_INTERNAL_ID_PATTERNS = [
  /^(Organization|Parameter|Organization Detail|Location) API: .*Id$/i,
  /^(Organization|Parameter|Organization Detail|Location) API: .*(_Id|Identifier)$/i,
  /^(OrganizationId|InventoryLocationId|LocatorId|SubinventoryId|SecondaryInventoryId|LocationId|SourceOrganizationId|PickingRuleId|DefaultCostGroupId|ObjectVersionNumber)$/i,
];
const INVENTORY_ORG_ID_LABELS = ["Picking Rule", "Quantity Exception Reason", "Supplier", "Supplier Site"];

// COMPARISON KEY FIX: Manage Account Rules (XLA_ADR_RULE*). The guessed key
// was [Key Flexfield Code, Amb Context Code, Flexfield Segment Code] which is
// shared by many rules -> DUPLICATE_COMPARISON_KEY "| DEFAULT | SEGMENT3".
const ACCOUNT_RULE_KEY = ["Application Short Name", "Amb Context Code", "Segment Rule Type Code", "Segment Rule Code"];
const ACCOUNT_RULE_ITEM = (id, functionalArea) => ({
  id,
  module: functionalArea,
  functionalArea,
  comparisonKeys: ACCOUNT_RULE_KEY,
  // Detail / condition rows are numbered by User Sequence under each rule;
  // the key resolver adds the condition's own sequence when needed.
  comparisonKeysByDataset: {
    XLA_ADR_RULE: ACCOUNT_RULE_KEY,
    XLA_ADR_RULE_TRANSLATION: [...ACCOUNT_RULE_KEY, "Language"],
    XLA_ADR_RULE_DETAIL: [...ACCOUNT_RULE_KEY, "User Sequence"],
    XLA_ADR_RULE_COND: [...ACCOUNT_RULE_KEY, "User Sequence"],
  },
});

// COMPARISON KEY FIX: Descriptive flexfields. The guessed key was
// [Value Set Code, Default Value] -> "HRC_YES_NO | Y" shared by many segments.
const DFF_KEY = ["Application ID", "Descriptive Flexfield Code"];
const DFF_ITEM = (id, functionalArea) => ({
  id,
  module: functionalArea,
  functionalArea,
  comparisonKeys: DFF_KEY,
  comparisonKeysByDataset: {
    FND_APP_DESCRIPTIVE_FLEXFIELD: DFF_KEY,
    "ORA_FND_APP_DESCRIPTIVE_FLEXFIELD_CONTEXT*": [...DFF_KEY, "Context Code"],
    ORA_FND_APP_DESCRIPTIVE_FLEXFIELD_CONTEXT_SEGMENT: [...DFF_KEY, "Context Code", "Segment Code"],
    ORA_FND_APP_DESCRIPTIVE_FLEXFIELD_SEGMENT: [...DFF_KEY, "Context Code", "Segment Code"],
    ORA_FND_APP_DESCRIPTIVE_FLEXFIELD_GLOBAL_SEGMENT: [...DFF_KEY, "Segment Code"],
  },
});

const KNOWN_ITEMS = {
  "manage purchasing account rules": ACCOUNT_RULE_ITEM("PJC_MANAGE_PURCHASING_ACCOUNT_RULES", "Procurement"),
  "manage account rules: purchasing": ACCOUNT_RULE_ITEM("PJC_MANAGE_PURCHASING_ACCOUNT_RULES", "Procurement"),
  "manage purchasing descriptive flexfields": DFF_ITEM("PO_MANAGE_PURCHASING_DESCRIPTIVE_FLEXFIELDS", "Procurement"),
  "manage business unit": BUSINESS_UNIT_ITEM,
  "manage business units": BUSINESS_UNIT_ITEM,
  "manage inventory locator key flexfield": INVENTORY_LOCATOR_KEY_FLEXFIELD_ITEM,

  "configure subinventories": {
    id: "CONFIGURE_SUBINVENTORIES",
    module: "Inventory Management",
    functionalArea: "Supply Chain",
    comparisonKeys: ["Organization Code", "Subinventory Code"],
    // Locators need the locator itself in the key.
    comparisonKeysByDataset: {
      Subinventories: ["Organization Code", "Subinventory Code"],
      Locators: ["Organization Code", "Subinventory Code", "Locator Value"],
    },
    ignoredFieldPatterns: REST_INTERNAL_ID_PATTERNS,
    migration: {
      supported: false,
      supportedOperations: [],
      reason: "Extraction is available, but no approved Oracle write handler is configured for subinventory migration.",
      dependencyOrder: 20,
    },
  },

  "manage inventory organizations": {
    id: "MANAGE_INVENTORY_ORGANIZATIONS",
    module: "Facilities",
    functionalArea: "Supply Chain",
    comparisonKeys: ["Organization"],
    ignoredFieldPatterns: REST_INTERNAL_ID_PATTERNS,
    ignoredFields: INVENTORY_ORG_ID_LABELS,
    migration: {
      supported: false,
      supportedOperations: [],
      reason: "Inventory organization creation/update is not exposed through a safe item-specific migration handler in this project.",
      dependencyOrder: 10,
    },
  },

  "manage payment terms": {
    id: "MANAGE_PAYMENT_TERMS",
    module: "Procurement Foundation",
    functionalArea: "Procurement",
    comparisonKeys: ["PaymentTermName", "Name"],
    migration: {
      supported: false,
      supportedOperations: [],
      reason: "Payment terms can be extracted and compared, but migration requires an Oracle write/import handler that is not configured yet.",
      dependencyOrder: 30,
    },
  },

  // Manage Purchasing Line Types
  "manage purchasing line types": {
    id: "PO_MANAGE_PURCHASING_LINE_TYPES",
    module: "Purchasing Foundation",
    functionalArea: "Procurement",
    comparisonKeysByDataset: {
      PO_LINE_TYPE: ["LineTypeCode"],
      PO_LINE_TYPE_TRANSLATION: [
        "PO_LINE_TYPE.LineTypeCode",
        "Language",
      ],
    },
  },
};

const KEY_PRIORITIES = [
  /(^|\s|_)?(code|name|number)$/i,
  /(^|\s|_)?(key|identifier)$/i,
  /(^|\s|_)?id$/i,
];

const COMPOSITE_KEY_CANDIDATES = [
  ["LookupType", "LookupCode"],
  ["LookupType", "Meaning"],
  ["ProfileOptionName", "ApplicationId", "LevelName", "LevelValue"],
  ["ValueSetCode", "Value"],
  ["ValueSetCode", "ValueSetValue"],
  ["FlexfieldCode", "ContextCode", "SegmentCode"],
  ["CategorySetCode", "CategoryCode"],
  ["CategoryName", "ChildCategoryName"],
  ["ParentCategoryName", "ChildCategoryName"],
  ["BusinessUnitName", "DocumentStyle"],
  ["BusinessUnitName", "ProcurementBU"],
  ["Business Unit", "Name"],
  ["Organization Code", "Subinventory Code"],
  ["Organization", "Subinventory Code"],
];

function normalizeCode(value) {
  return String(value || "CONFIGURATION_ITEM")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
}

function inferComparisonKeys(headers = []) {
  const safeHeaders = headers.filter(
    (header) => !/created|updated|date|description|meaning|status/i.test(header)
  );

  // COMPARISON KEY FIX: exact (case/space-insensitive) matches only, and
  // every column of the candidate must exist. The old loose "ends with"
  // match turned ["FlexfieldCode","ContextCode","SegmentCode"] into
  // [Key Flexfield Code, Amb Context Code, Flexfield Segment Code].
  for (const candidate of COMPOSITE_KEY_CANDIDATES) {
    const resolved = candidate.map((header) => exactHeader(headers, header));
    if (resolved.every(Boolean)) return resolved;
  }

  for (const pattern of KEY_PRIORITIES) {
    const matches = safeHeaders.filter((header) => pattern.test(header));
    if (matches.length) return matches.slice(0, 3);
  }

  return safeHeaders.slice(0, 1);
}

function normalizeHeaderForMatch(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function exactHeader(headers, expected) {
  const normalizedExpected = normalizeHeaderForMatch(expected);
  // "FND_APP_LOOKUP.LookupType" matches "LookupType" (table-qualified header).
  return headers.find((header) => normalizeHeaderForMatch(header) === normalizedExpected
    || normalizeHeaderForMatch(String(header).split(".").pop()) === normalizedExpected);
}

function resolveHeader(headers, expected) {
  const normalizedExpected = normalizeHeaderForMatch(expected);

  const exact = headers.find(
    (header) => normalizeHeaderForMatch(header) === normalizedExpected
  );

  if (exact) return exact;

  const suffixMatch = headers.find((header) =>
    normalizeHeaderForMatch(header).endsWith(normalizedExpected)
  );
  if (suffixMatch) return suffixMatch;

  // A table-qualified key such as "PO_LINE_TYPE.LineTypeCode" also matches the
  // plain column ("Line Type Code") used when the source is a snapshot workbook.
  if (String(expected).includes(".")) {
    return resolveHeader(headers, String(expected).split(".").pop());
  }
  return undefined;
}

function datasetSetting(settings = {}, datasetName = "") {
  const normalizedDataset = String(datasetName || "").trim().toUpperCase();

  const exact = Object.entries(settings).find(
    ([pattern]) => pattern.toUpperCase() === normalizedDataset
  );

  if (exact) return exact[1];

  const wildcard = Object.entries(settings).find(([pattern]) => {
    const normalizedPattern = pattern.toUpperCase();

    return (
      normalizedPattern.endsWith("*") &&
      normalizedDataset.startsWith(normalizedPattern.slice(0, -1))
    );
  });

  return wildcard?.[1] || [];
}

/**
 * Oracle FSM exports translatable setup data as one row per language. If the
 * key does not include the language, every language row collides.
 */
const LANGUAGE_HEADERS = ["Language", "LanguageCode", "Language Code"];
function withLanguageKey(keys, headers, datasetName) {
  const languageHeader = headers.find((header) => LANGUAGE_HEADERS.some((name) => String(header).toLowerCase() === name.toLowerCase()));
  if (!languageHeader || !keys.length || keys.includes(languageHeader)) return keys;
  const looksTranslated = /(_TRANSLATION|_TL|_TRANS|TRANSLATIONS?)$/i.test(String(datasetName || "")) || headers.some((header) => /^source\s*lang/i.test(header));
  return looksTranslated ? [...keys, languageHeader] : keys;
}

function getConfigurationItem(task, context = {}, headers = []) {
  // Match on the Oracle task code first (task names differ, e.g.
  // "Manage Account Rules: Purchasing"), then on the name as before.
  const taskCode = String(task?.code || "").trim().toUpperCase();
  const known =
    (taskCode && Object.values(KNOWN_ITEMS).find((item) => item.id === taskCode)) ||
    KNOWN_ITEMS[String(task?.name || "").trim().toLowerCase()] || {};

  const id = normalizeCode(task?.code || known.id || task?.name);
  const datasetName = context.dataset || "";

  const configuredKeys = datasetSetting(
    known.comparisonKeysByDataset,
    datasetName
  );

  const definedKeys = (
    configuredKeys.length ? configuredKeys : known.comparisonKeys || []
  )
    .map((key) => resolveHeader(headers, key))
    .filter(Boolean);

  const patterns = known.ignoredFieldPatterns || [];
  const ignoredFields = Array.from(new Set([
    ...datasetSetting(known.ignoredFieldsByDataset, datasetName),
    ...(known.ignoredFields || []),
  ]
    .map((field) => headers.find((header) => header === field) || resolveHeader(headers, field))
    .concat(headers.filter((header) => patterns.some((pattern) => pattern.test(header))))
    .filter(Boolean)));

  const comparisonKeys = withLanguageKey(
    definedKeys.length ? definedKeys : inferComparisonKeys(headers),
    headers,
    datasetName
  );

  const migration = {
    supported: false,
    supportedOperations: [],
    reason:
      "No item-specific Oracle migration handler is configured for this setup task.",
    writableFields: [],
    readOnlyFields: [
      "createdby",
      "creationdate",
      "lastupdatedby",
      "lastupdatedate",
      "lastupdatelogin",
    ],
    dependencyOrder: 100,
    ...(known.migration || {}),
  };

  return {
    id,
    code: task?.code || id,
    displayName: task?.name || id,
    functionalArea:
      context.functionalArea?.name ||
      known.functionalArea ||
      "Unclassified",
    module:
      context.module ||
      context.functionalArea?.name ||
      known.module ||
      "Unclassified",
    aliases: [],
    requiredParameters:
      task?.extractor === "subinventories" ||
      task?.extractor === "inventoryOrganizations"
        ? ["orgCodes"]
        : [],
    supportedOperations: migration.supported
      ? ["EXTRACT", "COMPARE", "MIGRATE"]
      : ["EXTRACT", "COMPARE"],
    sensitiveFields: [],
    comparisonKeys,
    ignoredFields,
    comparisonRules: {
      default: { trimWhitespace: true },
      fields: {},
    },
    migration,
    migrationSupported: migration.supported,
  };
}

function listRegistryArea(functionalAreaName) {
  return getCatalogTasks(functionalAreaName).map((task) =>
    getConfigurationItem(task, {
      functionalArea: { name: functionalAreaName },
    })
  );
}

module.exports = {
  getConfigurationItem,
  inferComparisonKeys,
  listRegistryArea,
  normalizeCode,
};


// const { getCatalogTasks } = require("./setupTaskCatalog");

// const BUSINESS_UNIT_ITEM = {
//   id: "FUN_MANAGE_BUSINESS_UNIT",
//   module: "Organization Structures",
//   functionalArea: "Organization Structures",
//   comparisonKeysByDataset: {
//     FUN_BUSINESS_UNIT: ["Name"],
//     FUN_BU_USAGE: ["FUN_BUSINESS_UNIT.Name", "ModuleId"],
//     FUN_BU_SERVICE_PROVIDERS: [
//       "ClientBuName",
//       "ProviderBuName",
//       "UpstreamFunctionId",
//       "DownstreamFunctionId",
//     ],
//     "LE_*": ["Name", "ReferenceGroupName"],
//   },
//   ignoredFieldsByDataset: {
//     FUN_BUSINESS_UNIT: ["OrganizationCode"],
//     FUN_BU_SERVICE_PROVIDERS: [
//       "ClientOrganizationCode",
//       "ProviderOrganizationCode",
//       "SysEffectiveDate",
//     ],
//     "LE_*": ["OrganizationCode", "SysEffectiveDate"],
//   },
// };

// const INVENTORY_LOCATOR_KEY_FLEXFIELD_ITEM = {
//   id: "INV_MANAGE_INVENTORY_LOCATOR_KEY_FLEXFIELD",
//   module: "Inventory Management",
//   functionalArea: "Inventory Management",
//   comparisonKeysByDataset: {
//     FND_APP_KEY_FLEXFIELD: ["KeyFlexfieldCode", "ApplicationId"],
//     KEY_FLEXFIELD_STRUCTURE: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "StructureCode",
//     ],
//     ORA_FND_APP_KEY_FLEXFIELD_SEGMENT_LABEL: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "SegmentLabelCode",
//     ],
//     ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "StructureInstanceCode",
//     ],
//     ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE_SEGMENT: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_INSTANCE.StructureInstanceCode",
//       "SegmentCode",
//     ],
//     ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "KEY_FLEXFIELD_STRUCTURE.StructureCode",
//       "SegmentCode",
//     ],
//     ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT_LABEL: [
//       "FND_APP_KEY_FLEXFIELD.KeyFlexfieldCode",
//       "FND_APP_KEY_FLEXFIELD.ApplicationId",
//       "KEY_FLEXFIELD_STRUCTURE.StructureCode",
//       "ORA_FND_APP_KEY_FLEXFIELD_STRUCTURE_SEGMENT.SegmentCode",
//       "SegmentLabelCode",
//     ],
//   },
// };

// const KNOWN_ITEMS = {
//   "manage business unit": BUSINESS_UNIT_ITEM,
//   "manage business units": BUSINESS_UNIT_ITEM,
//   "manage inventory locator key flexfield": INVENTORY_LOCATOR_KEY_FLEXFIELD_ITEM,
//   "configure subinventories": {
//     id: "CONFIGURE_SUBINVENTORIES",
//     module: "Inventory Management",
//     functionalArea: "Supply Chain",
//     comparisonKeys: ["Organization Code", "Subinventory Code"],
//     migration: {
//       supported: false,
//       supportedOperations: [],
//       reason: "Extraction is available, but no approved Oracle write handler is configured for subinventory migration.",
//       dependencyOrder: 20,
//     },
//   },
//   "manage inventory organizations": {
//     id: "MANAGE_INVENTORY_ORGANIZATIONS",
//     module: "Facilities",
//     functionalArea: "Supply Chain",
//     comparisonKeys: ["Organization"],
//     migration: {
//       supported: false,
//       supportedOperations: [],
//       reason: "Inventory organization creation/update is not exposed through a safe item-specific migration handler in this project.",
//       dependencyOrder: 10,
//     },
//   },
//   "manage payment terms": {
//     id: "MANAGE_PAYMENT_TERMS",
//     module: "Procurement Foundation",
//     functionalArea: "Procurement",
//     comparisonKeys: ["PaymentTermName", "Name"],
//     migration: {
//       supported: false,
//       supportedOperations: [],
//       reason: "Payment terms can be extracted and compared, but migration requires an Oracle write/import handler that is not configured yet.",
//       dependencyOrder: 30,
//     },
//   },
// };

// const KEY_PRIORITIES = [
//   /(^|\s|_)?(code|name|number)$/i,
//   /(^|\s|_)?(key|identifier)$/i,
//   /(^|\s|_)?id$/i,
// ];

// const COMPOSITE_KEY_CANDIDATES = [
//   ["LookupType", "LookupCode"],
//   ["LookupType", "Meaning"],
//   ["ProfileOptionName", "ApplicationId", "LevelName", "LevelValue"],
//   ["ValueSetCode", "Value"],
//   ["ValueSetCode", "ValueSetValue"],
//   ["FlexfieldCode", "ContextCode", "SegmentCode"],
//   ["CategorySetCode", "CategoryCode"],
//   ["CategoryName", "ChildCategoryName"],
//   ["ParentCategoryName", "ChildCategoryName"],
//   ["BusinessUnitName", "DocumentStyle"],
//   ["BusinessUnitName", "ProcurementBU"],
//   ["Business Unit", "Name"],
//   ["Organization Code", "Subinventory Code"],
//   ["Organization", "Subinventory Code"],
// ];

// function normalizeCode(value) {
//   return String(value || "CONFIGURATION_ITEM")
//     .trim()
//     .toUpperCase()
//     .replace(/[^A-Z0-9]+/g, "_")
//     .replace(/^_+|_+$/g, "")
//     .slice(0, 120);
// }

// function inferComparisonKeys(headers = []) {
//   const safeHeaders = headers.filter((header) => !/created|updated|date|description|meaning|status/i.test(header));
//   for (const candidate of COMPOSITE_KEY_CANDIDATES) {
//     const resolved = candidate
//       .map((header) => resolveHeader(headers, header))
//       .filter(Boolean);
//     if (resolved.length >= 2) return resolved;
//   }
//   for (const pattern of KEY_PRIORITIES) {
//     const matches = safeHeaders.filter((header) => pattern.test(header));
//     if (matches.length) return matches.slice(0, 3);
//   }
//   return safeHeaders.slice(0, 1);
// }

// function normalizeHeaderForMatch(value) {
//   return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
// }

// function resolveHeader(headers, expected) {
//   const normalizedExpected = normalizeHeaderForMatch(expected);
//   const exact = headers.find((header) => normalizeHeaderForMatch(header) === normalizedExpected);
//   if (exact) return exact;
//   return headers.find((header) => normalizeHeaderForMatch(header).endsWith(normalizedExpected));
// }

// function datasetSetting(settings = {}, datasetName = "") {
//   const normalizedDataset = String(datasetName || "").trim().toUpperCase();
//   const exact = Object.entries(settings).find(([pattern]) => pattern.toUpperCase() === normalizedDataset);
//   if (exact) return exact[1];
//   const wildcard = Object.entries(settings).find(([pattern]) => {
//     const normalizedPattern = pattern.toUpperCase();
//     return normalizedPattern.endsWith("*") && normalizedDataset.startsWith(normalizedPattern.slice(0, -1));
//   });
//   return wildcard?.[1] || [];
// }

// function getConfigurationItem(task, context = {}, headers = []) {
//   const known = KNOWN_ITEMS[String(task?.name || "").trim().toLowerCase()] || {};
//   const id = normalizeCode(task?.code || known.id || task?.name);
//   const datasetName = context.dataset || "";
//   const configuredKeys = datasetSetting(known.comparisonKeysByDataset, datasetName);
//   const definedKeys = (configuredKeys.length ? configuredKeys : known.comparisonKeys || [])
//     .map((key) => resolveHeader(headers, key))
//     .filter(Boolean);
//   const ignoredFields = datasetSetting(known.ignoredFieldsByDataset, datasetName)
//     .map((field) => resolveHeader(headers, field))
//     .filter(Boolean);
//   const migration = {
//     supported: false,
//     supportedOperations: [],
//     reason: "No item-specific Oracle migration handler is configured for this setup task.",
//     writableFields: [],
//     readOnlyFields: ["createdby", "creationdate", "lastupdatedby", "lastupdatedate", "lastupdatelogin"],
//     dependencyOrder: 100,
//     ...(known.migration || {}),
//   };
//   return {
//     id,
//     code: task?.code || id,
//     displayName: task?.name || id,
//     functionalArea: context.functionalArea?.name || known.functionalArea || "Unclassified",
//     module: context.module || context.functionalArea?.name || known.module || "Unclassified",
//     aliases: [],
//     requiredParameters: task?.extractor === "subinventories" || task?.extractor === "inventoryOrganizations" ? ["orgCodes"] : [],
//     supportedOperations: migration.supported ? ["EXTRACT", "COMPARE", "MIGRATE"] : ["EXTRACT", "COMPARE"],
//     sensitiveFields: [],
//     comparisonKeys: definedKeys.length ? definedKeys : inferComparisonKeys(headers),
//     ignoredFields,
//     comparisonRules: {
//       default: { trimWhitespace: true },
//       fields: {},
//     },
//     migration,
//     migrationSupported: migration.supported,
//   };
// }

// function listRegistryArea(functionalAreaName) {
//   return getCatalogTasks(functionalAreaName).map((task) => getConfigurationItem(task, {
//     functionalArea: { name: functionalAreaName },
//   }));
// }

// module.exports = { getConfigurationItem, inferComparisonKeys, listRegistryArea, normalizeCode };
