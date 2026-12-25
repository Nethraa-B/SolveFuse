const readiness = document.querySelector(".readiness");
const readinessStatus = document.querySelector("#readiness-status");
const readinessDetail = document.querySelector("#readiness-detail");
const dashboardButton = document.querySelector("#open-dashboard");
const actionFeedback = document.querySelector("#action-feedback");

async function showReadiness() {
  try {
    const result = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
    if (!result || !result.ready || !result.storageAvailable) {
      readiness.dataset.ready = "false";
      readinessStatus.textContent = "Not ready";
      readinessDetail.textContent = result?.error || "The extension could not verify local storage.";
      return;
    }

    readiness.dataset.ready = "true";
    readinessStatus.textContent = "Ready";
    readinessDetail.textContent = `Local storage is available · v${result.version}`;
  } catch {
    readiness.dataset.ready = "false";
    readinessStatus.textContent = "Status unavailable";
    readinessDetail.textContent = "Reopen the popup or reload SolveFuse from chrome://extensions.";
  }
}

dashboardButton.addEventListener("click", async () => {
  dashboardButton.disabled = true;
  actionFeedback.textContent = "";

  try {
    await chrome.tabs.create({
      url: chrome.runtime.getURL("src/ui/dashboard/dashboard.html")
    });
    actionFeedback.textContent = "Dashboard opened in a new tab.";
  } catch {
    actionFeedback.textContent = "Couldn't open the dashboard. Try reloading SolveFuse.";
  } finally {
    dashboardButton.disabled = false;
  }
});

showReadiness();
