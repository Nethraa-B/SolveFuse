import {
  CodeforcesApiError,
  fetchCodeforcesSubmissions,
  normalizeCodeforcesHandle
} from "./api.mjs";

const API_MIN_INTERVAL_MS = 2000;
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES_PER_SYNC = 5;

function isoTime(milliseconds) {
  return new Date(milliseconds).toISOString();
}

function safeError(error) {
  return error instanceof CodeforcesApiError
    ? error
    : new CodeforcesApiError("storage_error", "Codeforces synchronization could not read or save local state.");
}

function publicStatus(state) {
  return {
    configured: Boolean(state?.handle),
    handle: state?.handle || null,
    baselineAt: state?.baselineAt || null,
    lastAttemptAt: state?.lastAttemptAt || null,
    lastSuccessfulAt: state?.lastSuccessfulAt || null,
    lastError: state?.lastError || null,
    continuationPending: Number.isSafeInteger(state?.continuationFrom)
  };
}

export function createCodeforcesSyncManager({
  storage,
  submissionProcessor,
  githubSyncManager,
  fetchImpl = globalThis.fetch,
  now = Date.now,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  pageSize = DEFAULT_PAGE_SIZE,
  maxPagesPerSync = DEFAULT_MAX_PAGES_PER_SYNC
}) {
  if (
    !storage
    || typeof storage.readCodeforcesSyncState !== "function"
    || typeof storage.writeCodeforcesSyncState !== "function"
    || !submissionProcessor
    || typeof submissionProcessor.capture !== "function"
    || !githubSyncManager
    || typeof githubSyncManager.enqueueSubmission !== "function"
    || typeof githubSyncManager.processQueue !== "function"
    || typeof fetchImpl !== "function"
    || !Number.isSafeInteger(pageSize)
    || pageSize < 1
    || !Number.isSafeInteger(maxPagesPerSync)
    || maxPagesPerSync < 1
  ) {
    throw new TypeError("Codeforces sync requires trusted storage, submission processing, and GitHub queue interfaces.");
  }

  let operationQueue = Promise.resolve();
  let activeSync;

  function serialize(operation) {
    const result = operationQueue.then(operation);
    operationQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function readState() {
    const state = await storage.readCodeforcesSyncState();
    if (state !== null && (!state || typeof state !== "object" || Array.isArray(state))) {
      throw new CodeforcesApiError("storage_error", "Stored Codeforces sync state is invalid.");
    }
    return state;
  }

  async function saveState(state) {
    await storage.writeCodeforcesSyncState(state);
  }

  async function requestPage(handle, from, count) {
    let state = await readState();
    const previousRequestAt = state?.lastRequestAt;
    if (Number.isFinite(previousRequestAt)) {
      const waitMs = API_MIN_INTERVAL_MS - (now() - previousRequestAt);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }

    state = await readState();
    const requestAt = now();
    await saveState({ ...(state || {}), lastRequestAt: requestAt });
    return fetchCodeforcesSubmissions(fetchImpl, handle, { from, count });
  }

  async function saveHandle(handleInput) {
    return serialize(async () => {
      const handle = normalizeCodeforcesHandle(handleInput);
      if (!handle) {
        return { ok: false, error: "Enter a valid Codeforces handle using letters, numbers, underscores, or hyphens." };
      }

      try {
        const [latest] = await requestPage(handle, 1, 1);
        const state = await readState();
        const existing = state?.handle?.toLowerCase() === handle.toLowerCase();
        const timestamp = now();
        const nextState = existing
          ? {
            ...state,
            handle: state.handle,
            lastError: null
          }
          : {
            ...(state && Number.isFinite(state.lastRequestAt)
              ? { lastRequestAt: state.lastRequestAt }
              : {}),
            handle,
            cursorId: latest?.id || 0,
            continuationFrom: null,
            continuationHighId: null,
            scanHeadId: latest?.id || null,
            baselineAt: isoTime(timestamp),
            lastAttemptAt: isoTime(timestamp),
            lastSuccessfulAt: isoTime(timestamp),
            lastError: null
          };
        await saveState(nextState);
        return {
          ok: true,
          message: existing
            ? "Codeforces handle validated. The existing sync position was kept."
            : "Codeforces handle validated. Earlier submissions were not imported; future accepted submissions will sync.",
          status: publicStatus(nextState)
        };
      } catch (error) {
        const safe = safeError(error);
        try {
          const current = await readState();
          await saveState({ ...(current || {}), lastError: safe.message });
        } catch {
          return { ok: false, error: "Codeforces validation failed, and local sync status could not be saved." };
        }
        return { ok: false, error: safe.message };
      }
    });
  }

  async function persistAccepted(record) {
    const captured = await submissionProcessor.capture(record);
    if (!captured.valid) {
      throw new CodeforcesApiError("storage_error", captured.error || "An accepted Codeforces submission could not be stored.");
    }
    const queued = await githubSyncManager.enqueueSubmission(captured.submission);
    if (!queued?.ok) {
      throw new CodeforcesApiError("storage_error", queued?.error || "A Codeforces submission could not be added to the GitHub queue.");
    }
    return captured.duplicate;
  }

  async function syncCore() {
    let state;
    let queueWorkPending = false;
    let queueProcessingAttempted = false;
    try {
      state = await readState();
      if (!state?.handle) {
        return { ok: false, error: "Connect a Codeforces handle before syncing.", status: publicStatus(state) };
      }

      const handle = state.handle;
      const cursorId = Number.isSafeInteger(state.cursorId) ? state.cursorId : 0;
      const attemptAt = now();
      state = { ...state, lastAttemptAt: isoTime(attemptAt) };
      await saveState(state);

      const previousContinuation = Number.isSafeInteger(state.continuationFrom)
        ? state.continuationFrom
        : null;
      let from = previousContinuation || 1;
      let pages = 0;
      let imported = 0;
      let duplicates = 0;
      let highestNewId = Number.isSafeInteger(state.continuationHighId)
        ? Math.max(cursorId, state.continuationHighId)
        : cursorId;
      let previousPageLastId = null;
      let scanHeadId = Number.isSafeInteger(state.scanHeadId) ? state.scanHeadId : null;
      let complete = false;

      async function processPage(records, checkAdjacentPage) {
        if (records.length > pageSize) {
          throw new CodeforcesApiError("malformed_response", "Codeforces returned more records than requested.");
        }

        for (let index = 0; index < records.length; index += 1) {
          if (index > 0 && records[index].id >= records[index - 1].id) {
            throw new CodeforcesApiError("malformed_response", "Codeforces submissions were not returned in descending order.");
          }
        }
        if (
          checkAdjacentPage
          && records.length
          && previousPageLastId !== null
          && records[0].id >= previousPageLastId
        ) {
          throw new CodeforcesApiError("malformed_response", "Codeforces submissions shifted during pagination. Sync again to retry safely.");
        }

        let reachedCursor = false;
        for (const record of records) {
          if (record.id <= cursorId) {
            reachedCursor = true;
            continue;
          }
          highestNewId = Math.max(highestNewId, record.id);
          if (!record.accepted) {
            continue;
          }
          if (await persistAccepted(record.submission)) {
            duplicates += 1;
          } else {
            imported += 1;
          }
          queueWorkPending = true;
        }

        previousPageLastId = records.at(-1)?.id ?? previousPageLastId;
        return {
          reachedCursor,
          lastId: records.at(-1)?.id ?? null,
          shortPage: records.length < pageSize
        };
      }

      async function saveCompletedState() {
        state = await readState();
        state = {
          ...state,
          cursorId: highestNewId,
          continuationFrom: null,
          continuationHighId: null,
          scanHeadId: null,
          lastSuccessfulAt: isoTime(now()),
          lastError: null
        };
        await saveState(state);
        complete = true;
      }

      if (previousContinuation) {
        const headPage = await requestPage(handle, 1, pageSize);
        pages += 1;
        const currentHeadId = headPage[0]?.id ?? null;
        if (currentHeadId !== scanHeadId) {
          from = 1;
          scanHeadId = currentHeadId;
          const outcome = await processPage(headPage, false);
          if (outcome.reachedCursor || outcome.shortPage) {
            await saveCompletedState();
          } else {
            from += headPage.length;
            state = await readState();
            await saveState({
              ...state,
              continuationFrom: from,
              continuationHighId: highestNewId,
              scanHeadId,
              lastError: null
            });
          }
        }
      } else {
        scanHeadId = null;
      }

      while (!complete && pages < maxPagesPerSync) {
        const records = await requestPage(handle, from, pageSize);
        pages += 1;
        if (from === 1 && !scanHeadId) {
          scanHeadId = records[0]?.id ?? null;
        }
        const outcome = await processPage(records, from > 1 && previousPageLastId !== null);
        if (outcome.reachedCursor || outcome.shortPage) {
          await saveCompletedState();
          break;
        }

        from += records.length;
        state = await readState();
        state = {
          ...state,
          continuationFrom: from,
          continuationHighId: highestNewId,
          scanHeadId,
          lastError: null
        };
        await saveState(state);
      }

      if (!complete) {
        state = await readState();
        state = {
          ...state,
          lastError: "More Codeforces submissions need checking. Sync again to continue safely."
        };
        await saveState(state);
      }

      queueProcessingAttempted = true;
      await githubSyncManager.processQueue();
      return {
        ok: complete,
        imported,
        duplicates,
        pages,
        message: complete
          ? `Codeforces sync complete. ${imported} new accepted submission${imported === 1 ? "" : "s"} added.`
          : state.lastError,
        status: publicStatus(state)
      };
    } catch (error) {
      if (queueWorkPending && !queueProcessingAttempted) {
        queueProcessingAttempted = true;
        try {
          await githubSyncManager.processQueue();
        } catch {
          // Keep the original sync error; the persistent GitHub queue recovers on restart.
        }
      }
      const safe = safeError(error);
      try {
        state = await readState();
        state = { ...state, lastError: safe.message };
        await saveState(state);
      } catch {
        return {
          ok: false,
          error: "Codeforces sync failed and its status could not be saved. Local submissions already stored remain intact."
        };
      }
      return {
        ok: false,
        error: safe.message,
        status: publicStatus(state)
      };
    }
  }

  function syncNow() {
    if (!activeSync) {
      activeSync = serialize(syncCore).finally(() => {
        activeSync = undefined;
      });
    }
    return activeSync;
  }

  function disconnect() {
    return serialize(async () => {
      const state = await readState();
      await saveState({
        ...(Number.isFinite(state?.lastRequestAt) ? { lastRequestAt: state.lastRequestAt } : {}),
        handle: null,
        cursorId: 0,
        continuationFrom: null,
        continuationHighId: null,
        scanHeadId: null,
        baselineAt: null,
        lastAttemptAt: null,
        lastSuccessfulAt: null,
        lastError: null
      });
      return { ok: true, message: "Codeforces disconnected. Existing submissions were kept." };
    });
  }

  async function getStatus() {
    await operationQueue;
    return publicStatus(await readState());
  }

  return {
    disconnect,
    getStatus,
    runScheduledWork: syncNow,
    saveHandle,
    syncNow
  };
}
