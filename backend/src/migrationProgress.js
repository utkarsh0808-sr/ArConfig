/**
 * In-memory migration progress (owner-scoped, evicted after 6 hours).
 * For multi-instance deployments move this into the Job model (models/Job.js).
 */
const PROGRESS_TTL_MS = 6 * 60 * 60 * 1000;
const progressById = new Map();

function startMigrationProgress(id, seed = {}) {
  const progress = {
    id,
    phase: "validating",
    totalItems: 0,
    completedItems: 0,
    successfulItems: 0,
    failedItems: 0,
    message: "Preparing migration validation...",
    items: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...seed,
  };
  progressById.set(id, progress);
  return progress;
}

function updateMigrationProgress(id, patch = {}) {
  const current = progressById.get(id) || { id };
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  progressById.set(id, next);
  return next;
}

function getMigrationProgress(id, ownerId) {
  const progress = progressById.get(id);
  if (!progress) return null;
  if (ownerId !== undefined && progress.ownerId !== ownerId) return null;
  const { ownerId: _owner, ...visible } = progress;
  return visible;
}

setInterval(() => {
  const cutoff = Date.now() - PROGRESS_TTL_MS;
  for (const [id, progress] of progressById) {
    if (new Date(progress.updatedAt).getTime() < cutoff) progressById.delete(id);
  }
}, 30 * 60 * 1000).unref();

module.exports = { getMigrationProgress, startMigrationProgress, updateMigrationProgress };
