import { GitHubApiError, createGitHubClient } from "./client.mjs";
import {
  destinationFromConfiguration,
  publicGitHubConfiguration,
  sameDestination,
  validateGitHubConfiguration
} from "./config.mjs";
import { fileMatchesContent, submissionMarkdown, submissionPath } from "./format.mjs";

const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
const INTERRUPTED_LEASE_MS = 60_000;

const RETRYABLE_ERRORS = new Set(["network_error", "server_error", "rate_limit", "storage_error"]);
const BLOCKED_MESSAGES = {
  authorization: "GitHub rejected the token. Check its validity, then save the configuration again.",
  permission: "GitHub denied repository write access. Verify account push access and the token's Contents read/write permission.",
  repository_configuration: "The saved repository or branch is unavailable to this token.",
  file_conflict: "A different file already exists at the deterministic destination. It was not overwritten.",
  configuration_missing: "Configure GitHub to bind unassigned submissions to a repository.",
  repository_mismatch: "This item is bound to another repository or branch. Reconnect its original destination to sync it.",
  missing_submission: "The queued submission is missing from local storage and requires review."
};

function isValidQueueItem(item) {
  return item
    && typeof item === "object"
    && typeof item.submissionId === "string"
    && typeof item.status === "string";
}

function staticError(error) {
  if (error instanceof GitHubApiError) {
    return { code: error.code, message: error.message, retryAfterMs: error.retryAfterMs };
  }
  return { code: "storage_error", message: "Local synchronization data could not be read or saved." };
}

function retryDelay(attempts, retryAfterMs) {
  const exponent = Math.min(Math.max(attempts - 1, 0), 16);
  const backoff = Math.min(RETRY_BASE_MS * (2 ** exponent), RETRY_MAX_MS);
  return Math.max(backoff, Number.isFinite(retryAfterMs) ? retryAfterMs : 0);
}

function queueItemFor(submission, configuration, now) {
  const destination = configuration ? destinationFromConfiguration(configuration) : null;
  return {
    submissionId: submission.submissionId,
    destination,
    status: destination ? "pending" : "blocked",
    attempts: 0,
    nextAttemptAt: null,
    errorCode: destination ? null : "configuration_missing",
    lastError: destination ? null : BLOCKED_MESSAGES.configuration_missing,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString()
  };
}

export function createGitHubSyncManager({
  storage,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  scheduleRetry = async () => {},
  clearRetry = async () => {}
}) {
  if (
    !storage
    || typeof storage.readSubmissions !== "function"
    || typeof storage.readSyncQueue !== "function"
    || typeof storage.writeSyncQueue !== "function"
    || typeof storage.readGitHubConfiguration !== "function"
    || typeof storage.writeGitHubConfiguration !== "function"
  ) {
    throw new TypeError("GitHub sync manager requires the trusted storage interface.");
  }

  const client = createGitHubClient({ fetchImpl, now });
  let queueWrite = Promise.resolve();
  let configurationWrites = Promise.resolve();
  let processingPromise = null;

  function serializeConfigurationWrite(operation) {
    const result = configurationWrites.then(operation);
    configurationWrites = result.then(() => undefined, () => undefined);
    return result;
  }

  function updateQueue(update) {
    const operation = queueWrite.then(async () => {
      const current = await storage.readSyncQueue();
      if (!Array.isArray(current)) {
        throw new TypeError("Stored synchronization queue is not an array.");
      }
      const next = update(current.filter(isValidQueueItem));
      await storage.writeSyncQueue(next);
      return next;
    });
    queueWrite = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async function readQueue() {
    await queueWrite;
    const queue = await storage.readSyncQueue();
    if (!Array.isArray(queue)) {
      throw new TypeError("Stored synchronization queue is not an array.");
    }
    return queue.filter(isValidQueueItem);
  }

  async function readConfiguration() {
    const stored = await storage.readGitHubConfiguration();
    if (stored === null) {
      return null;
    }
    const validated = validateGitHubConfiguration(stored);
    return validated.valid ? validated.configuration : null;
  }

  function scheduleWakeAt(timestamp) {
    return scheduleRetry(Math.max(timestamp, now() + 60_000));
  }

  async function scheduleNext() {
    const queue = await readQueue();
    if (queue.some((item) => item.status === "in_progress")) {
      await scheduleWakeAt(now() + INTERRUPTED_LEASE_MS);
      return;
    }

    const scheduled = queue
      .filter((item) => item.status === "retryable_failure" && Number.isFinite(item.nextAttemptAt))
      .map((item) => item.nextAttemptAt);
    if (scheduled.length) {
      await scheduleWakeAt(Math.min(...scheduled));
    } else {
      await clearRetry();
    }
  }

  async function updateItem(submissionId, updater) {
    return updateQueue((queue) => queue.map((item) => (
      item.submissionId === submissionId ? updater(item) : item
    )));
  }

  function destinationMatchesConfiguration(item, configuration) {
    return Boolean(item.destination && configuration)
      && sameDestination(item.destination, destinationFromConfiguration(configuration));
  }

  async function reconcileQueue(configuration, submissions) {
    const knownSubmissions = new Map(
      submissions
        .filter((submission) => typeof submission?.submissionId === "string")
        .map((submission) => [submission.submissionId, submission])
    );
    const timestamp = now();

    await updateQueue((storedQueue) => {
      const queue = [...storedQueue];
      const queuedIds = new Set(queue.map((item) => item.submissionId));

      for (const submission of knownSubmissions.values()) {
        if (!queuedIds.has(submission.submissionId)) {
          queue.push(queueItemFor(submission, configuration, timestamp));
        }
      }

      return queue.map((item) => {
        if (item.status === "synced") {
          return item;
        }

        if (item.status === "in_progress") {
          return {
            ...item,
            status: "retryable_failure",
            errorCode: "interrupted",
            lastError: "A previous sync attempt stopped before it could be confirmed. The destination will be checked before retrying.",
            nextAttemptAt: timestamp,
            updatedAt: new Date(timestamp).toISOString()
          };
        }

        if (!item.destination && configuration) {
          return {
            ...item,
            destination: destinationFromConfiguration(configuration),
            status: "pending",
            errorCode: null,
            lastError: null,
            nextAttemptAt: null,
            updatedAt: new Date(timestamp).toISOString()
          };
        }

        if (item.destination && configuration && sameDestination(item.destination, destinationFromConfiguration(configuration))) {
          if (item.errorCode === "repository_mismatch") {
            return {
              ...item,
              status: "pending",
              errorCode: null,
              lastError: null,
              nextAttemptAt: null,
              updatedAt: new Date(timestamp).toISOString()
            };
          }
          return item;
        }

        if (item.destination && configuration && item.status !== "blocked") {
          return {
            ...item,
            status: "blocked",
            errorCode: "repository_mismatch",
            lastError: BLOCKED_MESSAGES.repository_mismatch,
            nextAttemptAt: null,
            updatedAt: new Date(timestamp).toISOString()
          };
        }

        if (item.destination && !configuration && item.status !== "blocked") {
          return {
            ...item,
            status: "blocked",
            errorCode: "configuration_missing",
            lastError: "GitHub is disconnected. Reconnect the original repository to sync this item.",
            nextAttemptAt: null,
            updatedAt: new Date(timestamp).toISOString()
          };
        }

        return item;
      });
    });
  }

  async function recover() {
    await configurationWrites;
    if (processingPromise) {
      await scheduleNext();
      return;
    }

    const [submissions, configuration] = await Promise.all([
      storage.readSubmissions(),
      readConfiguration()
    ]);
    if (!Array.isArray(submissions)) {
      throw new TypeError("Stored submissions are not an array.");
    }
    await reconcileQueue(configuration, submissions);
    await scheduleNext();
  }

  async function resolveConfiguration(input, { allowSavedToken = true } = {}) {
    const stored = await readConfiguration();
    const candidate = { ...input };
    const sameTarget = stored && sameDestination(candidate, stored);
    if (!candidate.token && allowSavedToken && sameTarget) {
      candidate.token = stored.token;
    }
    return validateGitHubConfiguration(candidate);
  }

  async function testConnection(input) {
    const resolved = await resolveConfiguration(input);
    if (!resolved.valid) {
      return { ok: false, error: resolved.error };
    }
    try {
      return await client.testConnection(resolved.configuration);
    } catch (error) {
      const safe = staticError(error);
      return { ok: false, code: safe.code, error: safe.message };
    }
  }

  function saveConfiguration(input) {
    return serializeConfigurationWrite(async () => {
      const resolved = await resolveConfiguration(input);
      if (!resolved.valid) {
        return { ok: false, error: resolved.error };
      }

      const configuration = resolved.configuration;
      await storage.writeGitHubConfiguration(configuration);
      const timestamp = now();

      await updateQueue((queue) => queue.map((item) => {
        if (item.status === "synced") {
          return item;
        }
        if (item.errorCode === "file_conflict" || item.errorCode === "missing_submission") {
          return item;
        }
        if (
          item.status === "retryable_failure"
          && Number.isFinite(item.nextAttemptAt)
          && item.nextAttemptAt > timestamp
        ) {
          return item;
        }
        if (!item.destination || sameDestination(item.destination, destinationFromConfiguration(configuration))) {
          return {
            ...item,
            destination: item.destination || destinationFromConfiguration(configuration),
            status: "pending",
            attempts: item.attempts || 0,
            errorCode: null,
            lastError: null,
            nextAttemptAt: null,
            updatedAt: new Date(timestamp).toISOString()
          };
        }
        return {
          ...item,
          status: "blocked",
          errorCode: "repository_mismatch",
          lastError: BLOCKED_MESSAGES.repository_mismatch,
          nextAttemptAt: null,
          updatedAt: new Date(timestamp).toISOString()
        };
      }));

      return { ok: true, configuration: publicGitHubConfiguration(configuration) };
    });
  }

  function disconnect() {
    return serializeConfigurationWrite(async () => {
      await storage.writeGitHubConfiguration(null);
      const timestamp = now();
      await updateQueue((queue) => queue.map((item) => (
        item.status === "synced"
          ? item
          : {
            ...item,
            status: "blocked",
            errorCode: "configuration_missing",
            lastError: "GitHub is disconnected. Reconnect the original repository to sync this item.",
            nextAttemptAt: null,
            updatedAt: new Date(timestamp).toISOString()
          }
      )));
      await clearRetry();
      return { ok: true };
    });
  }

  async function enqueueSubmission(submission) {
    if (!submission || typeof submission.submissionId !== "string") {
      return { ok: false, error: "Submission has no stable identity and cannot be queued." };
    }

    await configurationWrites;
    const configuration = await readConfiguration();
    let duplicate = false;
    await updateQueue((queue) => {
      if (queue.some((item) => item.submissionId === submission.submissionId)) {
        duplicate = true;
        return queue;
      }
      return [...queue, queueItemFor(submission, configuration, now())];
    });

    return { ok: true, duplicate };
  }

  async function syncOne(submission, configuration) {
    const repoResult = await client.testConnection(configuration);
    if (repoResult.repositoryPushPermission === false) {
      throw new GitHubApiError("permission", "The token does not have the required repository Contents write permission.");
    }

    const path = submissionPath(submission);
    const content = submissionMarkdown(submission, {
      includeSourceCode: configuration.includeSourceCode === true
    });
    const existing = await client.readFile(configuration, path);
    if (existing) {
      if (await fileMatchesContent(existing, content)) {
        return;
      }
      throw new GitHubApiError("file_conflict", BLOCKED_MESSAGES.file_conflict);
    }

    try {
      await client.createFile(configuration, path, content);
    } catch (writeError) {
      const safeWriteError = writeError instanceof GitHubApiError
        ? writeError
        : new GitHubApiError("network_error", "Network request to GitHub failed.");
      if (!["network_error", "server_error", "file_conflict"].includes(safeWriteError.code)) {
        throw safeWriteError;
      }

      let reconciled;
      try {
        reconciled = await client.readFile(configuration, path);
      } catch (reconcileError) {
        throw reconcileError instanceof GitHubApiError ? reconcileError : safeWriteError;
      }

      if (reconciled && await fileMatchesContent(reconciled, content)) {
        return;
      }
      if (reconciled) {
        throw new GitHubApiError("file_conflict", BLOCKED_MESSAGES.file_conflict);
      }
      if (safeWriteError.code === "file_conflict") {
        throw new GitHubApiError(
          "repository_configuration",
          "GitHub rejected the file write and no existing file was found. Verify the target branch and repository configuration."
        );
      }
      throw safeWriteError;
    }
  }

  async function processOne(item) {
    const configuration = await readConfiguration();
    if (!configuration) {
      await updateItem(item.submissionId, (current) => ({
        ...current,
        status: "blocked",
        errorCode: "configuration_missing",
        lastError: BLOCKED_MESSAGES.configuration_missing,
        nextAttemptAt: null,
        updatedAt: new Date(now()).toISOString()
      }));
      return;
    }
    if (!destinationMatchesConfiguration(item, configuration)) {
      await updateItem(item.submissionId, (current) => ({
        ...current,
        status: "blocked",
        errorCode: "repository_mismatch",
        lastError: BLOCKED_MESSAGES.repository_mismatch,
        nextAttemptAt: null,
        updatedAt: new Date(now()).toISOString()
      }));
      return;
    }

    const submissions = await storage.readSubmissions();
    const submission = submissions.find((record) => record?.submissionId === item.submissionId);
    if (!submission) {
      await updateItem(item.submissionId, (current) => ({
        ...current,
        status: "blocked",
        errorCode: "missing_submission",
        lastError: BLOCKED_MESSAGES.missing_submission,
        nextAttemptAt: null,
        updatedAt: new Date(now()).toISOString()
      }));
      return;
    }

    try {
      await syncOne(submission, configuration);
      await updateItem(item.submissionId, (current) => ({
        ...current,
        status: "synced",
        errorCode: null,
        lastError: null,
        nextAttemptAt: null,
        updatedAt: new Date(now()).toISOString()
      }));
    } catch (error) {
      const safe = staticError(error);
      const timestamp = now();
      const retryable = RETRYABLE_ERRORS.has(safe.code);
      await updateItem(item.submissionId, (current) => {
        const nextAttemptAt = retryable
          ? timestamp + retryDelay(current.attempts, safe.retryAfterMs)
          : null;
        return {
          ...current,
          status: retryable ? "retryable_failure" : "blocked",
          errorCode: safe.code,
          lastError: retryable ? safe.message : (BLOCKED_MESSAGES[safe.code] || safe.message),
          nextAttemptAt,
          updatedAt: new Date(timestamp).toISOString()
        };
      });
    }
  }

  async function processItems() {
    await configurationWrites;
    while (true) {
      const queue = await readQueue();
      const timestamp = now();
      const candidate = queue.find((item) => (
        item.status === "pending"
        || (item.status === "retryable_failure" && (!Number.isFinite(item.nextAttemptAt) || item.nextAttemptAt <= timestamp))
      ));
      if (!candidate) {
        break;
      }

      let claimed = false;
      await updateItem(candidate.submissionId, (current) => {
        if (
          current.status !== "pending"
          && !(current.status === "retryable_failure" && (!Number.isFinite(current.nextAttemptAt) || current.nextAttemptAt <= now()))
        ) {
          return current;
        }
        claimed = true;
        return {
          ...current,
          status: "in_progress",
          attempts: (current.attempts || 0) + 1,
          errorCode: null,
          lastError: null,
          nextAttemptAt: null,
          updatedAt: new Date(now()).toISOString()
        };
      });
      if (!claimed) {
        continue;
      }

      await scheduleWakeAt(now() + INTERRUPTED_LEASE_MS);
      try {
        const current = (await readQueue()).find((item) => item.submissionId === candidate.submissionId);
        if (current) {
          await processOne(current);
        }
      } catch (error) {
        const safe = staticError(error);
        const timestamp = now();
        await updateItem(candidate.submissionId, (current) => ({
          ...current,
          status: "retryable_failure",
          errorCode: safe.code,
          lastError: safe.message,
          nextAttemptAt: timestamp + retryDelay(current.attempts, safe.retryAfterMs),
          updatedAt: new Date(timestamp).toISOString()
        }));
      }
    }
    await scheduleNext();
  }

  function processQueue() {
    if (!processingPromise) {
      processingPromise = processItems().finally(() => {
        processingPromise = null;
      });
    }
    return processingPromise;
  }

  async function retryNow() {
    await configurationWrites;
    const configuration = await readConfiguration();
    const timestamp = now();
    await updateQueue((queue) => queue.map((item) => {
      if (item.status === "synced") {
        return item;
      }
      if (!item.destination && configuration) {
        return {
          ...item,
          destination: destinationFromConfiguration(configuration),
          status: "pending",
          errorCode: null,
          lastError: null,
          nextAttemptAt: null,
          updatedAt: new Date(timestamp).toISOString()
        };
      }
      if (
        destinationMatchesConfiguration(item, configuration)
        && !["file_conflict", "missing_submission"].includes(item.errorCode)
      ) {
        return {
          ...item,
          status: "pending",
          errorCode: null,
          lastError: null,
          nextAttemptAt: null,
          updatedAt: new Date(timestamp).toISOString()
        };
      }
      return item;
    }));
    await processQueue();
    return getStatus();
  }

  async function getStatus() {
    await configurationWrites;
    const [configuration, queue] = await Promise.all([
      readConfiguration(),
      readQueue()
    ]);
    const counts = {
      pending: 0,
      in_progress: 0,
      synced: 0,
      retryable_failure: 0,
      blocked: 0
    };
    for (const item of queue) {
      if (Object.hasOwn(counts, item.status)) {
        counts[item.status] += 1;
      }
    }

    return {
      configuration: publicGitHubConfiguration(configuration),
      counts,
      failures: queue
        .filter((item) => item.status === "retryable_failure" || item.status === "blocked")
        .slice(0, 10)
        .map((item) => ({
          submissionId: item.submissionId,
          status: item.status,
          error: item.lastError || "Sync needs attention.",
          destination: item.destination
            ? {
              owner: item.destination.owner,
              repository: item.destination.repository,
              branch: item.destination.branch
            }
            : null
        }))
    };
  }

  async function runScheduledWork() {
    await recover();
    await processQueue();
  }

  return {
    disconnect,
    enqueueSubmission,
    getStatus,
    processQueue,
    recover,
    retryNow,
    runScheduledWork,
    saveConfiguration,
    testConnection
  };
}
