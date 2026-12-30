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

  const syncData = await chrome.storage.local.get([
    "githubConfiguration",
    "syncQueue",
    "codeforcesSyncState"
  ]);
  const defaults = {};
  if (!Object.prototype.hasOwnProperty.call(syncData, "githubConfiguration")) {
    defaults.githubConfiguration = null;
  }
  if (!Object.prototype.hasOwnProperty.call(syncData, "syncQueue")) {
    defaults.syncQueue = [];
  }
  if (!Object.prototype.hasOwnProperty.call(syncData, "codeforcesSyncState")) {
    defaults.codeforcesSyncState = null;
  }
  if (Object.keys(defaults).length) {
    await chrome.storage.local.set(defaults);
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

export async function readGitHubConfiguration() {
  assertTrustedExtensionContext();

  const stored = await chrome.storage.local.get({ githubConfiguration: null });
  if (
    stored.githubConfiguration !== null
    && (
      typeof stored.githubConfiguration !== "object"
      || typeof stored.githubConfiguration.token !== "string"
    )
  ) {
    throw new Error("Stored GitHub configuration is not in the expected format.");
  }
  return stored.githubConfiguration;
}

export async function writeGitHubConfiguration(configuration) {
  assertTrustedExtensionContext();

  if (
    configuration !== null
    && (
      typeof configuration !== "object"
      || typeof configuration.owner !== "string"
      || typeof configuration.repository !== "string"
      || typeof configuration.branch !== "string"
      || typeof configuration.token !== "string"
      || typeof configuration.includeSourceCode !== "boolean"
    )
  ) {
    throw new TypeError("GitHub configuration is not in the expected format.");
  }
  await chrome.storage.local.set({ githubConfiguration: configuration });
}

export async function readSyncQueue() {
  assertTrustedExtensionContext();

  const stored = await chrome.storage.local.get({ syncQueue: [] });
  if (!Array.isArray(stored.syncQueue)) {
    throw new Error("Stored synchronization queue is not in the expected format.");
  }
  return stored.syncQueue;
}

export async function writeSyncQueue(queue) {
  assertTrustedExtensionContext();

  if (!Array.isArray(queue)) {
    throw new TypeError("Synchronization queue must be an array.");
  }
  await chrome.storage.local.set({ syncQueue: queue });
}

export async function readCodeforcesSyncState() {
  assertTrustedExtensionContext();

  const stored = await chrome.storage.local.get({ codeforcesSyncState: null });
  if (
    stored.codeforcesSyncState !== null
    && (
      typeof stored.codeforcesSyncState !== "object"
      || Array.isArray(stored.codeforcesSyncState)
    )
  ) {
    throw new Error("Stored Codeforces sync state is not in the expected format.");
  }
  return stored.codeforcesSyncState;
}

export async function writeCodeforcesSyncState(state) {
  assertTrustedExtensionContext();

  if (
    state !== null
    && (
      typeof state !== "object"
      || Array.isArray(state)
      || (
        state.handle !== undefined
        && state.handle !== null
        && typeof state.handle !== "string"
      )
    )
  ) {
    throw new TypeError("Codeforces sync state is not in the expected format.");
  }
  await chrome.storage.local.set({ codeforcesSyncState: state });
}
