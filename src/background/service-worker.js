import { createSubmissionProcessor } from "../core/processor.mjs";
import { calculateSubmissionStats } from "../core/submissions.mjs";
import {
  initializeStorage,
  readGitHubConfiguration,
  readSubmissions,
  readSyncQueue,
  writeGitHubConfiguration,
  writeSubmissions,
  writeSyncQueue
} from "../storage/storage.js";
import { createGitHubSyncManager } from "../github/sync.mjs";
import { validateLeetCodeCaptureMessage } from "../platforms/leetcode/message-validation.mjs";

const SYNC_RETRY_ALARM = "solvefuse-github-sync";
const submissionProcessor = createSubmissionProcessor({
  readSubmissions,
  writeSubmissions
});
const syncManager = createGitHubSyncManager({
  storage: {
    readSubmissions,
    readGitHubConfiguration,
    writeGitHubConfiguration,
    readSyncQueue,
    writeSyncQueue
  },
  scheduleRetry: async (when) => {
    await chrome.alarms.create(SYNC_RETRY_ALARM, { when });
  },
  clearRetry: async () => {
    await chrome.alarms.clear(SYNC_RETRY_ALARM);
  }
});

let storageInitialization;
let scheduledWork;

function ensureStorageInitialized() {
  if (!storageInitialization) {
    storageInitialization = initializeStorage().catch((error) => {
      storageInitialization = undefined;
      throw error;
    });
  }
  return storageInitialization;
}

function runScheduledWork() {
  if (!scheduledWork) {
    scheduledWork = (async () => {
      await ensureStorageInitialized();
      await syncManager.runScheduledWork();
    })().finally(() => {
      scheduledWork = undefined;
    });
  }
  return scheduledWork;
}

function reportScheduledWorkFailure() {
  console.error("SolveFuse scheduled GitHub synchronization could not run.");
}

chrome.runtime.onInstalled.addListener(() => {
  runScheduledWork().catch(reportScheduledWorkFailure);
});

chrome.runtime.onStartup.addListener(() => {
  runScheduledWork().catch(reportScheduledWorkFailure);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_RETRY_ALARM) {
    runScheduledWork().catch(reportScheduledWorkFailure);
  }
});

const popupUrl = chrome.runtime.getURL("src/ui/popup/popup.html");
const dashboardUrl = chrome.runtime.getURL("src/ui/dashboard/dashboard.html");
const dashboardOnlyMessages = new Set([
  "GET_STATS",
  "CAPTURE_SUBMISSION",
  "GET_GITHUB_STATUS",
  "TEST_GITHUB_CONNECTION",
  "SAVE_GITHUB_CONFIGURATION",
  "DISCONNECT_GITHUB",
  "RETRY_GITHUB_SYNC"
]);
const messageFields = {
  GET_STATUS: ["type"],
  GET_STATS: ["type"],
  CAPTURE_SUBMISSION: ["type", "submission"],
  CAPTURE_LEETCODE_ACCEPTED: ["type", "submission"],
  GET_GITHUB_STATUS: ["type"],
  TEST_GITHUB_CONNECTION: ["type", "configuration"],
  SAVE_GITHUB_CONFIGURATION: ["type", "configuration"],
  DISCONNECT_GITHUB: ["type"],
  RETRY_GITHUB_SYNC: ["type"]
};

function trustedPage(sender) {
  return sender.id === chrome.runtime.id
    && (sender.url === popupUrl || sender.url === dashboardUrl);
}

function safeFailureResponse() {
  return {
    ok: false,
    error: "SolveFuse could not complete the local request. Check extension storage and try again."
  };
}

async function persistAndQueueSubmission(submission) {
  const result = await submissionProcessor.capture(submission);
  if (!result.valid) {
    return { ok: false, error: result.error };
  }

  let recoveryAlarmScheduled = true;
  try {
    await chrome.alarms.create(SYNC_RETRY_ALARM, { when: Date.now() + 60_000 });
  } catch {
    recoveryAlarmScheduled = false;
    console.error("SolveFuse could not schedule queue recovery.");
  }

  try {
    await syncManager.enqueueSubmission(result.submission);
    await syncManager.processQueue();
    const response = {
      ok: true,
      stored: true,
      duplicate: result.duplicate,
      submissionId: result.submission.submissionId
    };
    if (!recoveryAlarmScheduled) {
      response.warning = "Submission was saved, but queue recovery could not be scheduled. Reopen the dashboard to recover it.";
    }
    return response;
  } catch {
    return {
      ok: true,
      stored: true,
      syncQueued: false,
      duplicate: result.duplicate,
      submissionId: result.submission.submissionId,
      warning: "Submission was saved locally. Queue recovery will retry scheduling synchronization."
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    !message
    || typeof message !== "object"
    || Array.isArray(message)
    || !Object.hasOwn(messageFields, message.type)
  ) {
    return;
  }

  if (message.type === "CAPTURE_LEETCODE_ACCEPTED") {
    const validation = validateLeetCodeCaptureMessage(message, sender, chrome.runtime.id);
    if (!validation.valid) {
      sendResponse({ ok: false, error: validation.error });
      return;
    }
  } else {
    if (
      !trustedPage(sender)
      || (dashboardOnlyMessages.has(message.type) && sender.url !== dashboardUrl)
    ) {
      sendResponse({ ok: false, error: "This operation is unavailable in this extension context." });
      return;
    }

    const allowedFields = new Set(messageFields[message.type]);
    if (Object.keys(message).some((key) => !allowedFields.has(key))) {
      sendResponse({ ok: false, error: "Unsupported message fields." });
      return;
    }
  }

  const task = (async () => {
    await ensureStorageInitialized();

    if (message.type === "GET_STATUS") {
      await readSubmissions();
      return {
        ready: true,
        storageAvailable: true,
        version: chrome.runtime.getManifest().version
      };
    }

    if (message.type === "GET_STATS") {
      await submissionProcessor.waitForIdle();
      return { ok: true, stats: calculateSubmissionStats(await readSubmissions()) };
    }

    if (message.type === "CAPTURE_SUBMISSION" || message.type === "CAPTURE_LEETCODE_ACCEPTED") {
      return persistAndQueueSubmission(message.submission);
    }

    if (message.type === "GET_GITHUB_STATUS") {
      await syncManager.recover();
      await syncManager.processQueue();
      return { ok: true, status: await syncManager.getStatus() };
    }

    if (message.type === "TEST_GITHUB_CONNECTION") {
      return syncManager.testConnection(message.configuration);
    }

    if (message.type === "SAVE_GITHUB_CONFIGURATION") {
      const saved = await syncManager.saveConfiguration(message.configuration);
      if (!saved.ok) {
        return saved;
      }
      await syncManager.processQueue();
      return saved;
    }

    if (message.type === "DISCONNECT_GITHUB") {
      return syncManager.disconnect();
    }

    const status = await syncManager.retryNow();
    return { ok: true, status };
  })();

  task.then(sendResponse).catch(() => {
    sendResponse(safeFailureResponse());
  });
  return true;
});
