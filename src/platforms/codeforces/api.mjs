export const CODEFORCES_API_URL = "https://codeforces.com/api/user.status";

export class CodeforcesApiError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CodeforcesApiError";
    this.code = code;
  }
}

export function normalizeCodeforcesHandle(value) {
  if (typeof value !== "string") {
    return null;
  }
  const handle = value.trim();
  return /^[A-Za-z0-9_-]{1,24}$/.test(handle) ? handle : null;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function positiveSafeInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export function normalizeCodeforcesSubmission(input) {
  if (!isRecord(input) || !positiveSafeInteger(input.id)) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned a submission with an invalid ID.");
  }
  if (!positiveSafeInteger(input.creationTimeSeconds) || !isRecord(input.problem)) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an incomplete submission record.");
  }

  const problemIndex = input.problem.index;
  const contestId = input.problem.contestId ?? input.contestId;
  if (
    !positiveSafeInteger(contestId)
    || typeof problemIndex !== "string"
    || !/^[A-Za-z0-9]+$/.test(problemIndex)
  ) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an invalid problem identity.");
  }

  const submittedAt = new Date(input.creationTimeSeconds * 1000);
  if (!Number.isFinite(submittedAt.getTime())) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an invalid submission timestamp.");
  }

  if (input.verdict !== "OK") {
    return {
      accepted: false,
      id: input.id,
      submittedAt: submittedAt.toISOString()
    };
  }

  const problemId = `contest-${contestId}-${problemIndex}`;
  const submission = {
    platform: "codeforces",
    platformSubmissionId: String(input.id),
    problemId,
    problemUrl: `https://codeforces.com/problemset/problem/${contestId}/${problemIndex}`,
    contestId,
    problemIndex,
    status: "accepted",
    submittedAt: submittedAt.toISOString()
  };

  if (typeof input.problem.name === "string" && input.problem.name.trim()) {
    submission.problemName = input.problem.name.trim();
  }
  if (typeof input.programmingLanguage === "string" && input.programmingLanguage.trim()) {
    submission.language = input.programmingLanguage.trim();
  }
  if (Number.isSafeInteger(input.problem.rating) && input.problem.rating >= 0) {
    submission.rating = input.problem.rating;
  }
  if (Array.isArray(input.problem.tags)) {
    const topicTags = [...new Set(input.problem.tags.filter(
      (tag) => typeof tag === "string" && tag.trim()
    ).map((tag) => tag.trim()))];
    if (topicTags.length) {
      submission.topicTags = topicTags;
    }
  }

  return { accepted: true, id: input.id, submittedAt: submittedAt.toISOString(), submission };
}

function failureFromComment(comment) {
  const message = typeof comment === "string" ? comment.toLowerCase() : "";
  if (/handle.{0,40}(not found|does not exist)|user.{0,40}(not found|does not exist)/.test(message)) {
    return new CodeforcesApiError("invalid_handle", "Codeforces could not find that handle.");
  }
  if (/limit|too many|rate/.test(message)) {
    return new CodeforcesApiError("rate_limit", "Codeforces rate-limited the request. Try again later.");
  }
  return new CodeforcesApiError("api_error", "Codeforces could not complete the user.status request.");
}

export function parseCodeforcesResponse(payload) {
  if (!isRecord(payload)) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an invalid API response.");
  }
  if (payload.status === "FAILED") {
    throw failureFromComment(payload.comment);
  }
  if (payload.status !== "OK" || !Array.isArray(payload.result)) {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an invalid user.status response.");
  }
  return payload.result.map(normalizeCodeforcesSubmission);
}

export async function fetchCodeforcesSubmissions(fetchImpl, handle, { from, count }) {
  const url = new URL(CODEFORCES_API_URL);
  url.searchParams.set("handle", handle);
  url.searchParams.set("from", String(from));
  url.searchParams.set("count", String(count));

  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      headers: { Accept: "application/json" }
    });
  } catch {
    throw new CodeforcesApiError("network_error", "Could not reach the Codeforces API. Check the connection and try again.");
  }

  if (response.status === 429) {
    throw new CodeforcesApiError("rate_limit", "Codeforces rate-limited the request. Try again later.");
  }
  if (response.status >= 500) {
    throw new CodeforcesApiError("network_error", "Codeforces is temporarily unavailable. Try again later.");
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new CodeforcesApiError("malformed_response", "Codeforces returned an unreadable API response.");
  }

  if (!response.ok) {
    if (payload?.status === "FAILED") {
      throw failureFromComment(payload.comment);
    }
    throw new CodeforcesApiError("api_error", "Codeforces rejected the user.status request.");
  }

  return parseCodeforcesResponse(payload);
}
