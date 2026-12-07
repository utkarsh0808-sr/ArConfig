
const { getSession } = require("../sessionStore");
const { errorResponse, AppError } = require("../errors");
const { writeAudit } = require("../auditService");
const { getMigrationProgress } = require("../migrationProgress");

const MigrationPlan = require("../models/MigrationPlan");

const {
  createMigrationJob,
  getMigrationJob,
  requestMigrationJobCancellation,
} = require("../migrationJobService");

const {
  storeMigrationWorkbook,
} = require("../migrationWorkbookStore");

const {
  executeMigrationPlan,
  listMigrationSources,
} = require("../migrationService");

function authenticationError(res) {
  return res.status(401).json({
    error: "Sign in again before migration.",
    code: "AUTHENTICATION_FAILED",
  });
}

function downloadUrl(plan) {
  return plan?.reportFile
    ? `/api/reports/${encodeURIComponent(plan.reportFile)}`
    : "";
}

async function sources(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const items = await listMigrationSources(session.ownerId);
    return res.json({ sources: items });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

// Queue validation for an existing extraction.
async function validateExisting(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const job = await createMigrationJob({
      ownerId: session.ownerId,
      sourceType: "EXTRACTION",
      input: {
        body: req.body || {},
        requestedBy: session.cfg.username,
      },
    });

    await writeAudit({
      ownerId: session.ownerId,
      action: "MIGRATION_VALIDATION_QUEUED",
      metadata: {
        jobId: job.id,
        sourceType: "EXTRACTION",
        destinationConnectionId:
          req.body?.destinationConnectionId || "",
      },
    });

    return res.status(202).json({
      job,
      message: "Migration validation has been queued.",
    });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

// Store the uploaded workbook in GridFS, then queue validation.
async function validateWorkbook(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const sourceBuffer = Buffer.isBuffer(req.body) ? req.body : null;

    if (!sourceBuffer?.length) {
      throw new AppError(
        "INVALID_WORKBOOK",
        "Upload a .xlsx workbook to validate."
      );
    }

    const sourceFilename = req.get("x-file-name") || "uploaded.xlsx";

    let body;

    try {
      body = JSON.parse(req.get("x-migration-options") || "{}");
    } catch {
      throw new AppError(
        "INVALID_MIGRATION_OPTIONS",
        "The migration options are not valid JSON."
      );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new AppError(
        "INVALID_MIGRATION_OPTIONS",
        "The migration options must be a JSON object."
      );
    }

    const storedWorkbook = await storeMigrationWorkbook(
      sourceBuffer,
      sourceFilename,
      session.ownerId
    );

    const job = await createMigrationJob({
      ownerId: session.ownerId,
      sourceType: "WORKBOOK",
      input: {
        body,
        requestedBy: session.cfg.username,
        workbookFileId: String(storedWorkbook.fileId),
        sourceFilename: storedWorkbook.filename,
      },
    });

    await writeAudit({
      ownerId: session.ownerId,
      action: "MIGRATION_VALIDATION_QUEUED",
      metadata: {
        jobId: job.id,
        sourceType: "WORKBOOK",
        filename: storedWorkbook.filename,
        destinationConnectionId: body.destinationConnectionId || "",
      },
    });

    return res.status(202).json({
      job,
      message: "Workbook validation has been queued.",
    });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

// Retrieve a job belonging to the signed-in owner.
async function getJob(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const job = await getMigrationJob(session.ownerId, req.params.id);

    if (!job) {
      return res.status(404).json({
        error: "Migration validation job not found.",
        code: "INVALID_MIGRATION_SOURCE",
      });
    }

    let plan = null;
    let planDownloadUrl = "";

    if (job.resultPlanId) {
      plan = await MigrationPlan.findOne({
        _id: job.resultPlanId,
        ownerId: session.ownerId,
      });

      if (plan) {
        planDownloadUrl = downloadUrl(plan);
      }
    }

    return res.json({
      job,
      plan,
      downloadUrl: planDownloadUrl,
    });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

// Request cancellation of a pending or running validation job.
async function cancelJob(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const cancelled = await requestMigrationJobCancellation(
      session.ownerId,
      req.params.id
    );

    if (!cancelled) {
      return res.status(404).json({
        error: "Migration job not found or cannot be cancelled.",
        code: "INVALID_MIGRATION_SOURCE",
      });
    }

    const job = await getMigrationJob(session.ownerId, req.params.id);

    return res.json({
      job,
      message: "Migration job cancellation requested.",
    });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

async function getPlan(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    const plan = await MigrationPlan.findOne({
      _id: req.params.id,
      ownerId: session.ownerId,
    });

    if (!plan) {
      return res.status(404).json({
        error: "Migration plan not found.",
        code: "INVALID_MIGRATION_SOURCE",
      });
    }

    return res.json({
      plan,
      downloadUrl: downloadUrl(plan),
    });
  } catch (error) {
    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

// Existing migration execution progress endpoint.
function progress(req, res) {
  const session = getSession(req);
  const value = getMigrationProgress(req.params.id, session?.ownerId);

  if (!value) {
    return res.status(404).json({
      error: "Migration progress not found.",
      code: "INVALID_MIGRATION_SOURCE",
    });
  }

  return res.json(value);
}

async function execute(req, res) {
  const session = getSession(req);
  if (!session) return authenticationError(res);

  try {
    await writeAudit({
      ownerId: session.ownerId,
      action: "MIGRATION_STARTED",
      metadata: { migrationId: req.params.id },
    });

    const plan = await executeMigrationPlan({
      ownerId: session.ownerId,
      planId: req.params.id,
      confirmationText: req.body?.confirmationText || "",
    });

    return res.json({
      plan,
      downloadUrl: downloadUrl(plan),
    });
  } catch (error) {
    await writeAudit({
      ownerId: session.ownerId,
      action: "MIGRATION_FAILED",
      status: "FAILED",
      metadata: {
        migrationId: req.params.id,
        errorCode: error.code || "MIGRATION_EXECUTION_FAILED",
        message: error.message,
      },
    });

    const response = errorResponse(error);
    return res.status(response.status).json(response.body);
  }
}

module.exports = {
  cancelJob,
  execute,
  getJob,
  getPlan,
  progress,
  sources,
  validateExisting,
  validateWorkbook,
};
