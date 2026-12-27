import assert from "node:assert/strict";
import test from "node:test";
import { createSubmissionProcessor } from "../src/core/processor.mjs";
import {
  calculateSubmissionStats,
  normalizeSubmission
} from "../src/core/submissions.mjs";

function acceptedSubmission(overrides = {}) {
  return {
    platform: "leetcode",
    platformSubmissionId: "submission-1",
    problemId: "two-sum",
    problemName: "Two Sum",
    status: "accepted",
    submittedAt: "2026-12-01T10:00:00.000Z",
    ...overrides
  };
}

function createMemoryStorage(initial = []) {
  let submissions = structuredClone(initial);
  return {
    readSubmissions: async () => structuredClone(submissions),
    writeSubmissions: async (next) => {
      submissions = structuredClone(next);
    },
    getSubmissions: () => structuredClone(submissions)
  };
}

test("normalizes a valid accepted submission and its optional metadata", () => {
  const result = normalizeSubmission(acceptedSubmission({
    language: "JavaScript",
    difficulty: "Easy",
    rating: 1200,
    topicTags: ["Array", "Hash Table", "Array"],
    primaryTopic: "Arrays",
    runtime: 2,
    memory: "40 MB",
    sourceCode: "const answer = 42;"
  }), "2026-12-02T10:00:00.000Z");

  assert.equal(result.valid, true);
  assert.equal(result.submission.submissionId, "leetcode:submission:submission-1");
  assert.equal(result.submission.problemKey, "leetcode:two-sum");
  assert.deepEqual(result.submission.topicTags, ["Array", "Hash Table"]);
  assert.equal(result.submission.sourceCodeAvailable, true);
});

test("rejects rejected and pending submissions without storage changes", async () => {
  const storage = createMemoryStorage([{
    submissionId: "existing",
    platform: "leetcode",
    status: "accepted",
    problemKey: "leetcode:existing"
  }]);
  const processor = createSubmissionProcessor(storage);

  for (const status of ["rejected", "pending"]) {
    const result = await processor.capture(acceptedSubmission({ status }));
    assert.equal(result.valid, false);
  }
  assert.equal(storage.getSubmissions().length, 1);
});

test("allows absent optional metadata and metadata-only submissions", () => {
  const result = normalizeSubmission(acceptedSubmission(), "2026-12-02T10:00:00.000Z");

  assert.equal(result.valid, true);
  for (const field of ["language", "difficulty", "rating", "topicTags", "primaryTopic", "runtime", "memory", "sourceCode"]) {
    assert.equal(Object.hasOwn(result.submission, field), false);
  }
  assert.equal(result.submission.sourceCodeAvailable, false);
});

test("requires reliable submission and problem identities", () => {
  const missingSubmissionId = normalizeSubmission(acceptedSubmission({
    platformSubmissionId: undefined
  }));
  const missingProblemId = normalizeSubmission(acceptedSubmission({
    problemId: undefined
  }));

  assert.match(missingSubmissionId.error, /stable platformSubmissionId or submissionId/);
  assert.match(missingProblemId.error, /stable problemId or problemKey/);
});

test("deduplicates the same submission while retaining distinct attempts for one problem", async () => {
  const storage = createMemoryStorage();
  const processor = createSubmissionProcessor(storage);

  const first = await processor.capture(acceptedSubmission());
  const duplicate = await processor.capture(acceptedSubmission());
  const secondAttempt = await processor.capture(acceptedSubmission({
    platformSubmissionId: "submission-2"
  }));

  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  assert.equal(secondAttempt.duplicate, false);
  assert.equal(storage.getSubmissions().length, 2);

  const stats = calculateSubmissionStats(storage.getSubmissions());
  assert.equal(stats.totalUniqueSolvedProblems, 1);
  assert.equal(stats.totalAcceptedSubmissions, 2);
});

test("keeps identically named problems distinct across platforms", async () => {
  const storage = createMemoryStorage();
  const processor = createSubmissionProcessor(storage);

  await processor.capture(acceptedSubmission());
  await processor.capture(acceptedSubmission({
    platform: "geeksforgeeks",
    platformSubmissionId: "gfg-1",
    problemId: "two-sum"
  }));

  const saved = storage.getSubmissions();
  assert.notEqual(saved[0].problemKey, saved[1].problemKey);
  assert.equal(calculateSubmissionStats(saved).totalUniqueSolvedProblems, 2);
});

test("rejects invalid platform identifiers", () => {
  const result = normalizeSubmission(acceptedSubmission({ platform: "unknown" }));

  assert.equal(result.valid, false);
  assert.match(result.error, /Platform must be/);
});

test("calculates overall and per-platform counts without counting duplicate identities", () => {
  const stats = calculateSubmissionStats([
    {
      submissionId: "leetcode:submission:1",
      platform: "leetcode",
      status: "accepted",
      problemKey: "leetcode:two-sum"
    },
    {
      submissionId: "leetcode:submission:2",
      platform: "leetcode",
      status: "accepted",
      problemKey: "leetcode:two-sum"
    },
    {
      submissionId: "leetcode:submission:2",
      platform: "leetcode",
      status: "accepted",
      problemKey: "leetcode:another"
    },
    {
      submissionId: "gfg:submission:1",
      platform: "geeksforgeeks",
      status: "accepted",
      problemKey: "geeksforgeeks:two-sum"
    },
    {
      submissionId: "cf:submission:1",
      platform: "codeforces",
      status: "accepted",
      problemKey: "codeforces:4a"
    },
    {
      submissionId: "ignored",
      platform: "codeforces",
      status: "pending",
      problemKey: "codeforces:5a"
    }
  ]);

  assert.deepEqual(stats, {
    totalUniqueSolvedProblems: 3,
    totalAcceptedSubmissions: 4,
    platforms: {
      leetcode: { uniqueSolvedProblems: 1, acceptedSubmissions: 2 },
      geeksforgeeks: { uniqueSolvedProblems: 1, acceptedSubmissions: 1 },
      codeforces: { uniqueSolvedProblems: 1, acceptedSubmissions: 1 }
    }
  });
});

test("serializes concurrent captures and preserves unique submission records", async () => {
  const storage = createMemoryStorage();
  const processor = createSubmissionProcessor(storage);

  const results = await Promise.all([
    processor.capture(acceptedSubmission()),
    processor.capture(acceptedSubmission()),
    processor.capture(acceptedSubmission({ platformSubmissionId: "submission-2" })),
    processor.capture(acceptedSubmission({ platformSubmissionId: "submission-3" }))
  ]);

  assert.equal(results.filter((result) => result.duplicate).length, 1);
  assert.equal(storage.getSubmissions().length, 3);
});

test("reports storage write failures and keeps prior data intact", async () => {
  const original = [{
    submissionId: "existing",
    platform: "leetcode",
    status: "accepted",
    problemKey: "leetcode:existing"
  }];
  const storage = createMemoryStorage(original);
  const writeSubmissions = storage.writeSubmissions;
  let shouldFail = true;
  storage.writeSubmissions = async (next) => {
    if (shouldFail) {
      shouldFail = false;
      throw new Error("storage unavailable");
    }
    await writeSubmissions(next);
  };
  const processor = createSubmissionProcessor(storage);

  await assert.rejects(processor.capture(acceptedSubmission()), /storage unavailable/);
  assert.deepEqual(storage.getSubmissions(), original);

  const recovered = await processor.capture(acceptedSubmission({ platformSubmissionId: "submission-after-failure" }));
  assert.equal(recovered.valid, true);
  assert.equal(recovered.duplicate, false);
  assert.equal(storage.getSubmissions().length, 2);
});
