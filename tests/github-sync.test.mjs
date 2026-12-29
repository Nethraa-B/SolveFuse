import assert from "node:assert/strict";
import test from "node:test";
import { decodeUtf8Base64 } from "../src/github/client.mjs";
import { createGitHubSyncManager } from "../src/github/sync.mjs";

const TOKEN = "fixture-value-for-auth-tests";
const TARGET = {
  owner: "solvefuse-test",
  repository: "practice-log",
  branch: "main",
  token: TOKEN,
  includeSourceCode: false
};

function submission(overrides = {}) {
  return {
    submissionId: "leetcode:submission:lc-1",
    platformSubmissionId: "lc-1",
    platform: "leetcode",
    problemId: "two-sum",
    problemKey: "leetcode:two-sum",
    problemName: "Two Sum",
    status: "accepted",
    submittedAt: "2026-12-01T10:00:00.000Z",
    capturedAt: "2026-12-01T10:01:00.000Z",
    sourceCodeAvailable: false,
    ...overrides
  };
}

function createMemoryStorage({ submissions = [], configuration = null, queue = [] } = {}) {
  const state = {
    submissions: structuredClone(submissions),
    configuration: structuredClone(configuration),
    queue: structuredClone(queue)
  };
  return {
    state,
    async readSubmissions() {
      return structuredClone(state.submissions);
    },
    async readGitHubConfiguration() {
      return structuredClone(state.configuration);
    },
    async writeGitHubConfiguration(value) {
      state.configuration = structuredClone(value);
    },
    async readSyncQueue() {
      return structuredClone(state.queue);
    },
    async writeSyncQueue(value) {
      state.queue = structuredClone(value);
    }
  };
}

function response(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function apiHarness({ put, repositoryPermissions = { push: true }, initialFile = null } = {}) {
  const calls = [];
  let file = initialFile;
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", headers: options.headers, body: options.body });
    const requestUrl = new URL(String(url));
    if (requestUrl.pathname === "/repos/solvefuse-test/practice-log") {
      return response({ permissions: repositoryPermissions });
    }
    if (requestUrl.pathname.includes("/contents/")) {
      if ((options.method || "GET") === "GET") {
        return file
          ? response(file)
          : response({ message: "Not Found" }, 404);
      }
      if (put) {
        const result = await put({ file, options, requestUrl, setFile: (value) => { file = value; } });
        if (result instanceof Response) {
          return result;
        }
      }
      file = {
        content: JSON.parse(options.body).content,
        encoding: "base64"
      };
      return response({ content: { path: requestUrl.pathname.split("/contents/")[1] } }, 201);
    }
    throw new Error("Unexpected test URL.");
  };
  return { calls, fetchImpl, getFile: () => file };
}

function makeManager({ storage = createMemoryStorage(), fetchImpl, now = () => 1_800_000_000_000, scheduleRetry, clearRetry } = {}) {
  const manager = createGitHubSyncManager({
    storage,
    fetchImpl: fetchImpl || (async () => response({ permissions: { push: true } })),
    now,
    scheduleRetry,
    clearRetry
  });
  return { manager, storage };
}

async function configuredManager(options = {}) {
  const { manager, storage } = makeManager(options);
  const saved = await manager.saveConfiguration(TARGET);
  assert.equal(saved.ok, true);
  return { manager, storage };
}

test("synchronizes a metadata-only submission to a deterministic Markdown file", async () => {
  const harness = apiHarness();
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  const status = await manager.getStatus();
  assert.equal(status.counts.synced, 1);
  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 1);
  assert.equal(harness.calls[0].headers.Authorization, `Bearer ${TOKEN}`);

  const putCall = harness.calls.find((call) => call.method === "PUT");
  const markdown = decodeUtf8Base64(JSON.parse(putCall.body).content);
  assert.match(markdown, /Two Sum/);
  assert.match(markdown, /Problem identity/);
  assert.doesNotMatch(markdown, /Source code/);
  assert.match(putCall.url, /solvfuse\/leetcode\//);
});

test("includes source only when stored and explicitly enabled", async () => {
  const harness = apiHarness();
  const item = submission({
    sourceCodeAvailable: true,
    sourceCode: "const x = `literal`;"
  });
  const storage = createMemoryStorage({ submissions: [item] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration({ ...TARGET, includeSourceCode: true });
  await manager.enqueueSubmission(item);
  await manager.processQueue();

  const putCall = harness.calls.find((call) => call.method === "PUT");
  const markdown = decodeUtf8Base64(JSON.parse(putCall.body).content);
  assert.match(markdown, /## Source code/);
  assert.match(markdown, /const x = `literal`;/);
});

test("does not include available source code without explicit configuration consent", async () => {
  const harness = apiHarness();
  const item = submission({ sourceCodeAvailable: true, sourceCode: "private source" });
  const storage = createMemoryStorage({ submissions: [item] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(item);
  await manager.processQueue();

  const putCall = harness.calls.find((call) => call.method === "PUT");
  assert.doesNotMatch(decodeUtf8Base64(JSON.parse(putCall.body).content), /private source/);
});

test("prevents duplicate queue items and duplicate writes", async () => {
  const harness = apiHarness();
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  assert.equal((await manager.enqueueSubmission(submission())).duplicate, false);
  assert.equal((await manager.enqueueSubmission(submission())).duplicate, true);
  await Promise.all([manager.processQueue(), manager.processQueue()]);

  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 1);
  assert.equal((await manager.getStatus()).counts.synced, 1);
});

test("keeps network failures retryable with bounded backoff", async () => {
  const now = 1_800_000_000_000;
  const harness = apiHarness({
    put: async () => {
      throw new TypeError("fetch failed");
    }
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const scheduled = [];
  const { manager } = makeManager({
    storage,
    fetchImpl: harness.fetchImpl,
    now: () => now,
    scheduleRetry: async (time) => scheduled.push(time)
  });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  const status = await manager.getStatus();
  assert.equal(status.counts.retryable_failure, 1);
  assert.equal(status.failures[0].error, "Network request to GitHub failed.");
  assert.ok(scheduled.some((time) => time >= now + 30_000));
  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 1);
});

test("keeps local submissions and persistent retry state through restart, then syncs once on retry", async () => {
  const now = 1_800_000_000_000;
  const item = submission({ detectedAt: new Date(now - 60_000).toISOString() });
  const storage = createMemoryStorage({ submissions: [item] });
  const failedHarness = apiHarness({
    put: async () => {
      throw new TypeError("temporary network outage");
    }
  });
  const firstManager = makeManager({
    storage,
    fetchImpl: failedHarness.fetchImpl,
    now: () => now
  }).manager;
  await firstManager.saveConfiguration(TARGET);
  await firstManager.enqueueSubmission(item);
  await firstManager.processQueue();

  assert.deepEqual(await storage.readSubmissions(), [item]);
  assert.equal(storage.state.queue[0].status, "retryable_failure");
  assert.ok(storage.state.queue[0].nextAttemptAt > now);
  assert.equal(failedHarness.calls.filter((call) => call.method === "PUT").length, 1);

  const successfulHarness = apiHarness();
  const restartedManager = makeManager({
    storage,
    fetchImpl: successfulHarness.fetchImpl,
    now: () => storage.state.queue[0].nextAttemptAt + 1
  }).manager;
  await restartedManager.recover();
  await restartedManager.processQueue();

  assert.deepEqual(await storage.readSubmissions(), [item]);
  assert.equal(storage.state.queue.length, 1);
  assert.equal(storage.state.queue[0].status, "synced");
  assert.equal(successfulHarness.calls.filter((call) => call.method === "PUT").length, 1);

  await restartedManager.enqueueSubmission(item);
  await restartedManager.processQueue();
  assert.equal(storage.state.queue.length, 1);
  assert.equal(successfulHarness.calls.filter((call) => call.method === "PUT").length, 1);
});

test("blocks authorization failures without exposing response or token details", async () => {
  const harness = apiHarness({
    put: async () => response({ message: `bad token ${TOKEN}` }, 401)
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  const status = await manager.getStatus();
  assert.equal(status.counts.blocked, 1);
  assert.match(status.failures[0].error, /rejected the token/);
  assert.doesNotMatch(JSON.stringify(status), new RegExp(TOKEN));
});

test("configuration and status responses never include the stored token", async () => {
  const { manager } = makeManager();
  const saved = await manager.saveConfiguration(TARGET);
  const status = await manager.getStatus();

  assert.doesNotMatch(JSON.stringify(saved), new RegExp(TOKEN));
  assert.doesNotMatch(JSON.stringify(status), new RegExp(TOKEN));
  assert.equal(status.configuration.configured, true);
});

test("rejects unsafe repository and branch configuration before making requests", async () => {
  const harness = apiHarness();
  const { manager, storage } = makeManager({ fetchImpl: harness.fetchImpl });
  const result = await manager.saveConfiguration({ ...TARGET, branch: "../main" });

  assert.equal(result.ok, false);
  assert.match(result.error, /valid target branch/);
  assert.equal(storage.state.configuration, null);
  assert.equal(harness.calls.length, 0);
});

test("honors GitHub retry headers for rate limits", async () => {
  const now = 1_800_000_000_000;
  const harness = apiHarness({
    put: async () => response(
      { message: "API rate limit exceeded" },
      403,
      { "Retry-After": "120" }
    )
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl, now: () => now });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  const queueItem = storage.state.queue[0];
  assert.equal(queueItem.status, "retryable_failure");
  assert.equal(queueItem.nextAttemptAt, now + 120_000);

  await manager.saveConfiguration(TARGET);
  assert.equal(storage.state.queue[0].status, "retryable_failure");
  assert.equal(storage.state.queue[0].nextAttemptAt, now + 120_000);
  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 1);
});

test("honors the GitHub rate-limit reset header", async () => {
  const now = 1_800_000_000_000;
  const resetAt = Math.floor(now / 1000) + 180;
  const harness = apiHarness({
    put: async () => response(
      { message: "API rate limit exceeded" },
      403,
      { "X-RateLimit-Reset": String(resetAt) }
    )
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl, now: () => now });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  assert.equal(storage.state.queue[0].status, "retryable_failure");
  assert.equal(storage.state.queue[0].nextAttemptAt, resetAt * 1000);
});

test("recovers interrupted in-progress queue entries after restart", async () => {
  const storage = createMemoryStorage({
    submissions: [submission()],
    configuration: structuredClone(TARGET),
    queue: [{
      submissionId: submission().submissionId,
      destination: { owner: TARGET.owner, repository: TARGET.repository, branch: TARGET.branch },
      status: "in_progress",
      attempts: 1,
      nextAttemptAt: null,
      errorCode: null,
      lastError: null,
      createdAt: new Date(1_800_000_000_000).toISOString(),
      updatedAt: new Date(1_800_000_000_000).toISOString()
    }]
  });
  const { manager } = makeManager({ storage });
  await manager.recover();

  const status = await manager.getStatus();
  assert.equal(status.counts.retryable_failure, 1);
  assert.match(status.failures[0].error, /stopped before it could be confirmed/);
});

test("recovers a submission whose queue write was interrupted", async () => {
  const storage = createMemoryStorage({ submissions: [submission()] });
  const writeSyncQueue = storage.writeSyncQueue.bind(storage);
  let failNextWrite = true;
  storage.writeSyncQueue = async (queue) => {
    if (failNextWrite) {
      failNextWrite = false;
      throw new Error("isolated queue write failure");
    }
    return writeSyncQueue(queue);
  };
  const { manager } = makeManager({ storage });

  await assert.rejects(manager.enqueueSubmission(submission()), /isolated queue write failure/);
  await manager.recover();
  assert.equal(storage.state.queue.length, 1);
  assert.equal(storage.state.queue[0].status, "blocked");
  assert.equal(storage.state.queue[0].errorCode, "configuration_missing");
});

test("reconciles an ambiguous write before retrying and does not issue a second PUT", async () => {
  let putCount = 0;
  const harness = apiHarness({
    put: async ({ options, setFile }) => {
      putCount += 1;
      setFile({
        content: JSON.parse(options.body).content,
        encoding: "base64"
      });
      throw new TypeError("connection dropped after server write");
    }
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  assert.equal(putCount, 1);
  assert.equal((await manager.getStatus()).counts.synced, 1);
});

test("does not overwrite an unrelated file at the deterministic path", async () => {
  const harness = apiHarness({
    initialFile: { content: "bm90IHRoZSBzb2x2ZWZ1c2UgZmlsZQ==", encoding: "base64" }
  });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 0);
  const status = await manager.getStatus();
  assert.equal(status.counts.blocked, 1);
  assert.match(status.failures[0].error, /was not overwritten/);
});

test("keeps queued destinations fixed when configuration changes", async () => {
  const harness = apiHarness();
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());

  await manager.saveConfiguration({
    ...TARGET,
    repository: "different-repository"
  });

  assert.equal(storage.state.queue[0].destination.repository, TARGET.repository);
  assert.equal(storage.state.queue[0].status, "blocked");
  assert.equal(storage.state.queue[0].errorCode, "repository_mismatch");
  await manager.processQueue();
  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 0);
});

test("does not claim write access from a repository read without permission data", async () => {
  const harness = apiHarness({ repositoryPermissions: null });
  const { manager } = makeManager({ fetchImpl: harness.fetchImpl });
  const result = await manager.testConnection(TARGET);

  assert.equal(result.ok, true);
  assert.equal(result.writeAccess, null);
  assert.match(result.message, /did not report a repository push role/);
  assert.equal(harness.calls.some((call) => call.method === "PUT"), false);
});

test("does not claim token write access from the repository account's push role", async () => {
  const harness = apiHarness({ repositoryPermissions: { push: true } });
  const { manager } = makeManager({ fetchImpl: harness.fetchImpl });
  const result = await manager.testConnection(TARGET);

  assert.equal(result.writeAccess, null);
  assert.equal(result.repositoryPushPermission, true);
  assert.match(result.message, /not confirmed until a file sync succeeds/);
});

test("blocks writes when GitHub reports the account has no repository push role", async () => {
  const harness = apiHarness({ repositoryPermissions: { push: false } });
  const storage = createMemoryStorage({ submissions: [submission()] });
  const { manager } = makeManager({ storage, fetchImpl: harness.fetchImpl });
  await manager.saveConfiguration(TARGET);
  await manager.enqueueSubmission(submission());
  await manager.processQueue();

  assert.equal(harness.calls.filter((call) => call.method === "PUT").length, 0);
  assert.equal((await manager.getStatus()).counts.blocked, 1);
});
