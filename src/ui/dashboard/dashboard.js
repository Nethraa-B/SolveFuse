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

function setValue(selector, value) {
  document.querySelector(selector).textContent = String(value);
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
loadDashboard();
