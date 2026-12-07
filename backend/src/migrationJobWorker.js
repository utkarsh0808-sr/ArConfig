
const {
  beginOracleSubmission,
  cancelMigrationJob,
  claimNextMigrationJob,
  failMigrationJob,
  finishMigrationJob,
  heartbeatMigrationJob,
  isMigrationJobCancelled,
  makeWorkerId,
  markMigrationJobRecoveryRequired,
  updateTaskCheckpoint,
} = require("./migrationJobService");

const { createMigrationPlan } = require("./migrationService");
const { readMigrationWorkbook } = require("./migrationWorkbookStore");
const logger = require("./logger");

const POLL_INTERVAL_MS = 3000;
const HEARTBEAT_INTERVAL_MS = 20000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function recoveryError(message) {
  const error = new Error(message);
  error.code = "MIGRATION_RECOVERY_REQUIRED";
  return error;
}

function cancellationError(message = "Migration validation was cancelled.") {
  const error = new Error(message);
  error.code = "EXTRACTION_CANCELLED";
  return error;
}

function createJobCallbacks(job, workerId, state) {
  const jobId = String(job._id);

  return {
    onTaskStart: async (task, index) => {
      if (state.leaseLost) {
        throw new Error("Worker lease was lost.");
      }

      if (state.cancelRequested) {
        throw cancellationError();
      }

      const taskCode = String(task.code || task.name || `TASK_${index}`);

      const existing = (job.taskCheckpoints || []).find(
        (item) =>
          String(item.taskCode || "").toUpperCase() ===
          taskCode.toUpperCase()
      );

      if (
        existing &&
        ["SUBMITTING", "RUNNING"].includes(existing.status) &&
        !existing.oracleProcessId
      ) {
        throw recoveryError(
          `Task "${task.name || taskCode}" may already have been submitted to Oracle, but its process ID was not saved. Automatic resubmission has been stopped.`
        );
      }

      if (existing && existing.status === "COMPLETED") {
        throw recoveryError(
          `Task "${task.name || taskCode}" was already completed in a previous attempt. Automatic replay has been stopped to avoid duplicating its Oracle export.`
        );
      }

      if (existing?.oracleProcessId) {
        state.oracleSubmissionStarted = true;
        state.hasOracleProcessId = true;
      }

      await updateTaskCheckpoint(jobId, workerId, taskCode, {
        taskName: task.name || taskCode,
        taskIndex: index,
        status: "RUNNING",
        startedAt: new Date(),
      });

      state.progress = {
        ...state.progress,
        phase: "extracting",
        currentItem: task.name || taskCode,
        totalItems: state.totalItems,
        completedItems: state.completedItems,
        message: `Validating ${task.name || taskCode}...`,
      };

      return {
        oracleProcessId: existing?.oracleProcessId || null,
      };
    },


onBeforeProcessCreate: async ({ task } = {}) => {
  if (!task) {
    throw new Error(
      "Task information is missing before Oracle submission."
    );
  }

  if (state.leaseLost) {
    throw new Error("Worker lease was lost before Oracle submission.");
  }

  if (state.cancelRequested) {
    throw cancellationError();
  }

  const taskCode = String(task.code || task.name || "");

  if (!taskCode) {
    throw new Error("Task code is missing before Oracle submission.");
  }

  const submissionStarted = await beginOracleSubmission(
    jobId,
    workerId,
    taskCode
  );

  if (!submissionStarted) {
    const cancellationRequested = await isMigrationJobCancelled(
      jobId,
      workerId
    );

    if (cancellationRequested) {
      state.cancelRequested = true;
      throw cancellationError();
    }

    throw new Error(
      "Oracle submission was blocked because the worker lease or task checkpoint is no longer valid."
    );
  }

  // The atomic database gate succeeded. The Oracle POST may now begin.
  state.oracleSubmissionStarted = true;
},


    onProcessCreated: async ({ task, processId } = {}) => {
      if (!task || !processId) {
        throw new Error(
          "Oracle process checkpoint is missing task or process ID."
        );
      }

      await updateTaskCheckpoint(
        jobId,
        workerId,
        task.code || task.name,
        {
          status: "RUNNING",
          oracleProcessId: String(processId),
          oracleProcessCreatedAt: new Date(),
        }
      );

      state.oracleSubmissionStarted = true;
      state.hasOracleProcessId = true;
    },

    onTaskFinish: async (task, index, result) => {
      const taskCode = String(task.code || task.name || `TASK_${index}`);
      const succeeded = result?.status === "success";

      await updateTaskCheckpoint(jobId, workerId, taskCode, {
        status: succeeded ? "COMPLETED" : "FAILED",
        recordCount: Number(result?.recordCount || 0),
        errorMessage: result?.errorMessage || "",
        completedAt: new Date(),
      });

      // Preserve successful task history across the entire job.
      if (succeeded) {
        state.hasCompletedTasks = true;
      }

      // Do not clear hasOracleProcessId here. It is a permanent
      // safety flag for this job, not just the currently running export.
      state.oracleSubmissionStarted = false;

      state.completedItems += 1;

      state.progress = {
        ...state.progress,
        phase: "extracting",
        currentItem: task.name || taskCode,
        totalItems: state.totalItems,
        completedItems: state.completedItems,
        successfulItems:
          (state.progress.successfulItems || 0) + (succeeded ? 1 : 0),
        failedItems:
          (state.progress.failedItems || 0) + (succeeded ? 0 : 1),
        message: `Completed ${state.completedItems} of ${state.totalItems} validation tasks.`,
      };
    },

    shouldCancel: () => state.cancelRequested || state.leaseLost,
  };
}

async function processMigrationJob(job, workerId) {
  const jobId = String(job._id);

  const totalItems = Array.isArray(job.input?.body?.tasks)
    ? job.input.body.tasks.length
    : 0;

  const existingCheckpoints = job.taskCheckpoints || [];

  const state = {
    leaseLost: false,
    cancelRequested: Boolean(job.cancelRequested),

    oracleSubmissionStarted: existingCheckpoints.some(
      (item) =>
        item.status === "SUBMITTING" ||
        Boolean(item.oracleProcessId)
    ),

    // This remains true even after an Oracle export finishes.
    hasOracleProcessId: existingCheckpoints.some(
      (item) => Boolean(item.oracleProcessId)
    ),

    // Completed task history must survive worker retries.
    hasCompletedTasks: existingCheckpoints.some(
      (item) => item.status === "COMPLETED"
    ),

    totalItems,
    completedItems: existingCheckpoints.filter(
      (item) =>
        item.status === "COMPLETED" || item.status === "FAILED"
    ).length,

    progress: {
      phase: "starting",
      totalItems,
      completedItems: 0,
      successfulItems: 0,
      failedItems: 0,
      message: "Starting migration validation...",
      items: [],
    },
  };

  let heartbeatBusy = false;

  const heartbeat = setInterval(async () => {
    if (heartbeatBusy || state.leaseLost) return;

    heartbeatBusy = true;

    try {
      state.cancelRequested = await isMigrationJobCancelled(
        jobId,
        workerId
      );

      if (state.cancelRequested) {
        logger.info(`Migration job ${jobId}: cancellation requested.`);
      }

      const renewed = await heartbeatMigrationJob(
        jobId,
        workerId,
        state.progress
      );

      if (!renewed) {
        state.leaseLost = true;
        logger.error(`Migration job ${jobId}: worker lease was lost.`);
      }
    } catch (error) {
      state.leaseLost = true;

      logger.error(
        `Migration job ${jobId}: heartbeat failed; stopping worker for safety: ${error.message}`
      );
    } finally {
      heartbeatBusy = false;
    }
  }, HEARTBEAT_INTERVAL_MS);

  try {
    if (state.cancelRequested) {
      throw cancellationError();
    }

    const input = job.input || {};
    const body = input.body;

    if (!body || typeof body !== "object") {
      throw new Error(
        "Migration job is missing its validation request data."
      );
    }

    let sourceBuffer;

    if (job.sourceType === "WORKBOOK") {
      if (!input.workbookFileId) {
        throw new Error(
          "Migration job is missing its uploaded workbook reference."
        );
      }

      sourceBuffer = await readMigrationWorkbook(
        input.workbookFileId,
        job.ownerId
      );
    }

    if (state.cancelRequested || state.leaseLost) {
      throw state.cancelRequested
        ? cancellationError()
        : new Error("Worker lease was lost.");
    }

    const jobCallbacks = createJobCallbacks(job, workerId, state);

    const plan = await createMigrationPlan({
      ownerId: job.ownerId,
      requestedBy: input.requestedBy || "",
      body,
      sourceBuffer,
      sourceFilename: input.sourceFilename || "",
      jobCallbacks,
    });

    if (state.leaseLost) {
      throw new Error(
        "Worker lease was lost before validation could finish."
      );
    }

    if (state.cancelRequested) {
      throw cancellationError();
    }

    const finished = await finishMigrationJob(
      jobId,
      workerId,
      plan.id
    );

    if (!finished) {
      throw new Error(
        "Could not mark migration validation job as completed."
      );
    }

    logger.info(`Migration validation job ${jobId} completed.`);
  } catch (error) {
    if (state.leaseLost) {
      logger.error(
        `Migration job ${jobId} stopped because its worker lease was lost.`
      );
      return;
    }

    if (error.code === "EXTRACTION_CANCELLED") {
      // Any uncertain submission, recorded Oracle process ID,
      // or previously completed task requires manual recovery.
      if (
        state.oracleSubmissionStarted ||
        state.hasOracleProcessId ||
        state.hasCompletedTasks
      ) {
        let reason;

        if (state.oracleSubmissionStarted) {
          reason =
            "Cancellation was requested after an Oracle export submission had started or may have been accepted. The Oracle process was not stopped. Check its status before attempting recovery.";
        } else if (state.hasOracleProcessId) {
          reason =
            "Cancellation was requested after an Oracle process ID had been recorded. Review the Oracle process and task checkpoints before attempting recovery.";
        } else {
          reason =
            "Cancellation was requested after one or more earlier tasks had completed successfully. Automatic replay has been stopped to avoid repeating completed Oracle exports. Review the task checkpoints before attempting recovery.";
        }

        const marked = await markMigrationJobRecoveryRequired(
          jobId,
          workerId,
          reason
        );

        if (!marked) {
          logger.error(
            `Migration job ${jobId}: recovery-required state could not be saved because its worker lease was lost.`
          );
        } else {
          logger.warn(
            `Migration job ${jobId}: cancellation requires manual recovery. The Oracle process was not stopped.`
          );
        }

        return;
      }

      const cancelled = await cancelMigrationJob(
        jobId,
        workerId,
        error.message
      );

      if (!cancelled) {
        logger.error(
          `Migration job ${jobId}: cancellation could not be saved because its worker lease was lost or cancellation state changed.`
        );
      } else {
        logger.info(`Migration job ${jobId} cancelled.`);
      }

      return;
    }

    if (
      error.code === "ORACLE_SUBMISSION_UNCERTAIN" ||
      error.code === "MIGRATION_RECOVERY_REQUIRED"
    ) {
      const marked = await markMigrationJobRecoveryRequired(
        jobId,
        workerId,
        error.message
      );

      if (!marked) {
        logger.error(
          `Migration job ${jobId}: recovery-required state could not be saved because its worker lease was lost.`
        );
      } else {
        logger.error(
          `Migration job ${jobId} requires recovery: ${error.message}`
        );
      }

      return;
    }

    const failed = await failMigrationJob(jobId, workerId, error);

    if (!failed) {
      logger.error(
        `Migration job ${jobId}: failure could not be saved because its worker lease was lost.`
      );
    }

    logger.error(
  `Migration validation job ${jobId} failed: ${error.stack || error.message}`
);
  } finally {
    clearInterval(heartbeat);
  }
}

async function runWorker() {
  const workerId = makeWorkerId();

  logger.info(`Migration validation worker started: ${workerId}`);

  while (true) {
    try {
      const job = await claimNextMigrationJob(workerId);

      if (!job) {
        await sleep(POLL_INTERVAL_MS);
        continue;
      }

      logger.info(`Claimed migration validation job ${job._id}.`);

      await processMigrationJob(job, workerId);
    } catch (error) {
      logger.error(`Migration worker loop error: ${error.message}`);
      await sleep(POLL_INTERVAL_MS);
    }
  }
}

let workerStarted = false;

function startMigrationJobWorker() {
  if (workerStarted) return;

  workerStarted = true;

  runWorker().catch((error) => {
    logger.error(
      `Migration worker stopped unexpectedly: ${error.message}`
    );
    workerStarted = false;
  });
}

module.exports = { startMigrationJobWorker };
