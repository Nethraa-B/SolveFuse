import assert from "node:assert/strict";
import test from "node:test";
import { createSubmissionProcessor } from "../src/core/processor.mjs";
import { calculateSubmissionStats } from "../src/core/submissions.mjs";
import { submissionMarkdown } from "../src/github/format.mjs";
import { createCodeforcesSyncManager } from "../src/platforms/codeforces/sync.mjs";

const HANDLE = "Tourist";

function apiSubmission(id, {
  verdict = "OK",
  index = "A",
  creationTimeSeconds = 1_766_000_000,
  contestId = 1900
} = {}) {
  return {
    id,
    contestId,
    creationTimeSeconds,
    verdict,
    programmingLanguage: "GNU C++20",
    problem: {
      contestId,
      index,
      name: `Problem ${index}`,
      rating: 800,
      tags: ["implementation"]
    }
  };
}

function createEnvironment({
  records = [],
  initialSubmissions = [],
  pageSize = 2,
  maxPagesPerSync = 5,
  failure,
  queueFailure
} = {}) {
  let submissions = structuredClone(initialSubmissions);
  let codeforcesSyncState = null;
  const queue = [];
  const calls = [];
  const sleeps = [];
  let clock = 1_800_000_000_000;
  let queueProcessCount = 0;
  let apiRecords = structuredClone(records);
  let currentFailure = failure;
  let currentQueueFailure = queueFailure;
  const storage = {
    async readSubmissions() {
      return structuredClone(submissions);
    },
    async writeSubmissions(value) {
      submissions = structuredClone(value);
    },
    async readCodeforcesSyncState() {
      return structuredClone(codeforcesSyncState);
    },
    async writeCodeforcesSyncState(value) {
      codeforcesSyncState = structuredClone(value);
    }
  };
  const githubSyncManager = {
    async enqueueSubmission(submission) {
      if (currentQueueFailure) return currentQueueFailure(submission);
      const duplicate = queue.includes(submission.submissionId);
      if (!duplicate) queue.push(submission.submissionId);
      return { ok: true, duplicate };
    },
    async processQueue() {
      queueProcessCount += 1;
    }
  };
  const fetchImpl = async (url, options) => {
    const requestUrl = new URL(url);
    const from = Number(requestUrl.searchParams.get("from"));
    const count = Number(requestUrl.searchParams.get("count"));
    calls.push({ requestUrl, options, from, count });
    if (currentFailure) {
      const failureResponse = await currentFailure(requestUrl, calls.length);
      if (failureResponse) return failureResponse;
    }
    return new Response(JSON.stringify({
      status: "OK",
      result: apiRecords.slice(from - 1, from - 1 + count)
    }));
  };
  const createManager = (overrides = {}) => createCodeforcesSyncManager({
    storage,
    submissionProcessor: createSubmissionProcessor(storage),
    githubSyncManager,
    fetchImpl,
    now: () => clock,
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      clock += milliseconds;
    },
    pageSize,
    maxPagesPerSync,
    ...overrides
  });

  return {
    calls,
    createManager,
    getCodeforcesSyncState: () => structuredClone(codeforcesSyncState),
    getQueue: () => [...queue],
    getQueueProcessCount: () => queueProcessCount,
    getSubmissions: () => structuredClone(submissions),
    getSleeps: () => [...sleeps],
    setFailure(value) {
      currentFailure = value;
    },
    setQueueFailure(value) {
      currentQueueFailure = value;
    },
    setRecords(value) {
      apiRecords = structuredClone(value);
    },
    storage
  };
}

test("initial connection validates the handle and establishes a no-import baseline", async () => {
  const env = createEnvironment({
    records: [apiSubmission(20), apiSubmission(19, { index: "B" })]
  });
  const manager = env.createManager();

  const result = await manager.saveHandle(HANDLE);
  assert.equal(result.ok, true);
  assert.match(result.message, /Earlier submissions were not imported/);
  assert.equal(env.getCodeforcesSyncState().cursorId, 20);
  assert.equal(env.getCodeforcesSyncState().handle, HANDLE);
  assert.equal(env.getSubmissions().length, 0);
  assert.equal(env.getQueue().length, 0);
  assert.equal(env.calls[0].requestUrl.pathname, "/api/user.status");
  assert.equal(env.calls[0].options.credentials, "omit");
});

test("incremental pagination imports only OK submissions and keeps repeated attempts distinct", async () => {
  const env = createEnvironment({
    records: [apiSubmission(30), apiSubmission(29, { index: "B" })]
  });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([
    apiSubmission(33),
    apiSubmission(32),
    apiSubmission(31, { verdict: "WRONG_ANSWER" }),
    apiSubmission(30),
    apiSubmission(29, { index: "B" })
  ]);

  const result = await manager.syncNow();
  assert.equal(result.ok, true);
  assert.equal(result.imported, 2);
  assert.equal(env.getSubmissions().length, 2);
  assert.equal(env.getQueue().length, 2);
  assert.equal(env.getSubmissions()[0].problemId, "contest-1900-A");
  assert.equal(env.getSubmissions()[0].contestId, 1900);
  assert.equal(env.getSubmissions()[0].problemIndex, "A");
  assert.equal(env.getSubmissions()[0].submittedAt, new Date(1_766_000_000 * 1000).toISOString());
  assert.equal(env.getSubmissions()[0].rating, 800);
  assert.equal(env.getSubmissions()[0].difficulty, undefined);
  const markdown = submissionMarkdown(env.getSubmissions()[0]);
  assert.match(markdown, /Contest ID:\*\* 1900/);
  assert.match(markdown, /Problem index:\*\* A/);
  assert.match(markdown, /Rating:\*\* 800/);
  assert.match(markdown, /Topics:\*\* implementation/);
  assert.doesNotMatch(markdown, /Difficulty:/);
  assert.deepEqual(calculateSubmissionStats(env.getSubmissions()), {
    totalUniqueSolvedProblems: 1,
    totalAcceptedSubmissions: 2,
    platforms: {
      leetcode: { uniqueSolvedProblems: 0, acceptedSubmissions: 0 },
      geeksforgeeks: { uniqueSolvedProblems: 0, acceptedSubmissions: 0 },
      codeforces: { uniqueSolvedProblems: 1, acceptedSubmissions: 2 }
    }
  });
  assert.deepEqual(env.calls.slice(1).map((call) => call.from), [1, 3]);
});

test("repeated API polls and manager restarts do not duplicate submissions or queue entries", async () => {
  const env = createEnvironment({ records: [apiSubmission(50)] });
  const firstManager = env.createManager();
  await firstManager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(51), apiSubmission(50)]);

  await firstManager.syncNow();
  const restartedManager = env.createManager();
  const result = await restartedManager.runScheduledWork();

  assert.equal(result.imported, 0);
  assert.equal(env.getSubmissions().length, 1);
  assert.equal(env.getQueue().length, 1);
  assert.equal(env.getCodeforcesSyncState().cursorId, 51);
});

test("bounded pagination stores a continuation and resumes safely after manager recreation", async () => {
  const env = createEnvironment({
    records: [apiSubmission(10)],
    pageSize: 2,
    maxPagesPerSync: 1
  });
  const firstManager = env.createManager();
  await firstManager.saveHandle(HANDLE);
  env.setRecords([
    apiSubmission(15),
    apiSubmission(14, { index: "B" }),
    apiSubmission(13, { index: "C" }),
    apiSubmission(12, { index: "D" }),
    apiSubmission(10)
  ]);

  const partial = await firstManager.syncNow();
  assert.equal(partial.ok, false);
  assert.equal(env.getCodeforcesSyncState().cursorId, 10);
  assert.equal(env.getCodeforcesSyncState().continuationFrom, 3);
  assert.equal(env.getSubmissions().length, 2);

  const restartedManager = env.createManager({ maxPagesPerSync: 4 });
  const completed = await restartedManager.syncNow();
  assert.equal(completed.ok, true);
  assert.equal(env.getCodeforcesSyncState().cursorId, 15);
  assert.equal(env.getCodeforcesSyncState().continuationFrom, null);
  assert.equal(env.getSubmissions().length, 4);
  assert.equal(env.getQueue().length, 4);
  assert.deepEqual(env.calls.slice(2).map((call) => call.from), [1, 3, 5]);
});

test("new submissions shifting offset pages do not skip records during continuation", async () => {
  const env = createEnvironment({
    records: [apiSubmission(10)],
    pageSize: 2,
    maxPagesPerSync: 2
  });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([
    apiSubmission(15),
    apiSubmission(14, { index: "B" }),
    apiSubmission(13, { index: "C" }),
    apiSubmission(12, { index: "D" }),
    apiSubmission(11, { index: "E" }),
    apiSubmission(10)
  ]);
  const firstPartial = await manager.syncNow();
  assert.equal(firstPartial.ok, false);
  assert.equal(env.getCodeforcesSyncState().continuationFrom, 5);

  env.setRecords([
    apiSubmission(19),
    apiSubmission(18, { index: "B" }),
    apiSubmission(17, { index: "C" }),
    apiSubmission(16, { index: "D" }),
    apiSubmission(15),
    apiSubmission(14, { index: "B" }),
    apiSubmission(13, { index: "C" }),
    apiSubmission(12, { index: "D" }),
    apiSubmission(11, { index: "E" }),
    apiSubmission(10)
  ]);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    await manager.syncNow();
  }

  assert.equal(env.getCodeforcesSyncState().cursorId, 19);
  assert.equal(env.getCodeforcesSyncState().continuationFrom, null);
  assert.deepEqual(
    env.getSubmissions().map((submission) => submission.platformSubmissionId).sort(),
    ["11", "12", "13", "14", "15", "16", "17", "18", "19"]
  );
  assert.equal(env.getQueue().length, 9);
});

test("network and API failures retain the previous cursor and all local submissions", async () => {
  const existing = {
    platform: "leetcode",
    platformSubmissionId: "lc-old",
    problemId: "two-sum",
    status: "accepted"
  };
  const env = createEnvironment({
    records: [apiSubmission(80)],
    initialSubmissions: [existing]
  });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  const originalCursor = env.getCodeforcesSyncState().cursorId;
  env.setRecords([apiSubmission(82), apiSubmission(80)]);
  env.setFailure(async () => { throw new Error("offline"); });

  const failed = await manager.syncNow();
  assert.equal(failed.ok, false);
  assert.match(failed.error, /Could not reach the Codeforces API/);
  assert.equal(env.getCodeforcesSyncState().cursorId, originalCursor);
  assert.deepEqual(env.getSubmissions(), [existing]);

  env.setFailure(() => new Response(JSON.stringify({
    status: "FAILED",
    comment: "Unexpected API error"
  })));
  const apiFailed = await manager.syncNow();
  assert.equal(apiFailed.ok, false);
  assert.match(apiFailed.error, /could not complete the user.status request/);
  assert.equal(env.getCodeforcesSyncState().cursorId, originalCursor);
  assert.deepEqual(env.getSubmissions(), [existing]);
});

test("queue failure keeps imported submissions and cursor retries without duplication", async () => {
  const env = createEnvironment({
    records: [apiSubmission(140)],
    queueFailure: () => ({ ok: false, error: "isolated queue failure" })
  });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(142), apiSubmission(141, { index: "B" }), apiSubmission(140)]);

  const failed = await manager.syncNow();
  assert.equal(failed.ok, false);
  assert.equal(env.getCodeforcesSyncState().cursorId, 140);
  assert.equal(env.getSubmissions().length, 1);
  assert.equal(env.getQueue().length, 0);

  env.setQueueFailure(null);
  const retried = await manager.syncNow();
  assert.equal(retried.ok, true);
  assert.equal(retried.imported, 1);
  assert.equal(retried.duplicates, 1);
  assert.equal(env.getCodeforcesSyncState().cursorId, 142);
  assert.equal(env.getSubmissions().length, 2);
  assert.equal(env.getQueue().length, 2);
});

test("records queued before a later page failure still reach the GitHub queue processor", async () => {
  const env = createEnvironment({
    records: [apiSubmission(140)],
    pageSize: 1
  });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(142), apiSubmission(141, { index: "B" }), apiSubmission(140)]);
  env.setFailure(async (_url, callCount) => {
    if (callCount === 3) {
      return new Response(JSON.stringify({
        status: "FAILED",
        comment: "Temporary API failure"
      }));
    }
    return null;
  });

  const result = await manager.syncNow();
  assert.equal(result.ok, false);
  assert.equal(env.getCodeforcesSyncState().cursorId, 140);
  assert.equal(env.getSubmissions().length, 1);
  assert.equal(env.getQueue().length, 1);
  assert.equal(env.getQueueProcessCount(), 1);
});

test("invalid handles and malformed pages do not replace configuration or advance progress", async () => {
  const env = createEnvironment({ records: [apiSubmission(90)] });
  const manager = env.createManager();
  assert.equal((await manager.saveHandle("not a handle")).ok, false);
  assert.equal(env.calls.length, 0);

  await manager.saveHandle(HANDLE);
  const originalCursor = env.getCodeforcesSyncState().cursorId;
  env.setFailure(() => new Response(JSON.stringify({ status: "OK", result: [{ id: "broken" }] })));
  const result = await manager.syncNow();

  assert.equal(result.ok, false);
  assert.match(result.error, /submission with an invalid ID/);
  assert.equal(env.getCodeforcesSyncState().cursorId, originalCursor);
  assert.equal(env.getSubmissions().length, 0);
});

test("manual and scheduled calls share one active sync and API calls are rate limited", async () => {
  const env = createEnvironment({ records: [apiSubmission(100)] });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(102), apiSubmission(101), apiSubmission(100)]);

  const manual = manager.syncNow();
  const scheduled = manager.runScheduledWork();
  assert.equal(manual, scheduled);
  await Promise.all([manual, scheduled]);

  assert.equal(env.calls.filter((call) => call.from === 1 && call.count === 2).length, 1);
  assert.ok(env.getSleeps().every((duration) => duration > 0 && duration <= 2000));
  assert.equal(env.getSubmissions().length, 2);
});

test("saving the same handle preserves its existing synchronization cursor", async () => {
  const env = createEnvironment({ records: [apiSubmission(120)] });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(122), apiSubmission(120)]);
  await manager.syncNow();
  const cursor = env.getCodeforcesSyncState().cursorId;

  const savedAgain = await manager.saveHandle(` ${HANDLE} `);
  assert.equal(savedAgain.ok, true);
  assert.equal(env.getCodeforcesSyncState().cursorId, cursor);
  assert.match(savedAgain.message, /existing sync position was kept/);
});

test("disconnect clears Codeforces configuration but preserves captured submissions", async () => {
  const env = createEnvironment({ records: [apiSubmission(130)] });
  const manager = env.createManager();
  await manager.saveHandle(HANDLE);
  env.setRecords([apiSubmission(131), apiSubmission(130)]);
  await manager.syncNow();
  const localRecords = env.getSubmissions();

  const result = await manager.disconnect();
  assert.equal(result.ok, true);
  assert.equal((await manager.getStatus()).configured, false);
  assert.deepEqual(env.getSubmissions(), localRecords);
});
