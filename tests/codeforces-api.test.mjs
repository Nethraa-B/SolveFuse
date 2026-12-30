import assert from "node:assert/strict";
import test from "node:test";
import {
  CodeforcesApiError,
  fetchCodeforcesSubmissions,
  normalizeCodeforcesHandle,
  normalizeCodeforcesSubmission,
  parseCodeforcesResponse
} from "../src/platforms/codeforces/api.mjs";

function apiSubmission(overrides = {}) {
  return {
    id: 987654,
    contestId: 1900,
    creationTimeSeconds: 1_766_000_000,
    verdict: "OK",
    programmingLanguage: "GNU C++20 (64)",
    problem: {
      contestId: 1900,
      index: "A",
      name: "Array Problem",
      rating: 800,
      tags: ["implementation", "math"]
    },
    ...overrides
  };
}

test("normalizes accepted Codeforces submissions to the common model", () => {
  const result = normalizeCodeforcesSubmission(apiSubmission());

  assert.equal(result.accepted, true);
  assert.deepEqual(result.submission, {
    platform: "codeforces",
    platformSubmissionId: "987654",
    problemId: "contest-1900-A",
    problemUrl: "https://codeforces.com/problemset/problem/1900/A",
    contestId: 1900,
    problemIndex: "A",
    status: "accepted",
    submittedAt: new Date(1_766_000_000 * 1000).toISOString(),
    problemName: "Array Problem",
    language: "GNU C++20 (64)",
    rating: 800,
    topicTags: ["implementation", "math"]
  });
  assert.equal(Object.hasOwn(result.submission, "difficulty"), false);
  assert.equal(Object.hasOwn(result.submission, "sourceCode"), false);
});

test("normalizes non-OK verdicts as non-accepted and omits unavailable metadata", () => {
  const result = normalizeCodeforcesSubmission(apiSubmission({
    verdict: "WRONG_ANSWER",
    programmingLanguage: undefined,
    problem: {
      contestId: 1900,
      index: "B"
    }
  }));

  assert.equal(result.accepted, false);
  assert.equal(result.id, 987654);
  assert.equal(result.submittedAt, new Date(1_766_000_000 * 1000).toISOString());
  assert.equal(Object.hasOwn(result, "submission"), false);
});

test("accepts only exact Codeforces OK verdicts", () => {
  for (const verdict of ["OK", "WRONG_ANSWER", "TIME_LIMIT_EXCEEDED", null, undefined]) {
    const result = normalizeCodeforcesSubmission(apiSubmission({ verdict }));
    assert.equal(result.accepted, verdict === "OK");
  }
});

test("rejects malformed identities and timestamps", () => {
  assert.throws(
    () => normalizeCodeforcesSubmission(apiSubmission({ id: "987654" })),
    (error) => error instanceof CodeforcesApiError && error.code === "malformed_response"
  );
  assert.throws(
    () => normalizeCodeforcesSubmission(apiSubmission({ creationTimeSeconds: 0 })),
    (error) => error instanceof CodeforcesApiError && error.code === "malformed_response"
  );
  assert.throws(
    () => normalizeCodeforcesSubmission(apiSubmission({ problem: { contestId: 1900, index: "../A" } })),
    (error) => error instanceof CodeforcesApiError && error.code === "malformed_response"
  );
});

test("validates handles without requiring secrets or credentials", () => {
  assert.equal(normalizeCodeforcesHandle("  Tourist "), "Tourist");
  assert.equal(normalizeCodeforcesHandle("handle_name-2"), "handle_name-2");
  for (const handle of ["", "has spaces", "bad/handle", "a".repeat(25), null]) {
    assert.equal(normalizeCodeforcesHandle(handle), null);
  }
});

test("parses successful envelopes and reports invalid-handle or API errors safely", () => {
  assert.equal(parseCodeforcesResponse({ status: "OK", result: [] }).length, 0);
  assert.throws(
    () => parseCodeforcesResponse({
      status: "FAILED",
      comment: "handles: User with handle unknown not found"
    }),
    (error) => error instanceof CodeforcesApiError && error.code === "invalid_handle"
  );
  assert.throws(
    () => parseCodeforcesResponse({ status: "FAILED", comment: "Request limit exceeded" }),
    (error) => error instanceof CodeforcesApiError && error.code === "rate_limit"
  );
  assert.throws(
    () => parseCodeforcesResponse({ status: "OK", result: {} }),
    (error) => error instanceof CodeforcesApiError && error.code === "malformed_response"
  );
});

test("requests only the public user.status endpoint without credentials", async () => {
  let request;
  const result = await fetchCodeforcesSubmissions(async (url, options) => {
    request = { url: new URL(url), options };
    return new Response(JSON.stringify({ status: "OK", result: [] }));
  }, "Tourist", { from: 4, count: 20 });

  assert.equal(result.length, 0);
  assert.equal(request.url.origin, "https://codeforces.com");
  assert.equal(request.url.pathname, "/api/user.status");
  assert.equal(request.url.searchParams.get("handle"), "Tourist");
  assert.equal(request.url.searchParams.get("from"), "4");
  assert.equal(request.url.searchParams.get("count"), "20");
  assert.equal(request.options.credentials, "omit");
  assert.equal(Object.hasOwn(request.options.headers, "Authorization"), false);
});

test("maps network and HTTP rate-limit errors to safe messages", async () => {
  await assert.rejects(
    fetchCodeforcesSubmissions(async () => { throw new Error("private network detail"); }, "Tourist", { from: 1, count: 1 }),
    (error) => error.code === "network_error" && !error.message.includes("private network detail")
  );
  await assert.rejects(
    fetchCodeforcesSubmissions(async () => new Response("", { status: 429 }), "Tourist", { from: 1, count: 1 }),
    (error) => error.code === "rate_limit"
  );
});
