export const SUPPORTED_PLATFORMS = Object.freeze([
  "leetcode",
  "geeksforgeeks",
  "codeforces"
]);

const OPTIONAL_TEXT_FIELDS = [
  "language",
  "difficulty",
  "primaryTopic",
  "submittedAtRelative",
  "problemIndex"
];

const OPTIONAL_MEASURE_FIELDS = [
  "rating",
  "runtime",
  "memory"
];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readIdentifier(value) {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return String(value);
  }
  return null;
}

function resultError(error) {
  return { valid: false, error };
}

export function normalizeSubmission(input, capturedAt = new Date().toISOString()) {
  if (!isRecord(input)) {
    return resultError("Submission must be an object.");
  }

  if (typeof input.platform !== "string" || !SUPPORTED_PLATFORMS.includes(input.platform)) {
    return resultError("Platform must be leetcode, geeksforgeeks, or codeforces.");
  }

  if (typeof input.status !== "string" || input.status.trim().toLowerCase() !== "accepted") {
    return resultError("Only confirmed accepted submissions can be stored.");
  }

  const platformSubmissionId = readIdentifier(input.platformSubmissionId);
  const suppliedSubmissionId = readIdentifier(input.submissionId);
  if (
    platformSubmissionId
    && suppliedSubmissionId
    && suppliedSubmissionId !== platformSubmissionId
    && suppliedSubmissionId !== `${input.platform}:submission:${encodeURIComponent(platformSubmissionId)}`
  ) {
    return resultError("Submission identity fields do not match.");
  }

  const externalSubmissionId = platformSubmissionId || suppliedSubmissionId;
  if (!externalSubmissionId) {
    return resultError("A stable platformSubmissionId or submissionId is required.");
  }

  const problemId = readIdentifier(input.problemId);
  const suppliedProblemKey = readIdentifier(input.problemKey);
  if (!problemId && !suppliedProblemKey) {
    return resultError("A stable problemId or problemKey is required.");
  }

  const problemIdentifier = problemId || suppliedProblemKey;
  const platformPrefix = `${input.platform}:`;
  let normalizedProblemKeyIdentifier = suppliedProblemKey;
  if (suppliedProblemKey?.startsWith(platformPrefix)) {
    normalizedProblemKeyIdentifier = suppliedProblemKey.slice(platformPrefix.length);
    try {
      normalizedProblemKeyIdentifier = decodeURIComponent(normalizedProblemKeyIdentifier);
    } catch {
      return resultError("problemKey has an invalid encoded identity.");
    }
  }
  if (
    problemId
    && suppliedProblemKey
    && normalizedProblemKeyIdentifier !== problemId
  ) {
    return resultError("Problem identity fields do not match.");
  }
  const unprefixedProblemIdentifier = problemId || normalizedProblemKeyIdentifier || problemIdentifier;

  const submission = {
    submissionId: `${input.platform}:submission:${encodeURIComponent(externalSubmissionId)}`,
    platform: input.platform,
    platformSubmissionId: externalSubmissionId,
    problemKey: `${input.platform}:${encodeURIComponent(unprefixedProblemIdentifier)}`,
    status: "accepted",
    capturedAt
  };

  if (problemId) {
    submission.problemId = problemId;
  } else if (input.problemId !== undefined) {
    return resultError("problemId must be a non-empty string or safe integer when provided.");
  }

  for (const field of ["problemName", "problemUrl"]) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== "string" || input[field].trim() === "") {
        return resultError(`${field} must be a non-empty string when provided.`);
      }
      submission[field] = input[field].trim();
    }
  }

  if (input.submittedAt !== undefined) {
    if (typeof input.submittedAt !== "string" || !Number.isFinite(Date.parse(input.submittedAt))) {
      return resultError("submittedAt must be a valid date string when provided.");
    }
    submission.submittedAt = new Date(input.submittedAt).toISOString();
  }

  if (input.detectedAt !== undefined) {
    if (typeof input.detectedAt !== "string" || !Number.isFinite(Date.parse(input.detectedAt))) {
      return resultError("detectedAt must be a valid date string when provided.");
    }
    submission.detectedAt = new Date(input.detectedAt).toISOString();
  }

  if (input.contestId !== undefined) {
    if (!Number.isSafeInteger(input.contestId) || input.contestId <= 0) {
      return resultError("contestId must be a positive safe integer when provided.");
    }
    submission.contestId = input.contestId;
  }

  for (const field of OPTIONAL_TEXT_FIELDS) {
    if (input[field] !== undefined) {
      if (typeof input[field] !== "string" || input[field].trim() === "") {
        return resultError(`${field} must be a non-empty string when provided.`);
      }
      submission[field] = input[field].trim();
    }
  }

  for (const field of OPTIONAL_MEASURE_FIELDS) {
    if (input[field] !== undefined) {
      const value = input[field];
      if (
        !(typeof value === "number" && Number.isFinite(value) && value >= 0)
        && !(typeof value === "string" && value.trim() !== "")
      ) {
        return resultError(`${field} must be a non-negative number or non-empty string when provided.`);
      }
      submission[field] = typeof value === "string" ? value.trim() : value;
    }
  }

  if (input.topicTags !== undefined) {
    if (
      !Array.isArray(input.topicTags)
      || input.topicTags.some((tag) => typeof tag !== "string" || tag.trim() === "")
    ) {
      return resultError("topicTags must be an array of non-empty strings when provided.");
    }
    submission.topicTags = [...new Set(input.topicTags.map((tag) => tag.trim()))];
  }

  if (input.sourceCode !== undefined) {
    if (typeof input.sourceCode !== "string") {
      return resultError("sourceCode must be a string when provided.");
    }
    submission.sourceCode = input.sourceCode;
    submission.sourceCodeAvailable = true;
  } else {
    submission.sourceCodeAvailable = false;
  }

  return { valid: true, submission };
}

export function calculateSubmissionStats(submissions) {
  const platforms = Object.fromEntries(
    SUPPORTED_PLATFORMS.map((platform) => [
      platform,
      { uniqueSolvedProblems: 0, acceptedSubmissions: 0 }
    ])
  );
  const submissionIds = new Set();
  const problemKeys = Object.fromEntries(
    SUPPORTED_PLATFORMS.map((platform) => [platform, new Set()])
  );

  if (!Array.isArray(submissions)) {
    throw new TypeError("Submissions must be an array.");
  }

  for (const submission of submissions) {
    if (
      !isRecord(submission)
      || !SUPPORTED_PLATFORMS.includes(submission.platform)
      || typeof submission.status !== "string"
      || submission.status.toLowerCase() !== "accepted"
      || typeof submission.submissionId !== "string"
      || submission.submissionId.trim() === ""
    ) {
      continue;
    }

    const identity = `${submission.platform}:${submission.submissionId}`;
    if (submissionIds.has(identity)) {
      continue;
    }
    submissionIds.add(identity);
    platforms[submission.platform].acceptedSubmissions += 1;

    if (typeof submission.problemKey === "string" && submission.problemKey.trim() !== "") {
      problemKeys[submission.platform].add(submission.problemKey);
    }
  }

  for (const platform of SUPPORTED_PLATFORMS) {
    platforms[platform].uniqueSolvedProblems = problemKeys[platform].size;
  }

  return {
    totalUniqueSolvedProblems: SUPPORTED_PLATFORMS.reduce(
      (total, platform) => total + platforms[platform].uniqueSolvedProblems,
      0
    ),
    totalAcceptedSubmissions: SUPPORTED_PLATFORMS.reduce(
      (total, platform) => total + platforms[platform].acceptedSubmissions,
      0
    ),
    platforms
  };
}
