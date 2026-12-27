const platforms = [
  { id: "leetcode", label: "LeetCode" },
  { id: "geeksforgeeks", label: "GeeksforGeeks" },
  { id: "codeforces", label: "Codeforces" }
];

const dataStatus = document.querySelector("#data-status");
const uniqueProblems = document.querySelector("#unique-problems");
const acceptedSubmissions = document.querySelector("#accepted-submissions");
const emptyState = document.querySelector("#empty-state");
const errorState = document.querySelector("#error-state");
const errorMessage = document.querySelector("#error-message");
const retryButton = document.querySelector("#retry-load");
const githubConfigForm = document.querySelector("#github-config-form");
const githubOwner = document.querySelector("#github-owner");
const githubRepository = document.querySelector("#github-repository");
const githubBranch = document.querySelector("#github-branch");
const githubToken = document.querySelector("#github-token");
const includeSourceCode = document.querySelector("#include-source-code");
const githubConnectionStatus = document.querySelector("#github-connection-status");
const githubActionMessage = document.querySelector("#github-action-message");
const syncFailureList = document.querySelector("#sync-failure-list");
const githubTestButton = document.querySelector("#test-github-connection");
const githubSaveButton = document.querySelector("#save-github-configuration");
const githubDisconnectButton = document.querySelector("#disconnect-github");
const retrySyncButton = document.querySelector("#retry-sync");

function setValue(selector, value) {
  document.querySelector(selector).textContent = String(value);
}

function getGithubFormConfiguration() {
  return {
    owner: githubOwner.value,
    repository: githubRepository.value,
    branch: githubBranch.value,
    token: githubToken.value,
    includeSourceCode: includeSourceCode.checked
  };
}

function setGithubActionMessage(message, isError = false) {
  githubActionMessage.textContent = message;
  githubActionMessage.dataset.error = String(isError);
}

function renderSyncStatus(status) {
  const configuration = status.configuration;
  if (configuration.configured) {
    githubConnectionStatus.textContent =
      `Saved target: ${configuration.owner}/${configuration.repository} on ${configuration.branch}. Use Test Connection to check access.`;
    githubOwner.value = configuration.owner;
    githubRepository.value = configuration.repository;
    githubBranch.value = configuration.branch;
    includeSourceCode.checked = configuration.includeSourceCode;
  } else {
    githubConnectionStatus.textContent = "GitHub is not configured. Local submissions will be kept on this device.";
  }

  const counts = status.counts;
  setValue("#sync-pending", counts.pending);
  setValue("#sync-in-progress", counts.in_progress);
  setValue("#sync-synced", counts.synced);
  setValue("#sync-retryable", counts.retryable_failure);
  setValue("#sync-blocked", counts.blocked);

  syncFailureList.replaceChildren();
  if (!status.failures.length) {
    const item = document.createElement("li");
    item.textContent = "No sync issues reported.";
    syncFailureList.append(item);
    return;
  }

  for (const failure of status.failures) {
    const item = document.createElement("li");
    const destination = failure.destination
      ? ` (${failure.destination.owner}/${failure.destination.repository}@${failure.destination.branch})`
      : "";
    item.textContent = `${failure.status.replaceAll("_", " ")}${destination}: ${failure.error}`;
    syncFailureList.append(item);
  }
}

async function loadSyncStatus() {
  const response = await chrome.runtime.sendMessage({ type: "GET_GITHUB_STATUS" });
  if (!response?.ok || !response.status) {
    throw new Error(response?.error || "GitHub synchronization status is unavailable.");
  }
  renderSyncStatus(response.status);
}

async function runGithubAction(button, request, fallbackMessage) {
  button.disabled = true;
  setGithubActionMessage("");
  try {
    const response = await chrome.runtime.sendMessage(request);
    if (!response?.ok) {
      setGithubActionMessage(response?.error || fallbackMessage, true);
      return response;
    }
    if (response.message) {
      setGithubActionMessage(response.message);
    } else {
      setGithubActionMessage(fallbackMessage);
    }
    return response;
  } catch {
    setGithubActionMessage("The extension could not reach its service worker. Reload SolveFuse and try again.", true);
    return null;
  } finally {
    button.disabled = false;
  }
}

function showError(message) {
  dataStatus.textContent = "Local data unavailable";
  errorMessage.textContent = message;
  errorState.hidden = false;
  emptyState.hidden = true;
  uniqueProblems.textContent = "—";
  acceptedSubmissions.textContent = "—";
  for (const { id } of platforms) {
    setValue(`#${id}-solved`, "—");
    setValue(`#${id}-submissions`, "—");
  }
}

async function loadDashboard() {
  errorState.hidden = true;
  dataStatus.textContent = "Loading local data…";

  try {
    const response = await chrome.runtime.sendMessage({ type: "GET_STATS" });
    if (!response?.ok || !response.stats) {
      throw new Error(response?.error || "Statistics are unavailable.");
    }
    const stats = response.stats;

    uniqueProblems.textContent = String(stats.totalUniqueSolvedProblems);
    acceptedSubmissions.textContent = String(stats.totalAcceptedSubmissions);
    for (const { id } of platforms) {
      const platformStats = stats.platforms[id];
      setValue(`#${id}-solved`, platformStats.uniqueSolvedProblems);
      setValue(`#${id}-submissions`, platformStats.acceptedSubmissions);
    }

    emptyState.hidden = stats.totalAcceptedSubmissions !== 0;
    dataStatus.textContent = "Local data loaded";
  } catch (error) {
    showError(error instanceof Error ? error.message : "SolveFuse couldn't load local submission data.");
  }
}

retryButton.addEventListener("click", loadDashboard);

githubTestButton.addEventListener("click", async () => {
  await runGithubAction(
    githubTestButton,
    { type: "TEST_GITHUB_CONNECTION", configuration: getGithubFormConfiguration() },
    "Connection test completed."
  );
});

githubConfigForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const response = await runGithubAction(
    githubSaveButton,
    { type: "SAVE_GITHUB_CONFIGURATION", configuration: getGithubFormConfiguration() },
    "GitHub configuration saved."
  );
  if (response?.ok) {
    githubToken.value = "";
    await loadSyncStatus().catch(() => {
      setGithubActionMessage("Configuration was saved, but status could not be refreshed.", true);
    });
  }
});

githubDisconnectButton.addEventListener("click", async () => {
  if (!window.confirm("Disconnect GitHub? Queued submissions will remain saved and will not be redirected.")) {
    return;
  }
  const response = await runGithubAction(
    githubDisconnectButton,
    { type: "DISCONNECT_GITHUB" },
    "GitHub disconnected. Local submissions and queue items were retained."
  );
  if (response?.ok) {
    githubOwner.value = "";
    githubRepository.value = "";
    githubBranch.value = "main";
    includeSourceCode.checked = false;
    githubToken.value = "";
    await loadSyncStatus().catch(() => {});
  }
});

retrySyncButton.addEventListener("click", async () => {
  const response = await runGithubAction(
    retrySyncButton,
    { type: "RETRY_GITHUB_SYNC" },
    "Retry processing completed."
  );
  if (response?.ok) {
    await loadSyncStatus().catch(() => {
      setGithubActionMessage("Sync retry completed, but status could not be refreshed.", true);
    });
  }
});

loadSyncStatus().catch((error) => {
  githubConnectionStatus.textContent =
    error instanceof Error ? error.message : "GitHub synchronization status is unavailable.";
});
loadDashboard();
