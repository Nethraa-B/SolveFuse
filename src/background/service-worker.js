import { createSubmissionProcessor } from "../core/processor.mjs";
import { calculateSubmissionStats } from "../core/submissions.mjs";
import {
  initializeStorage,
  readSubmissions,
  writeSubmissions
} from "../storage/storage.js";

const submissionProcessor = createSubmissionProcessor({
  readSubmissions,
  writeSubmissions
});

let storageInitialization;

function ensureStorageInitialized() {
  if (!storageInitialization) {
    storageInitialization = initializeStorage().catch((error) => {
      storageInitialization = undefined;
      throw error;
    });
  }
  return storageInitialization;
}

chrome.runtime.onInstalled.addListener(() => {
  ensureStorageInitialized().catch((error) => {
    console.error("SolveFuse storage initialization failed.", error?.message);
  });
});

const trustedPages = new Set([
  chrome.runtime.getURL("src/ui/popup/popup.html"),
  chrome.runtime.getURL("src/ui/dashboard/dashboard.html")
]);

function isTrustedExtensionPage(sender) {
  return sender.id === chrome.runtime.id
    && typeof sender.url === "string"
    && trustedPages.has(sender.url);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    !message
    || typeof message !== "object"
    || Array.isArray(message)
    || !["GET_STATUS", "GET_STATS", "CAPTURE_SUBMISSION"].includes(message.type)
  ) {
    return;
  }

  const allowedFields = message.type === "CAPTURE_SUBMISSION"
    ? new Set(["type", "submission"])
    : new Set(["type"]);
  if (Object.keys(message).some((key) => !allowedFields.has(key))) {
    sendResponse({ ok: false, error: "Unsupported message fields." });
    return;
  }

  if (!isTrustedExtensionPage(sender)) {
    sendResponse({ ok: false, error: "Untrusted sender." });
    return;
  }

  if (message.type === "CAPTURE_SUBMISSION" && sender.url !== chrome.runtime.getURL("src/ui/dashboard/dashboard.html")) {
    sendResponse({ ok: false, error: "Submission capture is unavailable in this context." });
    return;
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
      const submissions = await readSubmissions();
      return { ok: true, stats: calculateSubmissionStats(submissions) };
    }

    const result = await submissionProcessor.capture(message.submission);
    if (!result.valid) {
      return { ok: false, error: result.error };
    }

    return {
      ok: true,
      duplicate: result.duplicate,
      submissionId: result.submission.submissionId
    };
  })();

  task
    .then(sendResponse)
    .catch((error) => {
      console.error("SolveFuse request failed.", error?.message);
      sendResponse({
        ok: false,
        ready: false,
        storageAvailable: false,
        error: "SolveFuse could not complete the local storage request."
      });
    });

  return true;
});
