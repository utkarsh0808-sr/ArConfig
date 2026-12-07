
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const { buildClient, verifyAuth } = require("./auth");
const { writeAudit } = require("./auditService");
const { compareConfigurations } = require("./comparisonEngine");
const {
  extractConfigurationItems,
  normalizeSelectedTasks,
} = require("./configurationExtractionService");
const { loadConfig, parseOrgCodes } = require("./config");
const { getConnectionConfig } = require("./environmentService");
const { AppError } = require("./errors");
const { normalizeExtraction, resolveKeyMap } = require("./normalizationService");
const { getConfigurationItem } = require("./configurationRegistry");
const { buildMigrationWorkbook } = require("./migrationReport");
const { validateMigration } = require("./oracleMigrationAdapter");
const { readTaskPackage } = require("./oraclePackageStore");
const {
  checkTaskImportSupported,
  importTaskPackage,
} = require("./setupTaskImportService");
const { collectCsvFiles } = require("./taskExportService");
const { parseWorkbookBuffer } = require("./workbookImportService");
const MigrationPlan = require("./models/MigrationPlan");
const RunHistory = require("./models/RunHistory");
const {
  startMigrationProgress,
  updateMigrationProgress,
} = require("./migrationProgress");

function safeFilename(value) {
  return String(value || "Migration")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "Migration";
}

function stableJson(value) {
  return JSON.stringify(value, (key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return item;
    }

    return Object.keys(item).sort().reduce((acc, currentKey) => {
      acc[currentKey] = item[currentKey];
      return acc;
    }, {});
  });
}

function makeHash(value) {
  return crypto
    .createHash("sha256")
    .update(stableJson(value))
    .digest("hex");
}

async function authenticatedConnection(ownerId, id, baseCfg) {
  const stored = await getConnectionConfig(ownerId, id);
  const cfg = { ...baseCfg, ...stored.cfg, missing: [] };
  const client = buildClient(cfg);
  const auth = await verifyAuth(client, cfg);

  if (!auth.ok) {
    throw new AppError(
      "DESTINATION_CONNECTION_FAILED",
      auth.message || `Authentication failed for ${stored.connection.name}.`,
      undefined,
      auth.status
    );
  }

  return {
    connection: stored.connection,
    cfg,
    client,
  };
}

async function listMigrationSources(ownerId) {
  const runs = await RunHistory.find({
    ownerId,
    operation: "EXTRACT",
    outputFile: { $regex: /\.xlsx$/i },
    status: { $in: ["success", "partial"] },
  })
    .sort({ createdAt: -1 })
    .limit(100);

  return runs.map((run) => ({
    id: run.id,
    label: `${run.offeringName || "Snapshot"} · ${run.functionalAreaName || "Selected Tasks"} · ${new Date(run.createdAt).toLocaleString()}`,
    outputFile: run.outputFile,
    offering: {
      code: run.offeringCode,
      name: run.offeringName,
    },
    functionalArea: {
      code: run.functionalAreaCode,
      name: run.functionalAreaName,
    },
    taskCount: run.taskCount,
    recordCount: run.recordCount,
    createdAt: run.createdAt,
    automatedImportReady:
      Array.isArray(run.parameters?.oraclePackages) &&
      run.parameters.oraclePackages.length > 0,
  }));
}

function outputPathFor(filename) {
  const base = path.join(__dirname, "..", "output");
  const cleaned = path.basename(String(filename || ""));
  return path.join(base, cleaned);
}

async function loadExistingExtraction(ownerId, sourceRunId, context) {
  if (!/^[a-f\d]{24}$/i.test(String(sourceRunId || ""))) {
    throw new AppError("INVALID_MIGRATION_SOURCE", "Select a valid extraction run owned by this user.");
  }
  const run = await RunHistory.findOne({
    _id: String(sourceRunId),
    ownerId,
    operation: "EXTRACT",
    outputFile: { $ne: "" },
  });

  if (!run) {
    throw new AppError(
      "INVALID_MIGRATION_SOURCE",
      "Select a valid extraction run owned by this user."
    );
  }

  const oraclePackages = Array.isArray(run.parameters?.oraclePackages)
    ? run.parameters.oraclePackages
    : [];

  let normalized;
  let sourceHash;
  let metadata;
  let sourceTaskResults = null;
  let normalizeContext = {};

  if (oraclePackages.length) {
    const packagedTaskResults = [];

    for (const packageInfo of oraclePackages) {
      const packageBuffer = await readTaskPackage(packageInfo);

      const files = await collectCsvFiles(
        packageBuffer,
        "",
        `Oracle package for ${
          packageInfo.taskName || packageInfo.taskCode || "Unknown task"
        }`
      );

      const taskResult = (run.taskResults || []).find((task) =>
        String(task.code || "").toUpperCase() ===
        String(packageInfo.taskCode || "").toUpperCase()
      );

      packagedTaskResults.push({
        code: packageInfo.taskCode,
        name:
          packageInfo.taskName ||
          taskResult?.name ||
          packageInfo.taskCode,
        status: "success",
        files,
      });
    }

    normalizeContext = {
      functionalArea: context.functionalArea || {
        name: run.functionalAreaName,
      },
      module: context.module || run.functionalAreaName,
      environmentName: run.sourceConnection?.name || "Existing Extraction",
    };
    sourceTaskResults = packagedTaskResults;
    normalized = normalizeExtraction(packagedTaskResults, normalizeContext);

    sourceHash = makeHash(
      oraclePackages.map((item) => ({
        taskCode: item.taskCode,
        sha256: item.sha256,
      }))
    );

    metadata = {
      sourceType: "ORACLE_TASK_PACKAGES",
      packageCount: oraclePackages.length,
      recordCount: normalized.items.length,
      warnings: normalized.warnings,
    };
  } else {
    const filePath = outputPathFor(run.outputFile);
    const buffer = await fs.readFile(filePath).catch(() => null);

    if (!buffer) {
      throw new AppError(
        "INVALID_MIGRATION_SOURCE",
        "The selected extraction workbook is no longer available on disk."
      );
    }

    normalizeContext = {
      functionalArea: context.functionalArea || {
        name: run.functionalAreaName,
      },
      module: context.module || run.functionalAreaName,
      environmentName: run.sourceConnection?.name || "Existing Extraction",
    };
    const imported = await parseWorkbookBuffer(buffer, {
      filename: run.outputFile,
      ...normalizeContext,
    });

    sourceTaskResults = imported.taskResults || null;
    normalized = imported.normalized;
    sourceHash = imported.sourceHash;
    metadata = imported.metadata;
  }

  return {
    type: "EXTRACTION",
    id: run.id,
    label: run.outputFile,
    sourceHash,
    normalized,
    taskResults: sourceTaskResults,
    normalizeContext,
    metadata,
    oraclePackages,
  };
}

async function loadUploadedWorkbook(buffer, options, context) {
  const imported = await parseWorkbookBuffer(buffer, {
    filename: options.filename,
    functionalArea: context.functionalArea,
    module: context.module,
    environmentName: "Uploaded Workbook",
  });

  return {
    type: "WORKBOOK",
    label: imported.filename,
    sourceHash: imported.sourceHash,
    normalized: imported.normalized,
    taskResults: imported.taskResults || null,
    normalizeContext: {
      functionalArea: context.functionalArea,
      module: context.module,
      environmentName: "Uploaded Workbook",
    },
    metadata: imported.metadata,
  };
}

function selectedItemIds(tasks) {
  const selected = normalizeSelectedTasks(tasks);

  return new Set(
    selected.flatMap((task) => {
      const registry = getConfigurationItem(task);

      return [
        registry.id,
        task.code,
        task.name,
        String(task.name || "").toLowerCase(),
        String(task.code || "").toLowerCase(),
      ].filter(Boolean);
    })
  );
}

function filterRecords(records, selectedIds) {
  if (!selectedIds.size) return records;

  return records.filter((record) =>
    selectedIds.has(record.configurationItem) ||
    selectedIds.has(record.configurationName) ||
    selectedIds.has(
      String(record.configurationName || "").toLowerCase()
    ) ||
    selectedIds.has(
      String(record.configurationItem || "").toLowerCase()
    )
  );
}

function operationFromComparison(result) {
  if (result.status === "REMOVED") return "CREATE";
  if (result.status === "MODIFIED") return "UPDATE";
  if (result.status === "UNCHANGED") return "NO_CHANGE";
  if (result.status === "ADDED") return "SKIP_DESTINATION_ONLY";
  return "UNSUPPORTED";
}

function duplicateKeyBlockingErrors(warnings = []) {
  return warnings
    .filter((warning) => warning.code === "DUPLICATE_COMPARISON_KEY")
    .map((warning) => {
      const [
        configurationItem = "",
        dataset = "",
        ...recordKeyParts
      ] = String(warning.key || "").split("::");

      return {
        code: "DUPLICATE_COMPARISON_KEY",
        configurationItem,
        configurationName: configurationItem,
        dataset,
        recordKey: recordKeyParts.join("::"),
        message: `${warning.message} Migration is blocked because this record cannot be matched safely until its business key is unique.`,
      };
    });
}

async function buildImportCapabilities(tasks, source, destinationClient) {
  const capabilities = new Map();

  for (const task of normalizeSelectedTasks(tasks)) {
    const registry = getConfigurationItem(task);

    const packageInfo = (source.oraclePackages || []).find((item) =>
      String(item.taskCode || "").toUpperCase() ===
      String(task.code || registry.id).toUpperCase()
    );

    let capability;

    if (!packageInfo) {
      capability = {
        supported: false,
        reason:
          source.type === "WORKBOOK"
            ? "Automated Oracle import requires an Existing Extraction containing the original Oracle task package; uploaded Excel workbooks are preview-only."
            : "This extraction does not contain the original Oracle task package. Generate a new Config Snapshot after deploying the migration automation update.",
      };
    } else {
      const oracleSupport = await checkTaskImportSupported(
        destinationClient,
        task.code || packageInfo.taskCode
      );

      capability = {
        ...oracleSupport,
        packageInfo,
        taskCode: task.code || packageInfo.taskCode,
        taskName: task.name,
      };
    }

    for (const id of [registry.id, task.code, task.name]) {
      if (id) capabilities.set(String(id).toUpperCase(), capability);
    }
  }

  return capabilities;
}

async function buildOperations(comparison, importCapabilities = new Map()) {
  const operations = [];
  const blockingErrors = [];
  const blockedItems = new Set();

  for (const [index, result] of comparison.results.entries()) {
    const desired = operationFromComparison(result);

    const registry = getConfigurationItem(
      {
        name: result.configurationName,
        code: result.configurationItem,
      },
      {
        functionalArea: {
          name:
            result.source?.metadata?.functionalArea ||
            result.target?.metadata?.functionalArea,
        },
        module:
          result.source?.metadata?.module ||
          result.target?.metadata?.module,
      },
      Object.keys(result.source?.fields || result.target?.fields || {})
    );

    const operation = {
      id: `${result.configurationItem}-${index}`,
      operation: desired,
      configurationItem: result.configurationItem,
      configurationName: result.configurationName,
      dataset: result.dataset,
      recordKey: result.recordKey,
      source: result.source,
      target: result.target,
      changes: result.changes || [],
      dependencyOrder: registry.migration?.dependencyOrder || 100,
      reason:
        desired === "SKIP_DESTINATION_ONLY"
          ? "Destination-only record; deletes are disabled by default."
          : "",
      migrationSupported: registry.migrationSupported === true,
    };

    const capability =
      importCapabilities.get(
        String(result.configurationItem || "").toUpperCase()
      ) ||
      importCapabilities.get(
        String(result.configurationName || "").toUpperCase()
      );

    const validation = capability?.supported
      ? { ok: true }
      : capability
        ? {
            ok: false,
            code: "MIGRATION_NOT_SUPPORTED",
            message: capability.reason,
          }
        : await validateMigration(operation);

    if (["CREATE", "UPDATE"].includes(desired) && !validation.ok) {
      operation.operation = "UNSUPPORTED";
      operation.reason = validation.message;
      operation.migrationSupported = false;

      const blockerKey = String(
        result.configurationItem || result.configurationName
      );

      if (!blockedItems.has(blockerKey)) {
        blockedItems.add(blockerKey);

        blockingErrors.push({
          code: validation.code || "MIGRATION_NOT_SUPPORTED",
          configurationItem: result.configurationItem,
          configurationName: result.configurationName,
          recordKey: result.recordKey,
          message: validation.message,
        });
      }
    } else if (
      ["CREATE", "UPDATE"].includes(desired) &&
      capability?.supported
    ) {
      operation.migrationSupported = true;
      operation.importTaskCode = capability.taskCode;
      operation.importTaskName = capability.taskName;
    }

    operations.push(operation);
  }

  operations.sort(
    (left, right) =>
      left.dependencyOrder - right.dependencyOrder ||
      String(left.configurationName).localeCompare(
        String(right.configurationName)
      ) ||
      String(left.recordKey).localeCompare(String(right.recordKey))
  );

  return { operations, blockingErrors };
}

function buildPackageFallbackOperations(
  tasks,
  importCapabilities,
  extractionFailures
) {
  const operations = [];
  const blockingErrors = [];

  for (const [index, task] of normalizeSelectedTasks(tasks).entries()) {
    const capability =
      importCapabilities.get(String(task.code || "").toUpperCase()) ||
      importCapabilities.get(String(task.name || "").toUpperCase());

    if (!capability?.supported || !capability.packageInfo) {
      const message =
        capability?.reason ||
        `Oracle import support could not be verified for ${task.name}.`;

      blockingErrors.push({
        code: "MIGRATION_NOT_SUPPORTED",
        configurationItem: task.code,
        configurationName: task.name,
        message,
      });

      operations.push({
        id: `package-${index}`,
        operation: "UNSUPPORTED",
        configurationItem: task.code,
        configurationName: task.name,
        dataset: "Oracle setup task package",
        recordKey: task.code,
        changes: [],
        dependencyOrder: 100,
        reason: message,
        migrationSupported: false,
      });

      continue;
    }

    operations.push({
      id: `package-${index}`,
      operation: "UPDATE",
      configurationItem: task.code,
      configurationName: task.name,
      dataset: "Oracle setup task package",
      recordKey: task.code,
      changes: [],
      dependencyOrder: 100,
      reason:
        "NO RECORD-LEVEL PREVIEW: the destination export failed, so the records that will change are unknown. Oracle will import the entire source task package for this task. Review the source export before executing.",
      previewUnavailable: true,
      migrationSupported: true,
      importTaskCode: capability.taskCode,
      importTaskName: capability.taskName,
      destinationExtractionFailures: extractionFailures,
    });
  }

  return { operations, blockingErrors };
}

/**
 * Production protection no longer relies only on the environment label the
 * user picks. PROTECTED_FUSION_HOSTS (comma separated host names or domain
 * suffixes) blocks migration to those Oracle pods whatever they are labelled.
 */
function isProtectedHost(baseUrl) {
  const patterns = String(process.env.PROTECTED_FUSION_HOSTS || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);
  if (!patterns.length) return false;
  let host = "";
  try { host = new URL(baseUrl).hostname.toLowerCase(); } catch { return false; }
  return patterns.some((pattern) => host === pattern || host.endsWith(pattern.startsWith(".") ? pattern : `.${pattern}`));
}

function isProductionDestination(destination = {}) {
  return String(destination.environmentType || "").toUpperCase() === "PROD" || isProtectedHost(destination.baseUrl);
}

/** AuditLog.status only accepts SUCCESS / FAILED / CANCELLED. */
function auditStatusFor(planStatus) {
  if (["FAILED", "BLOCKED", "PARTIALLY_COMPLETED"].includes(planStatus)) return "FAILED";
  if (planStatus === "CANCELLED") return "CANCELLED";
  return "SUCCESS";
}

function summarizeOperations(operations, extra = {}) {
  const count = (operation) =>
    operations.filter((item) => item.operation === operation).length;

  return {
    requested: operations.length,
    create: count("CREATE"),
    update: count("UPDATE"),
    noChange: count("NO_CHANGE"),
    skip: count("SKIP_DESTINATION_ONLY"),
    unsupported: count("UNSUPPORTED"),
    failed: extra.failed || 0,
    verified: extra.verified || 0,
    verificationFailed: extra.verificationFailed || 0,
  };
}

async function writePlanReport(plan, fullOperations = null) {
  const filename = `ConfigMigration_${safeFilename(
    plan.destination?.name
  )}_${Date.now()}.xlsx`;

  const outputPath = path.join(__dirname, "..", "output", filename);

  // The stored plan keeps only actionable, slimmed operations. The first
  // report is built from the complete in-memory list so the SKIPPED sheet
  // still lists unchanged records.
  const reportPlan =
    fullOperations && typeof plan.toObject === "function"
      ? { ...plan.toObject(), id: plan.id, operations: fullOperations }
      : plan;

  await buildMigrationWorkbook({ plan: reportPlan, outputPath });

  plan.reportFile = filename;
  await plan.save();

  return filename;
}

// MongoDB rejects documents larger than 16 MB. The BSON serializer's internal
// buffer is 17 MiB (17825792 bytes), which is where the error
//   'The value of "offset" is out of range. It must be >= 0 && <= 17825792'
// comes from. Full source/target record snapshots are only needed while the
// plan is being built, so store a slim copy of each operation instead.
const MAX_PLAN_DOCUMENT_BYTES = 15 * 1024 * 1024;
const MAX_STORED_VALUE_CHARS = 2000;

function truncateStoredValue(value) {
  if (typeof value === "string" && value.length > MAX_STORED_VALUE_CHARS) {
    return `${value.slice(0, MAX_STORED_VALUE_CHARS)}... [truncated]`;
  }
  return value;
}

function slimRecordSnapshot(record) {
  if (!record) return null;
  // The report and execution code only check whether a side exists.
  return {
    present: true,
    recordId: record.recordId || record.id || "",
    recordKey: record.recordKey || "",
  };
}

function compactOperationForStorage(operation) {
  return {
    ...operation,
    source: slimRecordSnapshot(operation.source),
    target: slimRecordSnapshot(operation.target),
    changes: (operation.changes || []).map((change) => ({
      ...change,
      sourceValue: truncateStoredValue(change.sourceValue),
      targetValue: truncateStoredValue(change.targetValue),
    })),
  };
}

function assertPlanFitsInMongo(label, value) {
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes > MAX_PLAN_DOCUMENT_BYTES) {
    throw new AppError(
      "MIGRATION_PLAN_TOO_LARGE",
      `The migration plan (${label}) is ${(bytes / 1048576).toFixed(1)} MB, which is too large to store. ` +
        "Select fewer configuration tasks or a smaller scope and validate again."
    );
  }
  return bytes;
}

async function createMigrationPlan({
  ownerId,
  requestedBy,
  body,
  sourceBuffer,
  sourceFilename,
  jobCallbacks = {},
}) {
  const startedAt = new Date();
  const baseCfg = loadConfig();
  const tasks = normalizeSelectedTasks(body.tasks);

  if (!tasks.length) {
    throw new AppError(
      "MIGRATION_PARAMETER_MISSING",
      "Select at least one configuration item for migration validation."
    );
  }

  if (!body.destinationConnectionId) {
    throw new AppError(
      "MIGRATION_PARAMETER_MISSING",
      "Select a destination environment."
    );
  }

  const context = {
    offering: body.offering || {},
    functionalArea: body.functionalArea || {},
    module: String(body.module || body.functionalArea?.name || ""),
    orgCodes: parseOrgCodes(body.orgCodes),
    allowDelete: false,
    allowRevisionMismatch: body.allowRevisionMismatch === true,
  };

  const destination = await authenticatedConnection(
    ownerId,
    body.destinationConnectionId,
    baseCfg
  );

  const isProd = isProductionDestination(destination.connection);

  const warnings = [{
    code: "WHOLE_TASK_PACKAGE_IMPORT",
    message: "Execution imports the complete Oracle task package for each selected task (every record in the source export, including UNCHANGED ones), not only the CREATE/UPDATE rows listed in this preview. Destination-only records are not deleted.",
  }];
  const blockingErrors = [];

  if (isProd) {
    blockingErrors.push({
      code: "PRODUCTION_MIGRATION_UNAUTHORIZED",
      message:
        "Production migration is blocked in this phase. Validate in DEV/SIT/UAT first and add explicit production approval controls before enabling execution.",
    });
  }

  if (isProd && context.allowRevisionMismatch) {
    blockingErrors.push({
      code: "PRODUCTION_MIGRATION_UNAUTHORIZED",
      message:
        "Oracle revision-mismatch override is not permitted for production destinations.",
    });
  }

  const source = sourceBuffer
    ? await loadUploadedWorkbook(
        sourceBuffer,
        { filename: sourceFilename },
        context
      )
    : await loadExistingExtraction(
        ownerId,
        body.sourceRunId,
        context
      );

  const selectedIds = selectedItemIds(tasks);
  let sourceItems = filterRecords(
    source.normalized.items,
    selectedIds
  );

  if (!sourceItems.length) {
    throw new AppError(
      "INVALID_MIGRATION_SOURCE",
      "The source does not contain records for the selected configuration items."
    );
  }

  const importCapabilities = await buildImportCapabilities(
    tasks,
    source,
    destination.client
  );

  // const destinationExtraction = await extractConfigurationItems({
  //   client: destination.client,
  //   cfg:
  //     context.allowRevisionMismatch && !isProd
  //       ? {
  //           ...destination.cfg,
  //           taskExportTimeoutMs: Math.min(
  //             destination.cfg.taskExportTimeoutMs,
  //             120000
  //           ),
  //         }
  //       : destination.cfg,
  //   tasks,
  //   orgCodes: context.orgCodes.length
  //     ? context.orgCodes
  //     : destination.cfg.orgCodes,

  //   // Callbacks for the MongoDB-backed migration validation worker.
  //   // These remain optional for callers that do not use a worker.
  //   onTaskStart: jobCallbacks.onTaskStart,
  //   onTaskFinish: jobCallbacks.onTaskFinish,
  //   onBeforeProcessCreate: jobCallbacks.onBeforeProcessCreate,
  //   onProcessCreated: jobCallbacks.onProcessCreated,
  //   shouldCancel: jobCallbacks.shouldCancel,
  // });


  const destinationExtraction = await extractConfigurationItems({
    client: destination.client,
    cfg:destination.cfg,
    tasks,
    orgCodes: context.orgCodes.length
      ? context.orgCodes
      : destination.cfg.orgCodes,

    // Callbacks for the MongoDB-backed migration validation worker.
    // These remain optional for callers that do not use a worker.
    onTaskStart: jobCallbacks.onTaskStart,
    onTaskFinish: jobCallbacks.onTaskFinish,
    onBeforeProcessCreate: jobCallbacks.onBeforeProcessCreate,
    onProcessCreated: jobCallbacks.onProcessCreated,
    shouldCancel: jobCallbacks.shouldCancel,
  });

  // TEMPORARY DIAGNOSTIC CAPTURE:
  // Save raw destination records for Manage Purchasing Line Types.
  // This does not modify Oracle configuration or execute migration.
  const lineTypeTask = destinationExtraction.taskResults.find(
    (task) =>
      String(task.code || "").toUpperCase() ===
      "PO_MANAGE_PURCHASING_LINE_TYPES"
  );

  if (lineTypeTask?.status === "success") {
    const outputDirectory = path.join(__dirname, "..", "output");

    await fs.mkdir(outputDirectory, { recursive: true });

    const capturePath = path.join(
      outputDirectory,
      `Test3_Purchasing_Line_Types_${Date.now()}.json`
    );

    await fs.writeFile(
      capturePath,
      JSON.stringify(
        {
          taskCode: lineTypeTask.code,
          taskName: lineTypeTask.name,
          status: lineTypeTask.status,
          files: (lineTypeTask.files || []).map((file) => ({
            name: file.name,
            rows: file.rows || [],
          })),
        },
        null,
        2
      ),
      "utf8"
    );

    console.log(
      `Destination purchasing line type diagnostic export saved: ${capturePath}`
    );
  }

  const destinationFailures =
    destinationExtraction.taskResults.filter(
      (task) => task.status === "failed"
    );

  const destinationFailureDetails = destinationFailures.map((task) => ({
    code: task.code,
    name: task.name,
    errorMessage: task.errorMessage,
  }));

  if (
    destinationFailures.length &&
    (!context.allowRevisionMismatch || isProd)
  ) {
    throw new AppError(
      "DESTINATION_EXTRACTION_FAILED",
      `Destination extraction failed for ${destinationFailures.length} configuration item(s). Migration was not planned because missing destination data could be misclassified as CREATE.`,
      destinationFailureDetails
    );
  }

  let targetItems = [];
  let planned;

  if (destinationFailures.length) {
    warnings.push({
      code: "DESTINATION_PREVIEW_UNAVAILABLE",
      side: "DESTINATION",
      message:
        `Destination export remained unavailable for ${destinationFailures.length} configuration item(s). Using guarded Oracle task-package import because the non-production revision override was explicitly enabled.`,
      details: destinationFailureDetails,
    });

    planned = buildPackageFallbackOperations(
      tasks,
      importCapabilities,
      destinationFailureDetails
    );
  } else {
    // Resolve one key set from BOTH environments' rows, then re-normalize the
    // source with it so source and destination records line up.
    const keyMap = resolveKeyMap(source.taskResults || [], destinationExtraction.taskResults);
    if (source.taskResults) {
      source.normalized = normalizeExtraction(source.taskResults, { ...source.normalizeContext, keyMap });
      sourceItems = filterRecords(source.normalized.items, selectedIds);
    }
    const targetNormalized = normalizeExtraction(
      destinationExtraction.taskResults,
      {
        functionalArea: context.functionalArea,
        module: context.module,
        environmentName: destination.connection.name,
        keyMap,
      }
    );

    targetItems = filterRecords(
      targetNormalized.items,
      selectedIds
    );

    const comparison = compareConfigurations(
      sourceItems,
      targetItems
    );

    warnings.push(
      ...source.normalized.warnings.map((warning) => ({
        ...warning,
        side: "SOURCE",
      })),
      ...targetNormalized.warnings.map((warning) => ({
        ...warning,
        side: "DESTINATION",
      })),
      ...comparison.warnings
    );

    blockingErrors.push(
      ...duplicateKeyBlockingErrors(comparison.warnings)
    );

    planned = await buildOperations(
      comparison,
      importCapabilities
    );
  }

  blockingErrors.push(...planned.blockingErrors);

  const summary = summarizeOperations(planned.operations);

  const planStatus = blockingErrors.length
    ? "BLOCKED"
    : summary.create + summary.update > 0
      ? "READY"
      : "COMPLETED";

  const planHash = makeHash({
    sourceHash: source.sourceHash,
    destinationId: destination.connection.id,
    context,
    tasks: tasks.map((task) => task.code || task.name),
    operations: planned.operations.map((operation) => ({
      operation: operation.operation,
      configurationItem: operation.configurationItem,
      dataset: operation.dataset,
      recordKey: operation.recordKey,
      changes: operation.changes,
    })),
  });


    const operationSizes = (planned.operations || []).map(
    (operation, index) => ({
      index,
      bytes: Buffer.byteLength(
        JSON.stringify(operation),
        "utf8"
      ),
      task: operation.configurationItem || "",
      dataset: operation.dataset || "",
      recordKey: operation.recordKey || "",
    })
  );

  operationSizes.sort((a, b) => b.bytes - a.bytes);

  console.log(
    "[MIGRATION PLAN SIZE DIAGNOSTIC]",
    JSON.stringify({
      operationCount: operationSizes.length,
      totalOperationBytes: operationSizes.reduce(
        (total, item) => total + item.bytes,
        0
      ),
      warningsBytes: Buffer.byteLength(
        JSON.stringify(warnings),
        "utf8"
      ),
      blockingErrorsBytes: Buffer.byteLength(
        JSON.stringify(blockingErrors),
        "utf8"
      ),
      largestOperations: operationSizes.slice(0, 5),
    })
  );
  
  // NO_CHANGE and SKIP_DESTINATION_ONLY rows are never executed or shown
  // individually; their counts are kept in plan.summary. Dropping them is
  // what keeps large tasks (tens of thousands of records) under the 16 MB
  // MongoDB document limit.
  const storedOperations = planned.operations
    .filter(
      (operation) =>
        !["NO_CHANGE", "SKIP_DESTINATION_ONLY"].includes(
          operation.operation
        )
    )
    .map(compactOperationForStorage);

  assertPlanFitsInMongo("operations", storedOperations);
  assertPlanFitsInMongo("warnings and errors", { warnings, blockingErrors });

  const plan = await MigrationPlan.create({
    ownerId,
    status: planStatus,
    source: {
      type: source.type,
      id: source.id || "",
      label: source.label,
      metadata: source.metadata,
      oraclePackages: source.oraclePackages || [],
    },
    destination: {
      id: destination.connection.id,
      name: destination.connection.name,
      environmentType: destination.connection.environmentType,
      baseUrl: destination.connection.baseUrl,
    },
    context,
    requestedItems: tasks.map(
      (task) => task.code || task.name
    ),
    sourceHash: source.sourceHash,
    planHash,
    preMigrationSnapshot: {
      capturedAt: new Date().toISOString(),
      destinationConnectionId: destination.connection.id,
      recordCount: targetItems.length,
      extractionTaskCount:
        destinationExtraction.taskResults.length,
      extractionFailures:
        destinationExtraction.taskResults
          .filter((task) => task.status === "failed")
          .map((task) => ({
            code: task.code,
            name: task.name,
            errorMessage: task.errorMessage,
          })),
    },
    summary,
    operations: storedOperations,
    warnings,
    blockingErrors,
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
  });

  await writePlanReport(plan, planned.operations);

  const history = await RunHistory.create({
    ownerId,
    operation: "MIGRATION",
    lifecycleStatus: plan.status,
    requestedBy,
    targetConnection: plan.destination,
    offeringCode: context.offering.code || "",
    offeringName: context.offering.name || "",
    functionalAreaCode: context.functionalArea.code || "",
    functionalAreaName: context.functionalArea.name || "",
    configurationItems: plan.requestedItems,
    parameters: {
      orgCodes: context.orgCodes,
      source: plan.source,
      planId: plan.id,
    },
    resultSummary: plan.summary,
    warnings: warnings.slice(0, 100),
    startedAt,
    completedAt: new Date(),
    durationMs: Date.now() - startedAt.getTime(),
    taskCount: tasks.length,
    recordCount: sourceItems.length,
    outputFile: plan.reportFile,
    status: ["READY", "COMPLETED"].includes(plan.status)
      ? "success"
      : "failed",
    errorMessage: blockingErrors.length
      ? `${blockingErrors.length} blocking migration validation errors.`
      : null,
  });

  plan.historyRunId = history.id;
  await plan.save();

  await writeAudit({
    ownerId,
    action: "MIGRATION_PREVIEWED",
    metadata: {
      migrationId: plan.id,
      status: plan.status,
      summary: plan.summary,
      outputFile: plan.reportFile,
    },
  });

  return plan;
}

/**
 * Executes a READY plan.
 *
 * Fixes:
 * - Atomic claim (READY / PARTIALLY_COMPLETED / FAILED -> RUNNING) so two
 *   simultaneous clicks cannot both run the import.
 * - A re-run retries only the task packages that failed; packages that
 *   already imported successfully are kept, not re-imported.
 * - COMPLETED_WARNINGS from Oracle becomes SUCCESS_WITH_WARNINGS with the
 *   Oracle diagnostics instead of plain SUCCESS.
 * - The plan is never left stuck in RUNNING if the destination connection
 *   fails part-way.
 * - Production / protected hosts are blocked again at execution time.
 * - Audit rows use a valid status, so they are actually saved.
 */
async function executeMigrationPlan({
  ownerId,
  planId,
  confirmationText,
}) {
  if (!/^[a-f\d]{24}$/i.test(String(planId || ""))) {
    throw new AppError("INVALID_MIGRATION_SOURCE", "Migration plan was not found for this user.");
  }
  const existing = await MigrationPlan.findOne({ _id: planId, ownerId });
  if (!existing) {
    throw new AppError("INVALID_MIGRATION_SOURCE", "Migration plan was not found for this user.");
  }
  if (existing.expiresAt < new Date()) {
    throw new AppError("MIGRATION_PLAN_EXPIRED", "Migration plan expired. Validate again before executing.");
  }
  const expectedText = `MIGRATE TO ${existing.destination.name}`;
  if (confirmationText !== expectedText) {
    throw new AppError("MIGRATION_VALIDATION_FAILED", `Type exactly "${expectedText}" to execute this migration.`);
  }
  if (isProductionDestination(existing.destination)) {
    throw new AppError("PRODUCTION_MIGRATION_UNAUTHORIZED", "Migration to a production / protected Oracle environment is not permitted.");
  }

  const executable = existing.operations.filter(
    (operation) => ["CREATE", "UPDATE"].includes(operation.operation) && operation.importTaskCode
  );
  if (!executable.length) {
    throw new AppError(
      "MIGRATION_NOT_SUPPORTED",
      "This plan has no executable Oracle imports. Use an Automation ready extraction and select a task that Oracle reports as CSV-import supported."
    );
  }

  const plan = await MigrationPlan.findOneAndUpdate(
    {
      _id: planId,
      ownerId,
      status: { $in: ["READY", "PARTIALLY_COMPLETED", "FAILED"] },
      expiresAt: { $gte: new Date() },
    },
    { $set: { status: "RUNNING", startedAt: new Date() } },
    { new: true }
  );
  if (!plan) {
    throw new AppError("MIGRATION_VALIDATION_FAILED", "This migration plan is not ready for execution or is already running.");
  }

  const previousResults = Array.isArray(plan.executionResults) ? plan.executionResults : [];
  const alreadySucceeded = new Set(
    previousResults
      .filter((item) => ["SUCCESS", "SUCCESS_WITH_WARNINGS"].includes(item.status))
      .map((item) => String(item.importTaskCode || "").toUpperCase())
  );

  const grouped = new Map();
  for (const operation of executable) {
    const key = String(operation.importTaskCode).toUpperCase();
    if (alreadySucceeded.has(key)) continue;
    const group = grouped.get(key) || [];
    group.push(operation);
    grouped.set(key, group);
  }
  const taskGroups = Array.from(grouped.entries());
  const executionResults = previousResults.filter((item) =>
    alreadySucceeded.has(String(item.importTaskCode || "").toUpperCase())
  );

  startMigrationProgress(plan.id, {
    ownerId,
    phase: "running",
    totalItems: taskGroups.length,
    message: alreadySucceeded.size
      ? `Retrying ${taskGroups.length} failed Oracle task package(s); ${alreadySucceeded.size} already imported.`
      : "Importing Oracle setup task packages...",
  });

  const statusFor = (code) => executionResults
    .filter((item) => String(item.importTaskCode).toUpperCase() === code)
    .map((item) => item.status);

  try {
    const destination = await authenticatedConnection(ownerId, plan.destination.id, loadConfig());

    for (const [index, [taskCode, operations]] of taskGroups.entries()) {
      try {
        const packageInfo = (plan.source?.oraclePackages || []).find(
          (item) => String(item.taskCode || "").toUpperCase() === taskCode
        );
        if (!packageInfo) throw new Error(`The original Oracle package for ${taskCode} is unavailable.`);

        const packageBuffer = await readTaskPackage(packageInfo);
        const result = await importTaskPackage(destination.client, destination.cfg, taskCode, packageBuffer, {
          allowRevisionMismatch: plan.context?.allowRevisionMismatch === true,
          onStatus: ({ processId, status }) => updateMigrationProgress(plan.id, {
            currentItem: operations[0]?.configurationName || taskCode,
            oracleProcessId: processId,
            oracleStatus: status,
            message: `Oracle import for ${operations[0]?.configurationName || taskCode}: ${status}`,
          }),
        });

        const itemStatus = result.status === "COMPLETED_WARNINGS" ? "SUCCESS_WITH_WARNINGS" : "SUCCESS";
        executionResults.push(...operations.map((operation, operationIndex) => ({
          ...operation,
          status: itemStatus,
          warningMessage: operationIndex === 0 ? result.warningMessage || "" : "",
          oracleProcessId: result.processId || null,
          oracleStatus: result.status || null,
          oracleReports: operationIndex === 0 && itemStatus !== "SUCCESS" ? result.reports || [] : [],
          result: { processId: result.processId, status: result.status },
        })));
      } catch (error) {
        const oracleResult = error.details || {};
        executionResults.push(...operations.map((operation, operationIndex) => ({
          ...operation,
          status: "FAILED",
          errorCode: error.code || "MIGRATION_EXECUTION_FAILED",
          errorMessage: operationIndex === 0
            ? error.message
            : `Oracle task package ${taskCode} failed; see the first failed row for the detailed Oracle message.`,
          oracleProcessId: oracleResult.processId || null,
          oracleStatus: oracleResult.status || null,
          oracleReports: operationIndex === 0 ? oracleResult.reports || [] : [],
        })));
        updateMigrationProgress(plan.id, {
          currentItem: operations[0]?.configurationName || taskCode,
          oracleProcessId: oracleResult.processId,
          oracleStatus: oracleResult.status || "FAILED",
          message: error.message,
        });
      }

      const done = taskGroups.slice(0, index + 1).map(([code]) => code);
      updateMigrationProgress(plan.id, {
        completedItems: index + 1,
        successfulItems: done.filter((code) => statusFor(code).some((status) => status !== "FAILED")).length,
        failedItems: done.filter((code) => statusFor(code).includes("FAILED")).length,
      });
    }
  } catch (error) {
    // Connection or unexpected failure: never leave the plan in RUNNING.
    plan.status = executionResults.length ? "PARTIALLY_COMPLETED" : "FAILED";
    plan.executionResults = executionResults;
    plan.completedAt = new Date();
    await plan.save().catch(() => {});
    updateMigrationProgress(plan.id, { phase: plan.status.toLowerCase(), message: error.message });
    throw error;
  }

  const failed = executionResults.filter((item) => item.status === "FAILED").length;
  const succeeded = executionResults.filter((item) => item.status !== "FAILED").length;
  const withWarnings = executionResults.filter((item) => item.status === "SUCCESS_WITH_WARNINGS").length;

  plan.executionResults = executionResults;
  // Keep the counts of NO_CHANGE / SKIP rows that are no longer stored on the plan.
  const previousSummary = plan.summary || {};
  plan.summary = {
    ...summarizeOperations(plan.operations, { failed }),
    requested:
      previousSummary.requested ?? plan.operations.length,
    noChange: previousSummary.noChange || 0,
    skip: previousSummary.skip || 0,
    succeededWithWarnings: withWarnings,
  };

  plan.status =
    failed === 0
      ? "COMPLETED"
      : succeeded > 0
        ? "PARTIALLY_COMPLETED"
        : "FAILED";
  plan.completedAt = new Date();

  await writePlanReport(plan);
  await plan.save();

  await RunHistory.updateOne(
    { _id: plan.historyRunId, ownerId },
    {
      lifecycleStatus: plan.status,
      status: plan.status === "COMPLETED" ? "success" : plan.status === "PARTIALLY_COMPLETED" ? "partial" : "failed",
      resultSummary: plan.summary,
      outputFile: plan.reportFile,
      completedAt: plan.completedAt,
      errorMessage: failed
        ? `${failed} migration operations failed.`
        : withWarnings
          ? `${withWarnings} operations completed with Oracle warnings - review the report.`
          : null,
    }
  ).catch(() => {});

  const auditAction = plan.status === "COMPLETED"
    ? "MIGRATION_COMPLETED"
    : plan.status === "PARTIALLY_COMPLETED"
      ? "MIGRATION_PARTIAL"
      : "MIGRATION_FAILED";

  await writeAudit({
    ownerId,
    action: auditAction,
    status: auditStatusFor(plan.status),
    metadata: { migrationId: plan.id, summary: plan.summary, outputFile: plan.reportFile },
  });

  updateMigrationProgress(plan.id, {
    phase: plan.status.toLowerCase(),
    message: plan.status === "COMPLETED"
      ? withWarnings
        ? "Oracle completed the import with warnings. Review the ORACLE DETAILS sheet, then verify with Config Compare."
        : "Oracle completed the import. Verify the result with Config Compare."
      : plan.status === "PARTIALLY_COMPLETED"
        ? "Migration completed with some failed operations."
        : "Migration failed; Oracle did not complete any import operation.",
  });

  return plan;
}

module.exports = {
  createMigrationPlan,
  duplicateKeyBlockingErrors,
  executeMigrationPlan,
  isProtectedHost,
  listMigrationSources,
};
