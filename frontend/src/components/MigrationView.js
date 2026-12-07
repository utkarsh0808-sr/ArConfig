
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import axios from "axios";

function key(task) {
  return task.code || task.name;
}

function count(plan, name) {
  return plan?.summary?.[name] || 0;
}

function readStoredState(name, fallback) {
  try {
    const stored = localStorage.getItem(name);
    return stored ? JSON.parse(stored) : fallback;
  } catch {
    return fallback;
  }
}

function useStoredState(name, fallback) {
  const [value, setValue] = useState(() =>
    readStoredState(name, fallback)
  );

  useEffect(() => {
    localStorage.setItem(name, JSON.stringify(value));
  }, [name, value]);

  return [value, setValue];
}

function MigrationView({
  offerings,
  addLog,
  refreshHistory,
  onOpenSettings,
}) {
  const [connections, setConnections] = useState([]);
  const [sources, setSources] = useState([]);

  const [sourceType, setSourceType] = useStoredState(
    "arconfig.migration.sourceType",
    "EXTRACTION"
  );

  const [sourceRunId, setSourceRunId] = useStoredState(
    "arconfig.migration.sourceRunId",
    ""
  );

  const [workbook, setWorkbook] = useState(null);

  const [destinationId, setDestinationId] = useStoredState(
    "arconfig.migration.destinationId",
    ""
  );

  const [offering, setOffering] = useStoredState(
    "arconfig.migration.offering",
    null
  );

  const [areas, setAreas] = useStoredState(
    "arconfig.migration.areas",
    []
  );

  const [area, setArea] = useStoredState(
    "arconfig.migration.area",
    null
  );

  const [taskSource, setTaskSource] = useStoredState(
    "arconfig.migration.taskSource",
    "area"
  );

  const [taskSearch, setTaskSearch] = useStoredState(
    "arconfig.migration.taskSearch",
    ""
  );

  const [tasks, setTasks] = useStoredState(
    "arconfig.migration.tasks",
    []
  );

  const [selected, setSelected] = useStoredState(
    "arconfig.migration.selected",
    []
  );

  const [orgCodes, setOrgCodes] = useStoredState(
    "arconfig.migration.orgCodes",
    ""
  );

  const [allowRevisionMismatch, setAllowRevisionMismatch] =
    useStoredState(
      "arconfig.migration.allowRevisionMismatch",
      false
    );

  const [busy, setBusy] = useState(false);
  const [resumeRequested, setResumeRequested] = useState(false);

  const [activeJobId, setActiveJobId] = useStoredState(
    "arconfig.migration.activeJobId",
    ""
  );

  const activeMonitorRef = useRef("");

  const [message, setMessage] = useState(null);
  const [catalogNote, setCatalogNote] = useState("");
  const [plan, setPlan] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState("");
  const [confirmationText, setConfirmationText] = useState("");
  const [executionProgress, setExecutionProgress] = useState(null);

  const [taskCheckpoints, setTaskCheckpoints] = useStoredState(
    "arconfig.migration.taskCheckpoints",
    []
  );

  // Clear only the known stale job reference from browser storage.
  // This does not delete or modify any MongoDB job.
  useEffect(() => {
    if (activeJobId === "6b00ce9fec4cda087033caeb") {
      setActiveJobId("");

      setMessage({
        type: "info",
        text: "An old migration job reference was cleared. No new validation has been started.",
      });
    }
  }, [activeJobId, setActiveJobId]);

  const selectedTasks = useMemo(
    () => tasks.filter((task) => selected.includes(key(task))),
    [tasks, selected]
  );

  const destination = connections.find(
    (item) => item._id === destinationId
  );

  const isProductionDestination =
    String(destination?.environmentType || "").toUpperCase() ===
    "PROD";

  const exactConfirmation = destination
    ? `MIGRATE TO ${destination.name}`
    : "";

  const blockers = plan?.blockingErrors || [];
  const warnings = plan?.warnings || [];
  const previewRows = (plan?.operations || []).slice(0, 600);

  const actionCount =
    count(plan, "create") + count(plan, "update");

  const noChanges = Boolean(
    plan && !blockers.length && actionCount === 0
  );

  const executionFailed = [
    "FAILED",
    "PARTIALLY_COMPLETED",
  ].includes(plan?.status);

  const executionCompleted =
    plan?.status === "COMPLETED" &&
    Boolean(plan?.executionResults?.length);

  const summaryItems = [
    [
      executionFailed || executionCompleted
        ? "Planned Create"
        : "Create",
      count(plan, "create"),
      "create",
    ],
    [
      executionFailed || executionCompleted
        ? "Planned Update"
        : "Update",
      count(plan, "update"),
      "update",
    ],
    ["Unchanged", count(plan, "noChange"), "unchanged"],
    ["Skipped", count(plan, "skip"), "skipped"],
    ["Unsupported", count(plan, "unsupported"), "unsupported"],
    ...(count(plan, "failed")
      ? [["Failed", count(plan, "failed"), "failed"]]
      : []),
  ];

  useEffect(() => {
    axios
      .get("/api/environments")
      .then((response) =>
        setConnections(response.data.connections || [])
      )
      .catch((error) =>
        setMessage({
          type: "error",
          text: error.response?.data?.error || error.message,
        })
      );

    axios
      .get("/api/migration/sources")
      .then((response) =>
        setSources(response.data.sources || [])
      )
      .catch(() => setSources([]));
  }, []);

  useEffect(() => {
    if (isProductionDestination && allowRevisionMismatch) {
      setAllowRevisionMismatch(false);
    }
  }, [
    allowRevisionMismatch,
    isProductionDestination,
    setAllowRevisionMismatch,
  ]);

  const selectOffering = async (event) => {
    const next =
      offerings.find(
        (item) => item.code === event.target.value
      ) || null;

    setOffering(next);
    setArea(null);
    setAreas([]);
    setTasks([]);
    setSelected([]);
    setCatalogNote("");
    setPlan(null);
    setDownloadUrl("");

    if (!next) return;

    setBusy(true);

    try {
      const response = await axios.post(
        "/api/setup/functional-areas",
        { offering: next }
      );

      setAreas(response.data.functionalAreas || []);
    } catch (error) {
      setMessage({
        type: "error",
        text: error.response?.data?.error || error.message,
      });
    } finally {
      setBusy(false);
    }
  };

  const selectArea = async (event) => {
    const next =
      areas.find(
        (item) => item.code === event.target.value
      ) || null;

    setArea(next);
    setTasks([]);
    setSelected([]);
    setCatalogNote("");
    setPlan(null);
    setDownloadUrl("");

    if (!next) return;

    setBusy(true);

    try {
      const response = await axios.post(
        "/api/setup/area-tasks",
        {
          functionalAreaCode: next.code,
          functionalAreaName: next.name,
        }
      );

      const nextTasks = response.data.tasks || [];

      setTasks(nextTasks);

      setSelected(
        nextTasks
          .filter(
            (task) =>
              task.available !== false &&
              task.exportSupported
          )
          .map(key)
      );

      setCatalogNote(response.data.note || "");
    } catch (error) {
      setMessage({
        type: "error",
        text: error.response?.data?.error || error.message,
      });
    } finally {
      setBusy(false);
    }
  };

  const changeTaskSource = (source) => {
    setTaskSource(source);
    setTasks([]);
    setSelected([]);
    setCatalogNote("");
    setMessage(null);
    setPlan(null);
    setDownloadUrl("");

    if (source === "area" && area) {
      setBusy(true);

      axios
        .post("/api/setup/area-tasks", {
          functionalAreaCode: area.code,
          functionalAreaName: area.name,
        })
        .then((response) => {
          const nextTasks = response.data.tasks || [];

          setTasks(nextTasks);

          setSelected(
            nextTasks
              .filter(
                (task) =>
                  task.available !== false &&
                  task.exportSupported
              )
              .map(key)
          );

          setCatalogNote(response.data.note || "");
        })
        .catch((error) =>
          setMessage({
            type: "error",
            text: error.response?.data?.error || error.message,
          })
        )
        .finally(() => setBusy(false));
    }
  };

  const searchTasks = async (event) => {
    event.preventDefault();

    const search = taskSearch.trim();

    if (search.length < 2) {
      setMessage({
        type: "error",
        text: "Enter at least two characters of a task name.",
      });
      return;
    }

    setBusy(true);
    setMessage(null);
    setCatalogNote("");
    setPlan(null);
    setDownloadUrl("");

    try {
      const response = await axios.post(
        "/api/setup/task-search",
        { search }
      );

      const results = response.data.tasks || [];

      setTasks((currentTasks) => {
        const selectedKeys = new Set(selected);

        const retainedSelections = currentTasks.filter(
          (task) => selectedKeys.has(key(task))
        );

        const merged = new Map();

        for (const task of [...retainedSelections, ...results]) {
          merged.set(key(task), task);
        }

        return Array.from(merged.values());
      });

      setCatalogNote(
        results.length
          ? `Found ${results.length} exact Oracle task definitions matching “${search}”. Previously selected tasks are retained.`
          : `Oracle returned no tasks matching “${search}”.`
      );

      if (addLog) {
        addLog(
          `Oracle task search returned ${results.length} results for ${search}.`,
          "success"
        );
      }
    } catch (error) {
      const text =
        error.response?.data?.error || error.message;

      setMessage({
        type: "error",
        text: `Could not search Oracle tasks: ${text}`,
      });

      if (addLog) {
        addLog(
          `Oracle task search failed: ${text}`,
          "error"
        );
      }
    } finally {
      setBusy(false);
    }
  };

  // Monitor an existing background validation job.
  const monitorJob = useCallback(
    async (jobId) => {
      if (!jobId || activeMonitorRef.current === jobId) {
        return;
      }

      activeMonitorRef.current = jobId;
      setBusy(true);

      const terminalStatuses = [
        "COMPLETED",
        "FAILED",
        "CANCELLED",
        "RECOVERY_REQUIRED",
      ];

      const sleep = (ms) =>
        new Promise((resolve) =>
          window.setTimeout(resolve, ms)
        );

      try {
        setMessage({
          type: "info",
          text: `Monitoring migration validation job ${jobId}...`,
        });

        while (true) {
          let jobResponse;

          try {
            jobResponse = await axios.get(
              `/api/migration/jobs/${jobId}`
            );
          } catch (error) {
            const status = error.response?.status;

            if (status === 404) {
              setActiveJobId("");

              setMessage({
                type: "error",
                text: "The saved migration job was not found in this database. Its browser reference has been cleared. No new validation was submitted.",
              });

              return;
            }

            const isTransient =
              !error.response ||
              status >= 500 ||
              status === 408 ||
              status === 429;

            if (!isTransient) {
              throw error;
            }

            setMessage({
              type: "info",
              text: "The connection to the server was interrupted. The validation job is preserved; retrying its status check...",
            });

            await sleep(5000);
            continue;
          }

          const job = jobResponse.data?.job;

          if (!job) {
            throw new Error(
              "The server returned an empty migration job status."
            );
          }

          // Merge backend checkpoints with local task results.
          // Backend values take precedence over locally stored values.
          setTaskCheckpoints((current) => {
            const incoming = Array.isArray(job.taskCheckpoints)
              ? job.taskCheckpoints
              : [];

            const merged = new Map();

            current.forEach((item) => {
              const taskCode = String(
                item.taskCode || ""
              ).toUpperCase();

              if (taskCode) {
                merged.set(taskCode, item);
              }
            });

            incoming.forEach((item) => {
              const taskCode = String(
                item.taskCode || ""
              ).toUpperCase();

              if (taskCode) {
                merged.set(taskCode, item);
              }
            });

            return Array.from(merged.values());
          });

          const status = String(
            job.status || ""
          ).toUpperCase();

          setExecutionProgress({
            ...(job.progress || {}),
            message:
              job.progress?.message ||
              `Validation job status: ${job.status}`,
          });

          if (!terminalStatuses.includes(status)) {
            await sleep(3000);
            continue;
          }

          if (status === "COMPLETED") {
            const completedPlan =
              jobResponse.data?.plan || null;

            if (!completedPlan) {
              throw new Error(
                "Validation completed, but the server did not return the migration plan."
              );
            }

            setPlan(completedPlan);
            setDownloadUrl(
              jobResponse.data?.downloadUrl || ""
            );
            setActiveJobId("");

            const blocked =
              completedPlan.blockingErrors?.length || 0;

            setMessage({
              type: blocked ? "error" : "success",
              text: blocked
                ? `Validation completed with ${blocked} blocking issue(s). Review the validation results before migration.`
                : completedPlan.status === "COMPLETED"
                  ? "Validation completed. Source and destination already match; no migration is required."
                  : "Migration plan is ready for confirmation.",
            });

            if (addLog) {
              addLog(
                "Migration validation completed.",
                blocked ? "error" : "success"
              );
            }

            if (refreshHistory) {
              refreshHistory();
            }
          } else if (status === "RECOVERY_REQUIRED") {
            const reason =
              job.recoveryRequiredReason ||
              job.error ||
              "The job needs manual recovery.";

            setMessage({
              type: "error",
              text: `Validation requires recovery. Do not submit the same validation again until the Oracle process has been checked. Details: ${reason}`,
            });

            if (addLog) {
              addLog(
                `Migration validation requires recovery: ${reason}`,
                "error"
              );
            }
          } else if (status === "CANCELLED") {
            setActiveJobId("");

            setMessage({
              type: "error",
              text: "Migration validation was cancelled.",
            });
          } else {
            const errorText =
              job.error || "The validation job failed.";

            setActiveJobId("");

            setMessage({
              type: "error",
              text: errorText,
            });

            if (addLog) {
              addLog(
                `Migration validation failed: ${errorText}`,
                "error"
              );
            }
          }

          return;
        }
      } catch (error) {
        const text =
          error.response?.data?.error || error.message;

        setMessage({
          type: "error",
          text: `Could not monitor migration job ${jobId}: ${text}. The job ID has been preserved; refresh the page to retry monitoring.`,
        });

        if (addLog) {
          addLog(
            `Migration job monitoring interrupted: ${text}`,
            "error"
          );
        }
      } finally {
        activeMonitorRef.current = "";
        setBusy(false);
      }
    },
    [
      addLog,
      refreshHistory,
      setActiveJobId,
      setTaskCheckpoints,
    ]
  );

  // Resume monitoring only after an explicit user action.
  // This never submits a new validation.
  useEffect(() => {
    if (resumeRequested && activeJobId) {
      setResumeRequested(false);
      monitorJob(activeJobId);
    }
  }, [resumeRequested, activeJobId, monitorJob]);

  // Submit a new background validation job only after explicit user action.
  const validate = async () => {
    if (activeJobId || activeMonitorRef.current) {
      setMessage({
        type: "error",
        text: "A previous validation job is still active or requires recovery. Do not submit another validation.",
      });
      return;
    }

    setBusy(true);
    setMessage(null);
    setPlan(null);
    setDownloadUrl("");
    setConfirmationText("");
    setExecutionProgress(null);

    // Display every selected task immediately as Pending.
    setTaskCheckpoints(
      selectedTasks.map((task, index) => ({
        taskCode: String(
          task.code || task.name || `TASK_${index}`
        ),
        taskName:
          task.name || task.code || `Task ${index + 1}`,
        taskIndex: index,
        status: "PENDING",
        recordCount: 0,
        errorMessage: "",
      }))
    );

    const migrationArea =
      taskSource === "search"
        ? {
            code: "GLOBAL_TASK_SEARCH",
            name: "All Oracle Setup Tasks",
          }
        : area;

    const payload = {
      sourceRunId,
      destinationConnectionId: destinationId,
      offering:
        taskSource === "search"
          ? { code: "ALL", name: "All Setups" }
          : offering,
      functionalArea: migrationArea,
      module: migrationArea?.name,
      tasks: selectedTasks,
      orgCodes,
      allowRevisionMismatch:
        allowRevisionMismatch && !isProductionDestination,
    };

    try {
      let response;

      if (sourceType === "WORKBOOK") {
        response = await axios.post(
          "/api/migration/workbook/validate",
          workbook,
          {
            headers: {
              "content-type":
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "x-file-name": workbook?.name || "uploaded.xlsx",
              "x-migration-options": JSON.stringify(payload),
            },
          }
        );
      } else {
        response = await axios.post(
          "/api/migration/validate",
          payload
        );
      }

      const jobId =
        response.data?.job?._id ||
        response.data?.job?.id;

      if (!jobId) {
        throw new Error(
          "The server did not return a migration validation job ID."
        );
      }

      setActiveJobId(String(jobId));

      setMessage({
        type: "info",
        text: "Validation has been queued. Waiting for Oracle and monitoring progress...",
      });

      if (addLog) {
        addLog(
          `Migration validation job ${jobId} was queued.`,
          "success"
        );
      }

      await monitorJob(String(jobId));
    } catch (error) {
      const text =
        error.response?.data?.error || error.message;

      setMessage({
        type: "error",
        text,
      });

      if (addLog) {
        addLog(
          `Migration validation failed: ${text}`,
          "error"
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    if (!plan) return;

    setBusy(true);
    setExecutionProgress(null);

    setMessage({
      type: "info",
      text: "Migration submitted. Waiting for Oracle; this application monitors the import for up to 10 minutes.",
    });

    const pollProgress = async () => {
      try {
        const progressResponse = await axios.get(
          `/api/migration/progress/${plan._id}`
        );

        setExecutionProgress(progressResponse.data);
      } catch {
        // Ignore an early 404 while progress is being created.
      }
    };

    const progressTimer = window.setInterval(
      pollProgress,
      2000
    );

    try {
      const response = await axios.post(
        `/api/migration/plans/${plan._id}/execute`,
        { confirmationText }
      );

      const executedPlan = response.data.plan;

      setPlan(executedPlan);
      setDownloadUrl(response.data.downloadUrl || "");

      const failedResult = (
        executedPlan?.executionResults || []
      ).find((item) => item.status === "FAILED");

      const succeeded =
        executedPlan?.status === "COMPLETED" &&
        !failedResult;

      setMessage({
        type: succeeded ? "success" : "error",
        text: succeeded
          ? "Migration completed successfully in Oracle. Download the report for details."
          : `Migration did not complete successfully. ${
              failedResult?.errorMessage ||
              `Final status: ${
                executedPlan?.status || "FAILED"
              }.`
            } Download the report for details.`,
      });

      if (refreshHistory) {
        refreshHistory();
      }
    } catch (error) {
      const text =
        error.response?.data?.error || error.message;

      setMessage({
        type: "error",
        text,
      });

      if (addLog) {
        addLog(
          `Migration execution blocked: ${text}`,
          "error"
        );
      }
    } finally {
      window.clearInterval(progressTimer);
      await pollProgress();
      setBusy(false);
    }
  };

  const download = async () => {
    const response = await axios.get(downloadUrl, {
      responseType: "blob",
    });

    const url = window.URL.createObjectURL(response.data);
    const link = document.createElement("a");

    link.href = url;
    link.download =
      plan?.reportFile || "ConfigMigration.xlsx";

    document.body.appendChild(link);
    link.click();
    link.remove();

    window.URL.revokeObjectURL(url);
  };

  const canValidate =
    destinationId &&
    selectedTasks.length &&
    (sourceType === "WORKBOOK" ? workbook : sourceRunId);

  const canExecute =
    plan?.status === "READY" &&
    !blockers.length &&
    confirmationText === exactConfirmation;

  const checkpointStatusLabels = {
    PENDING: "Pending",
    SUBMITTING: "Submitting to Oracle",
    RUNNING: "In Progress",
    COMPLETED: "Extraction Completed",
    FAILED: "Extraction Failed",
  };

  const checkpointStatusClasses = {
    PENDING: "pending",
    SUBMITTING: "in-progress",
    RUNNING: "in-progress",
    COMPLETED: "success",
    FAILED: "error",
  };

  return (
    <>
      <div className="page-heading">
        <h1>Config Migration</h1>
        <p>
          Validate an automation-ready extraction against a
          destination environment, preview changes, and import
          supported Oracle setup-task packages.
        </p>
      </div>

      <section className="panel-card">
        <div className="configuration-heading">
          <h2>Config Migration Setup</h2>

          <div className="source-switch">
            <button
              type="button"
              className={
                taskSource === "area" ? "" : "outline-button"
              }
              onClick={() => changeTaskSource("area")}
              disabled={busy}
            >
              Browse Functional Areas
            </button>

            <button
              type="button"
              className={
                taskSource === "search" ? "" : "outline-button"
              }
              onClick={() => changeTaskSource("search")}
              disabled={busy}
            >
              Search All Tasks
            </button>
          </div>
        </div>

        {connections.length === 0 && (
          <div className="catalog-note compare-empty-state">
            <p>
              Migration needs at least one saved destination
              environment in Settings.
            </p>

            {onOpenSettings && (
              <button
                type="button"
                className="outline-button compact-button"
                onClick={onOpenSettings}
              >
                Open Settings
              </button>
            )}
          </div>
        )}

        <div className="source-switch migration-source-switch">
          <button
            type="button"
            className={
              sourceType === "EXTRACTION"
                ? ""
                : "outline-button"
            }
            onClick={() => {
              setSourceType("EXTRACTION");
              setPlan(null);
            }}
          >
            Existing Extraction
          </button>

          <button
            type="button"
            className={
              sourceType === "WORKBOOK"
                ? ""
                : "outline-button"
            }
            onClick={() => {
              setSourceType("WORKBOOK");
              setPlan(null);
            }}
          >
            Upload Workbook
          </button>
        </div>

        <div className="compare-environments">
          <label>
            Source Configuration

            {sourceType === "EXTRACTION" ? (
              <select
                value={sourceRunId}
                onChange={(event) =>
                  setSourceRunId(event.target.value)
                }
              >
                <option value="">
                  {sources.length
                    ? "Select extraction workbook"
                    : "No extraction workbooks found"}
                </option>

                {sources.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label} ·{" "}
                    {item.automatedImportReady
                      ? "Automation ready"
                      : "Preview only — rerun snapshot"}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="file"
                accept=".xlsx"
                onChange={(event) =>
                  setWorkbook(
                    event.target.files?.[0] || null
                  )
                }
              />
            )}
          </label>

          <strong>TO</strong>

          <label>
            Destination Environment

            <select
              value={destinationId}
              onChange={(event) =>
                setDestinationId(event.target.value)
              }
            >
              <option value="">
                {connections.length
                  ? "Select destination"
                  : "No saved environments"}
              </option>

              {connections.map((item) => (
                <option value={item._id} key={item._id}>
                  {item.name} ({item.environmentType})
                </option>
              ))}
            </select>
          </label>
        </div>

        {taskSource === "area" ? (
          <div className="selection-grid compare-selection">
            <label>
              Setup

              <select
                value={offering?.code || ""}
                onChange={selectOffering}
              >
                <option value="">Select setup</option>

                {offerings.map((item) => (
                  <option value={item.code} key={item.code}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Functional Area / Module

              <select
                value={area?.code || ""}
                onChange={selectArea}
                disabled={!offering}
              >
                <option value="">Select area</option>

                {areas.map((item) => (
                  <option value={item.code} key={item.code}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Business Unit / Scope

              <input
                value={orgCodes}
                onChange={(event) =>
                  setOrgCodes(event.target.value)
                }
                placeholder="ALL or M1"
              />
            </label>
          </div>
        ) : (
          <>
            <form
              className="task-search-form"
              onSubmit={searchTasks}
            >
              <label htmlFor="migration-task-search">
                Oracle task name

                <input
                  id="migration-task-search"
                  value={taskSearch}
                  onChange={(event) =>
                    setTaskSearch(event.target.value)
                  }
                  placeholder="For example: Manage Business Unit"
                  disabled={busy}
                  autoFocus
                />
              </label>

              <button
                type="submit"
                disabled={
                  busy || taskSearch.trim().length < 2
                }
              >
                {busy ? "Searching..." : "Search Oracle"}
              </button>
            </form>

            <p className="helper-text">
              For Existing Extraction, select a snapshot that
              contains the searched task and its original Oracle
              package.
            </p>

            <div className="field-group scope-field">
              <label>
                Business Unit / Scope

                <input
                  value={orgCodes}
                  onChange={(event) =>
                    setOrgCodes(event.target.value)
                  }
                  placeholder="ALL or M1"
                  disabled={busy}
                />
              </label>
            </div>
          </>
        )}

        {catalogNote && (
          <p className="catalog-note">{catalogNote}</p>
        )}

        <label
          className={`task-option migration-revision-option ${
            isProductionDestination ? "task-disabled" : ""
          }`}
        >
          <input
            type="checkbox"
            checked={allowRevisionMismatch}
            disabled={
              !destinationId ||
              isProductionDestination ||
              busy
            }
            onChange={(event) => {
              setAllowRevisionMismatch(
                event.target.checked
              );
              setPlan(null);
              setDownloadUrl("");
            }}
          />

          <span>
            <strong>
              Allow Oracle revision mismatch (non-production only)
            </strong>

            <small>
              Allows revision override and, if destination preview
              export is stuck, a guarded task-package import.
              Non-production only.
            </small>
          </span>
        </label>

        <div className="task-heading">
          <div>
            <h2>Configuration Items</h2>
            <p>
              {selectedTasks.length} of {tasks.length} selected
            </p>
          </div>

          <div className="task-heading-actions">
            <button
              type="button"
              className="outline-button compact-button"
              onClick={() => setSelected([])}
              disabled={busy || !selected.length}
            >
              Clear Selection
            </button>

            <button
              type="button"
              className="outline-button compact-button"
              onClick={() =>
                setSelected(
                  tasks
                    .filter(
                      (task) =>
                        task.available !== false &&
                        task.exportSupported
                    )
                    .map(key)
                )
              }
              disabled={busy || !tasks.length}
            >
              Select Exportable
            </button>
          </div>
        </div>

        <div className="task-list compare-task-list">
          {tasks.map((task) => {
            const enabled =
              task.available !== false &&
              task.exportSupported;

            return (
              <label
                className={`task-option ${
                  enabled ? "" : "task-disabled"
                }`}
                key={key(task)}
              >
                <input
                  type="checkbox"
                  checked={selected.includes(key(task))}
                  disabled={!enabled || busy}
                  onChange={() =>
                    setSelected((current) =>
                      current.includes(key(task))
                        ? current.filter(
                            (item) => item !== key(task)
                          )
                        : [...current, key(task)]
                    )
                  }
                />

                <span>
                  <strong>{task.name}</strong>
                </span>
              </label>
            );
          })}

          {!tasks.length && (
            <p className="empty-state">
              {taskSource === "search"
                ? "Search Oracle by task name to load exact task definitions."
                : "Select a setup and functional area to load configuration items."}
            </p>
          )}
        </div>

        <div className="button-row compare-actions">
          <button
            type="button"
            onClick={validate}
            disabled={
              busy ||
              Boolean(activeJobId) ||
              !canValidate
            }
          >
            {busy
              ? "Validating..."
              : activeJobId
                ? "Validation Job Active"
                : "Validate & Preview"}
          </button>

          {activeJobId && (
            <button
              type="button"
              className="outline-button"
              onClick={() => setResumeRequested(true)}
              disabled={
                busy || Boolean(activeMonitorRef.current)
              }
            >
              Resume Existing Validation
            </button>
          )}

          {downloadUrl && (
            <button
              type="button"
              className="outline-button"
              onClick={download}
            >
              Download Config Migration Report
            </button>
          )}
        </div>

        {message && (
          <p
            className={
              message.type === "success"
                ? "status-ok"
                : message.type === "info"
                  ? "catalog-note"
                  : "status-fail"
            }
          >
            {message.text}
          </p>
        )}

        {busy && executionProgress && (
          <p className="catalog-note">
            <strong>
              {executionProgress.message ||
                "Waiting for Oracle..."}
            </strong>

            {executionProgress.oracleProcessId
              ? ` · Process ${executionProgress.oracleProcessId}`
              : ""}

            {executionProgress.oracleStatus
              ? ` · Status ${executionProgress.oracleStatus}`
              : ""}
          </p>
        )}

        {/* Individual task results */}
        {taskCheckpoints.length > 0 && (
          <div className="panel-card migration-task-results">
            <h2>Individual Task Results</h2>

            <p className="helper-text">
              Status of each selected configuration task during
              extraction and validation.
            </p>

            <div className="migration-task-results-list">
              {taskCheckpoints
                .slice()
                .sort(
                  (a, b) =>
                    Number(a.taskIndex ?? 0) -
                    Number(b.taskIndex ?? 0)
                )
                .map((checkpoint, index) => {
                  const status = String(
                    checkpoint.status || "PENDING"
                  ).toUpperCase();

                  return (
                    <div
                      className="migration-task-result"
                      key={
                        checkpoint.taskCode ||
                        `${checkpoint.taskName}-${index}`
                      }
                    >
                      <div className="migration-task-result-header">
                        <strong>
                          {checkpoint.taskName ||
                            checkpoint.taskCode ||
                            `Task ${index + 1}`}
                        </strong>

                        <span
                          className={`migration-task-status ${
                            checkpointStatusClasses[status] ||
                            "pending"
                          }`}
                        >
                          {checkpointStatusLabels[status] ||
                            status}
                        </span>
                      </div>

                      {checkpoint.taskCode && (
                        <p className="migration-task-meta">
                          Task Code: {checkpoint.taskCode}
                        </p>
                      )}

                      {checkpoint.oracleProcessId && (
                        <p className="migration-task-meta">
                          Oracle Process ID:{" "}
                          {checkpoint.oracleProcessId}
                        </p>
                      )}

                      {checkpoint.recordCount !== undefined &&
                        checkpoint.recordCount !== null && (
                          <p className="migration-task-meta">
                            Records: {checkpoint.recordCount}
                          </p>
                        )}

                      {checkpoint.errorMessage && (
                        <p className="migration-task-error">
                          {checkpoint.errorMessage}
                        </p>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        )}
      </section>

      {plan && (
        <>
          <section className="comparison-summary migration-summary">
            {summaryItems.map(([label, value, style]) => (
              <article
                className={`summary-${style}`}
                key={label}
              >
                <span>{label}</span>
                <strong>{value}</strong>
              </article>
            ))}
          </section>

          <section className="panel-card">
            <h2>Validation Results</h2>

            <div
              className={
                blockers.length || executionFailed
                  ? "status-fail"
                  : "status-ok"
              }
            >
              {executionFailed
                ? `Migration execution ${
                    plan.status === "PARTIALLY_COMPLETED"
                      ? "partially completed"
                      : "failed"
                  } in Oracle. Review the error above and the Oracle Details report before validating again.`
                : executionCompleted
                  ? "Migration completed successfully in Oracle."
                  : blockers.length
                    ? `${blockers.length} blocking issue(s). Execution disabled.`
                    : noChanges
                      ? "No changes detected. Source and destination already match."
                      : "Ready to migrate after confirmation."}
            </div>

            {warnings.length > 0 && (
              <p className="catalog-note">
                {warnings.length} warning(s). See the Excel
                report for full details.
              </p>
            )}

            {blockers.slice(0, 8).map((error, index) => (
              <p
                className="migration-error"
                key={`${error.code}-${index}`}
              >
                <strong>{error.code}</strong>:{" "}
                {error.configurationName
                  ? `${error.configurationName} — `
                  : ""}
                {error.message}
              </p>
            ))}
          </section>

          <section className="panel-card">
            <h2>Config Migration Preview</h2>

            <div className="history-wrap">
              <table className="history-table comparison-table">
                <thead>
                  <tr>
                    <th>Operation</th>
                    <th>Configuration</th>
                    <th>Dataset</th>
                    <th>Record Key</th>
                    <th>Changes</th>
                    <th>Reason</th>
                  </tr>
                </thead>

                <tbody>
                  {previewRows.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <span
                          className={`diff-status diff-${row.operation
                            .toLowerCase()
                            .replace(/_/g, "-")}`}
                        >
                          {row.operation}
                        </span>
                      </td>

                      <td>{row.configurationName}</td>
                      <td>{row.dataset}</td>
                      <td>{row.recordKey}</td>
                      <td>{row.changes?.length || 0}</td>
                      <td>{row.reason || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {!noChanges && plan.status === "READY" && (
            <section className="panel-card">
              <h2>Execution Confirmation</h2>

              <p className="helper-text">
                Execution is server-side guarded, reuses the
                immutable plan, and is disabled when Oracle does
                not support CSV import for a selected task. To
                execute a ready plan, type:{" "}
                <strong>{exactConfirmation}</strong>
              </p>

              <div className="input-action">
                <input
                  value={confirmationText}
                  onChange={(event) =>
                    setConfirmationText(event.target.value)
                  }
                  placeholder={
                    exactConfirmation ||
                    "Select destination first"
                  }
                />

                <button
                  onClick={execute}
                  disabled={busy || !canExecute}
                >
                  {busy
                    ? "Monitoring Oracle..."
                    : "Execute Config Migration"}
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}

export default MigrationView;
