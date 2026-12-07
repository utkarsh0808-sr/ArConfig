
const crypto = require("crypto");
const mongoose = require("mongoose");
const MigrationJob = require("./models/MigrationJob");

const LEASE_DURATION_MS = 60 * 1000;

// A task in any of these states means that the job must not be
// automatically treated as safely cancelled or replayed.
const RECOVERY_CHECKPOINT_STATUSES = [
  "SUBMITTING",
  "RUNNING",
  "COMPLETED",
];

// An Oracle process ID means that Oracle may still be processing
// the export, regardless of the checkpoint's current status.
const RECOVERY_CHECKPOINT_MATCH = {
  $or: [
    {
      status: { $in: RECOVERY_CHECKPOINT_STATUSES },
    },
    {
      oracleProcessId: {
        $exists: true,
        $nin: [null, ""],
      },
    },
  ],
};

function makeWorkerId() {
  return `${process.pid}-${crypto.randomUUID()}`;
}

function publicJob(job) {
  if (!job) return null;

  return {
    id: String(job._id),
    status: job.status,
    sourceType: job.sourceType,
    progress: job.progress || {},
    resultPlanId: job.resultPlanId
      ? String(job.resultPlanId)
      : null,
    error: job.error || "",
    recoveryRequiredReason: job.recoveryRequiredReason || "",
    taskCheckpoints: Array.isArray(job.taskCheckpoints)
      ? job.taskCheckpoints.map((task) => ({
          taskCode: task.taskCode || "",
          status: task.status || "",
          recordCount: Number(task.recordCount || 0),
          errorMessage: task.errorMessage || "",
          oracleProcessId: task.oracleProcessId || "",
          completedAt: task.completedAt || null,
        }))
      : [],
    attempts: job.attempts || 0,
    maxAttempts: job.maxAttempts || 3,
    cancelRequested: Boolean(job.cancelRequested),
    startedAt: job.startedAt || null,
    completedAt: job.completedAt || null,
    createdAt: job.createdAt || null,
    updatedAt: job.updatedAt || null,
  };
}

async function createMigrationJob({ ownerId, sourceType, input }) {
  if (!ownerId) {
    throw new Error("Migration job owner is required.");
  }

  if (!["EXTRACTION", "WORKBOOK"].includes(sourceType)) {
    throw new Error("Invalid migration job source type.");
  }

  if (!input || typeof input !== "object") {
    throw new Error("Migration job input is required.");
  }

  const job = await MigrationJob.create({
    ownerId: String(ownerId),
    sourceType,
    input,
    status: "PENDING",
    progress: {
      phase: "queued",
      totalItems: 0,
      completedItems: 0,
      successfulItems: 0,
      failedItems: 0,
      message: "Validation job is queued.",
      items: [],
    },
    taskCheckpoints: [],
    attempts: 0,
    maxAttempts: 3,
    cancelRequested: false,
  });

  return publicJob(job);
}

async function getMigrationJob(ownerId, jobId) {
  if (!ownerId || !jobId || !mongoose.isValidObjectId(jobId)) {
    return null;
  }

  const job = await MigrationJob.findOne({
    _id: jobId,
    ownerId: String(ownerId),
  }).select("+ownerId");

  return publicJob(job);
}

async function claimNextMigrationJob(workerId) {
  if (!workerId) {
    throw new Error("Worker ID is required.");
  }

  const now = new Date();

  // Cancel queued jobs before they can be claimed.
  await MigrationJob.updateMany(
    {
      status: "PENDING",
      cancelRequested: true,
    },
    {
      $set: {
        status: "CANCELLED",
        completedAt: now,
        leaseExpiresAt: null,
        "progress.phase": "cancelled",
        "progress.message":
          "Validation was cancelled before processing started.",
      },
    }
  );

  // A running job with an uncertain or completed task must not be
  // marked CANCELLED after its worker lease expires. The Oracle export
  // may still be running, or an earlier task may already have finished.
  //
  // A stored Oracle process ID requires recovery even if the checkpoint
  // status is FAILED.
  await MigrationJob.updateMany(
    {
      status: "RUNNING",
      cancelRequested: true,
      leaseExpiresAt: { $lte: now },
      taskCheckpoints: {
        $elemMatch: RECOVERY_CHECKPOINT_MATCH,
      },
    },
    {
      $set: {
        status: "RECOVERY_REQUIRED",
        recoveryRequiredReason:
          "Cancellation was requested after a task had started, may have been submitted to Oracle, or had already completed. An Oracle process ID or previous task activity was recorded. Check Oracle process status and task checkpoints before attempting recovery.",
        completedAt: now,
        leaseExpiresAt: null,
        "progress.phase": "recovery_required",
        "progress.message":
          "Cancellation requested, but previous task activity requires manual recovery.",
      },
    }
  );

  // Only jobs with no task checkpoints indicating started, uncertain,
  // completed, or Oracle-submitted work can safely become CANCELLED.
  await MigrationJob.updateMany(
    {
      status: "RUNNING",
      cancelRequested: true,
      leaseExpiresAt: { $lte: now },
      $nor: [
        {
          taskCheckpoints: {
            $elemMatch: RECOVERY_CHECKPOINT_MATCH,
          },
        },
      ],
    },
    {
      $set: {
        status: "CANCELLED",
        completedAt: now,
        leaseExpiresAt: null,
        "progress.phase": "cancelled",
        "progress.message":
          "Validation was cancelled after the worker stopped, before any task submission or completion was checkpointed.",
      },
    }
  );

  // Jobs that exhausted their retry allowance must not remain RUNNING.
  await MigrationJob.updateMany(
    {
      attempts: { $gte: 1 },
      $expr: { $gte: ["$attempts", "$maxAttempts"] },
      $or: [
        { status: "PENDING" },
        {
          status: "RUNNING",
          leaseExpiresAt: { $lte: now },
        },
      ],
    },
    {
      $set: {
        status: "RECOVERY_REQUIRED",
        recoveryRequiredReason:
          "The maximum number of automatic recovery attempts has been reached.",
        leaseExpiresAt: null,
        "progress.phase": "recovery_required",
        "progress.message":
          "Automatic retries exhausted; manual recovery is required.",
      },
    }
  );

  const leaseExpiresAt = new Date(
    now.getTime() + LEASE_DURATION_MS
  );

  const job = await MigrationJob.findOneAndUpdate(
    {
      cancelRequested: { $ne: true },
      $expr: {
        $lt: ["$attempts", "$maxAttempts"],
      },
      $or: [
        { status: "PENDING" },
        {
          status: "RUNNING",
          leaseExpiresAt: { $lte: now },
        },
      ],
    },
    {
      $set: {
        status: "RUNNING",
        worker: workerId,
        leaseExpiresAt,
        lastHeartbeatAt: now,
        startedAt: now,
        error: "",
      },
      $inc: { attempts: 1 },
    },
    {
      new: true,
      sort: { createdAt: 1 },
    }
  ).select("+ownerId");

  return job;
}

async function heartbeatMigrationJob(jobId, workerId, progress) {
  const now = new Date();

  const update = {
    lastHeartbeatAt: now,
    leaseExpiresAt: new Date(
      now.getTime() + LEASE_DURATION_MS
    ),
  };

  if (progress && typeof progress === "object") {
    update.progress = progress;
  }

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
    },
    { $set: update }
  );

  return result.modifiedCount === 1;
}

async function beginOracleSubmission(
  jobId,
  workerId,
  taskCode
) {
  if (!taskCode) {
    throw new Error("Task code is required before Oracle submission.");
  }

  const now = new Date();
  const code = String(taskCode);

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
      cancelRequested: { $ne: true },
      taskCheckpoints: {
        $elemMatch: {
          taskCode: code,
        },
      },
    },
    {
      $set: {
        "taskCheckpoints.$[task].status": "SUBMITTING",
        "taskCheckpoints.$[task].submissionStartedAt": now,
        "taskCheckpoints.$[task].updatedAt": now,
      },
    },
    {
      arrayFilters: [
        {
          "task.taskCode": code,
        },
      ],
    }
  );

  return result.modifiedCount === 1;
}

async function updateTaskCheckpoint(
  jobId,
  workerId,
  taskCode,
  checkpoint
) {
  if (!taskCode || !checkpoint) {
    throw new Error("Task code and checkpoint are required.");
  }

  const now = new Date();

  const job = await MigrationJob.findOne({
    _id: jobId,
    status: "RUNNING",
    worker: workerId,
    leaseExpiresAt: { $gt: now },
  }).select("+ownerId");

  if (!job) {
    throw new Error("Job lease was lost; checkpoint was not saved.");
  }

  const checkpoints = Array.isArray(job.taskCheckpoints)
    ? [...job.taskCheckpoints]
    : [];

  const index = checkpoints.findIndex(
    (item) =>
      String(item.taskCode || "").toUpperCase() ===
      String(taskCode).toUpperCase()
  );

  const nextCheckpoint = {
    ...(index >= 0 ? checkpoints[index] : {}),
    ...checkpoint,
    taskCode: String(taskCode),
    updatedAt: now,
  };

  if (index >= 0) {
    checkpoints[index] = nextCheckpoint;
  } else {
    checkpoints.push(nextCheckpoint);
  }

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: new Date() },
    },
    { $set: { taskCheckpoints: checkpoints } }
  );

  if (result.modifiedCount !== 1) {
    throw new Error(
      "Job lease was lost before checkpoint could be saved."
    );
  }

  return nextCheckpoint;
}

async function finishMigrationJob(
  jobId,
  workerId,
  resultPlanId
) {
  const now = new Date();

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
    },
    {
      $set: {
        status: "COMPLETED",
        resultPlanId: resultPlanId || null,
        completedAt: now,
        leaseExpiresAt: null,
        lastHeartbeatAt: now,
        "progress.phase": "completed",
        "progress.message":
          "Migration validation completed.",
      },
    }
  );

  return result.modifiedCount === 1;
}

async function failMigrationJob(jobId, workerId, error) {
  const now = new Date();

  const message = String(
    error?.message || error || "Migration validation failed."
  );

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
    },
    {
      $set: {
        status: "FAILED",
        error: message,
        completedAt: now,
        leaseExpiresAt: null,
        lastHeartbeatAt: now,
        "progress.phase": "failed",
        "progress.message": message,
      },
    }
  );

  return result.modifiedCount === 1;
}

async function markMigrationJobRecoveryRequired(
  jobId,
  workerId,
  reason
) {
  const now = new Date();

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
    },
    {
      $set: {
        status: "RECOVERY_REQUIRED",
        recoveryRequiredReason: String(
          reason || "Manual recovery is required."
        ),
        leaseExpiresAt: null,
        lastHeartbeatAt: now,
        "progress.phase": "recovery_required",
        "progress.message":
          "Validation paused; recovery is required.",
      },
    }
  );

  return result.modifiedCount === 1;
}

async function cancelMigrationJob(jobId, workerId, reason) {
  const now = new Date();

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      status: "RUNNING",
      worker: workerId,
      leaseExpiresAt: { $gt: now },
      cancelRequested: true,
    },
    {
      $set: {
        status: "CANCELLED",
        error: "",
        completedAt: now,
        leaseExpiresAt: null,
        lastHeartbeatAt: now,
        "progress.phase": "cancelled",
        "progress.message":
          reason || "Migration validation was cancelled.",
      },
    }
  );

  return result.modifiedCount === 1;
}

async function requestMigrationJobCancellation(ownerId, jobId) {
  if (!ownerId || !jobId || !mongoose.isValidObjectId(jobId)) {
    return false;
  }

  const result = await MigrationJob.updateOne(
    {
      _id: jobId,
      ownerId: String(ownerId),
      status: { $in: ["PENDING", "RUNNING"] },
    },
    { $set: { cancelRequested: true } }
  );

  return result.modifiedCount === 1;
}

async function isMigrationJobCancelled(jobId, workerId) {
  const job = await MigrationJob.findOne({
    _id: jobId,
    status: "RUNNING",
    worker: workerId,
  }).select("cancelRequested");

  return !job || job.cancelRequested === true;
}

module.exports = {
  beginOracleSubmission,
  cancelMigrationJob,
  claimNextMigrationJob,
  createMigrationJob,
  failMigrationJob,
  finishMigrationJob,
  getMigrationJob,
  heartbeatMigrationJob,
  isMigrationJobCancelled,
  makeWorkerId,
  markMigrationJobRecoveryRequired,
  publicJob,
  requestMigrationJobCancellation,
  updateTaskCheckpoint,
};
