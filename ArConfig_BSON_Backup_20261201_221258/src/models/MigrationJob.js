
const mongoose = require("mongoose");

const MigrationJobSchema = new mongoose.Schema(
  {
    ownerId: {
      type: String,
      required: true,
      index: true,
      select: false,
    },

    status: {
      type: String,
      enum: [
        "PENDING",
        "RUNNING",
        "COMPLETED",
        "FAILED",
        "CANCELLED",
        "RECOVERY_REQUIRED",
      ],
      default: "PENDING",
      index: true,
    },

    sourceType: {
      type: String,
      enum: ["EXTRACTION", "WORKBOOK"],
      required: true,
    },

    // Store only non-secret request options and connection IDs here.
    // Never store passwords, access tokens, or session credentials.
    input: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },

    progress: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({
        phase: "queued",
        totalItems: 0,
        completedItems: 0,
        successfulItems: 0,
        failedItems: 0,
        message: "Waiting for validation worker...",
        items: [],
      }),
    },

    // One checkpoint per selected configuration task.
    // ZIP data belongs in GridFS, not inside this document.
    taskCheckpoints: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },

    resultPlanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "MigrationPlan",
      default: null,
    },

    error: {
      type: String,
      default: "",
    },

    recoveryRequiredReason: {
      type: String,
      default: "",
    },

    worker: {
      type: String,
      default: "",
    },

    leaseExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },

    lastHeartbeatAt: {
      type: Date,
      default: null,
    },

    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },

    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
    },

    cancelRequested: {
      type: Boolean,
      default: false,
    },

    startedAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    createdAt: {
      type: Date,
      default: Date.now,
      index: true,
    },

    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    minimize: false,
  }
);

MigrationJobSchema.index({
  status: 1,
  leaseExpiresAt: 1,
  createdAt: 1,
});

MigrationJobSchema.pre("save", function updateTimestamp(next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model("MigrationJob", MigrationJobSchema);
