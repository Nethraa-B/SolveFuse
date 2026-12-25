import { initializeStorage, readSubmissions } from "../storage/storage.js";

chrome.runtime.onInstalled.addListener(() => {
  initializeStorage().catch((error) => {
    console.error("SolveFuse storage initialization failed.", error);
  });
});

function isTrustedExtensionPage(sender) {
  return sender.id === chrome.runtime.id
    && typeof sender.url === "string"
    && sender.url.startsWith(chrome.runtime.getURL("/"));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "GET_STATUS") {
    return;
  }

  if (!isTrustedExtensionPage(sender)) {
    sendResponse({ ready: false, error: "Untrusted sender." });
    return;
  }

  readSubmissions()
    .then(() => {
      sendResponse({
        ready: true,
        storageAvailable: true,
        version: chrome.runtime.getManifest().version
      });
    })
    .catch((error) => {
      console.error("SolveFuse readiness check failed.", error);
      sendResponse({
        ready: false,
        storageAvailable: false,
        error: "Local storage is unavailable."
      });
    });

  return true;
});
