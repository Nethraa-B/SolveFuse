import { readSubmissions } from "../../storage/storage.js";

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

function calculateStats(submissions) {
  const stats = Object.fromEntries(
    platforms.map(({ id }) => [id, { problemKeys: new Set(), submissions: 0 }])
  );

  for (const submission of submissions) {
    if (
      !submission
      || typeof submission !== "object"
      || typeof submission.platform !== "string"
      || typeof submission.status !== "string"
      || submission.status.toLowerCase() !== "accepted"
    ) {
      continue;
    }

    const platform = stats[submission.platform.toLowerCase()];
    if (!platform) {
      continue;
    }

    platform.submissions += 1;
    const problemIdentity = submission.problemKey ?? submission.problemId;
    if (
      (typeof problemIdentity === "string" && problemIdentity.trim() !== "")
      || (typeof problemIdentity === "number" && Number.isFinite(problemIdentity))
    ) {
      platform.problemKeys.add(`${submission.platform.toLowerCase()}:${problemIdentity}`);
    }
  }

  return {
    accepted: Object.values(stats).reduce((total, platform) => total + platform.submissions, 0),
    uniqueProblems: Object.values(stats).reduce((total, platform) => total + platform.problemKeys.size, 0),
    platforms: stats
  };
}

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
    const submissions = await readSubmissions();
    const stats = calculateStats(submissions);

    uniqueProblems.textContent = String(stats.uniqueProblems);
    acceptedSubmissions.textContent = String(stats.accepted);
    for (const { id } of platforms) {
      const platformStats = stats.platforms[id];
      setValue(`#${id}-solved`, platformStats.problemKeys.size);
      setValue(`#${id}-submissions`, platformStats.submissions);
    }

    emptyState.hidden = stats.accepted !== 0;
    dataStatus.textContent = "Local data loaded";
  } catch {
    showError("SolveFuse couldn't read its local submission data. Try again or reload the extension.");
  }
}

retryButton.addEventListener("click", loadDashboard);
loadDashboard();
