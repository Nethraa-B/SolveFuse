import { normalizeSubmission } from "../../core/submissions.mjs";

const MESSAGE_FIELDS = new Set(["type", "submission"]);
const SUBMISSION_FIELDS = new Set([
  "platform",
  "platformSubmissionId",
  "problemId",
  "problemKey",
  "problemName",
  "problemUrl",
  "status",
  "submittedAt",
  "submittedAtRelative",
  "detectedAt",
  "language",
  "difficulty",
  "rating",
  "topicTags",
  "runtime",
  "memory"
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function leetCodeProblemSlug(value) {
  try {
    const url = new URL(value);
    if (url.origin !== "https://leetcode.com") {
      return null;
    }
    const match = url.pathname.match(/^\/problems\/([a-z0-9-]+)\/?$/i);
    return match?.[1]?.toLowerCase() || null;
  } catch {
    return null;
  }
}

function isSupportedSenderPage(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://leetcode.com"
      && (
        /^\/problems\/[a-z0-9-]+(?:\/|$)/i.test(url.pathname)
        || /^\/submissions\/detail\/\d+(?:\/|$)/i.test(url.pathname)
      );
  } catch {
    return false;
  }
}

function validationError(error) {
  return { valid: false, error };
}

export function validateLeetCodeCaptureMessage(message, sender, extensionId) {
  if (
    !isRecord(message)
    || Object.keys(message).some((field) => !MESSAGE_FIELDS.has(field))
    || message.type !== "CAPTURE_LEETCODE_ACCEPTED"
  ) {
    return validationError("Unsupported LeetCode capture message.");
  }

  if (
    !sender
    || sender.id !== extensionId
    || sender.origin !== "https://leetcode.com"
    || sender.frameId !== 0
    || !isSupportedSenderPage(sender.url)
  ) {
    return validationError("LeetCode captures are accepted only from a top-level LeetCode problem or submission page.");
  }

  const submission = message.submission;
  if (
    !isRecord(submission)
    || Object.keys(submission).some((field) => !SUBMISSION_FIELDS.has(field))
    || submission.platform !== "leetcode"
    || submission.status !== "accepted"
    || typeof submission.platformSubmissionId !== "string"
    || !/^\d+$/.test(submission.platformSubmissionId)
  ) {
    return validationError("LeetCode capture payload is invalid or not confirmed accepted.");
  }

  const slug = leetCodeProblemSlug(submission.problemUrl);
  if (!slug || submission.problemId !== slug) {
    return validationError("LeetCode problem URL and stable problem slug must match.");
  }

  const pageUrl = new URL(sender.url);
  const pageSlug = pageUrl.pathname.match(/^\/problems\/([a-z0-9-]+)(?:\/|$)/i)?.[1]?.toLowerCase();
  const detailId = pageUrl.pathname.match(
    /^\/(?:submissions\/detail\/\d+|problems\/[a-z0-9-]+\/submissions\/(\d+))(?:\/|$)/i
  )?.[1] || pageUrl.pathname.match(/^\/submissions\/detail\/(\d+)(?:\/|$)/i)?.[1];
  if ((pageSlug && pageSlug !== slug) || (detailId && detailId !== submission.platformSubmissionId)) {
    return validationError("LeetCode submission does not match the page being observed.");
  }

  const normalized = normalizeSubmission(submission);
  if (!normalized.valid) {
    return validationError(normalized.error);
  }
  return { valid: true, submission };
}
