function assertTrustedExtensionContext() {
  if (
    typeof chrome === "undefined"
    || !chrome.runtime
    || !chrome.runtime.id
    || !globalThis.location
    || globalThis.location.protocol !== "chrome-extension:"
    || globalThis.location.host !== chrome.runtime.id
  ) {
    throw new Error("SolveFuse storage is available only to trusted extension contexts.");
  }
}

export async function initializeStorage() {
  assertTrustedExtensionContext();

  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS"
  });

  const stored = await chrome.storage.local.get("submissions");
  if (!Object.prototype.hasOwnProperty.call(stored, "submissions")) {
    await chrome.storage.local.set({ submissions: [] });
  }
}

export async function readSubmissions() {
  assertTrustedExtensionContext();

  const stored = await chrome.storage.local.get({ submissions: [] });
  if (!Array.isArray(stored.submissions)) {
    throw new Error("Stored submissions are not in the expected format.");
  }

  return stored.submissions;
}

export async function writeSubmissions(submissions) {
  assertTrustedExtensionContext();

  if (!Array.isArray(submissions)) {
    throw new TypeError("Submissions must be an array.");
  }

  await chrome.storage.local.set({ submissions });
}
