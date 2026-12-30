import { decodeUtf8Base64, GitHubApiError } from "./client.mjs";

function hashSegment(value) {
  let hash = 14695981039346656037n;
  const bytes = new TextEncoder().encode(value);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 1099511628211n) & 0xFFFFFFFFFFFFFFFFn;
  }
  return hash.toString(36);
}

function safePathSegment(value) {
  const original = String(value);
  const slug = original
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 48) || "item";
  return `${slug}-${hashSegment(original)}`;
}

export function submissionPath(submission) {
  const problemIdentity = submission.problemId ?? submission.problemKey;
  return [
    "solvfuse",
    submission.platform,
    safePathSegment(problemIdentity),
    `${safePathSegment(submission.submissionId)}.md`
  ].join("/");
}

function markdownText(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function addField(lines, label, value) {
  if (value !== undefined && value !== null && value !== "") {
    lines.push(`- **${label}:** ${markdownText(value)}`);
  }
}

export function submissionMarkdown(submission, { includeSourceCode = false } = {}) {
  const lines = [
    `# ${markdownText(submission.problemName || submission.problemKey)}`,
    "",
    "## Submission metadata",
    ""
  ];

  addField(lines, "Platform", submission.platform);
  addField(lines, "Problem identity", submission.problemId ?? submission.problemKey);
  addField(lines, "Problem URL", submission.problemUrl);
  addField(lines, "Contest ID", submission.contestId);
  addField(lines, "Problem index", submission.problemIndex);
  addField(lines, "Submission identity", submission.platformSubmissionId ?? submission.submissionId);
  addField(lines, "Status", submission.status);
  addField(lines, "Submitted at", submission.submittedAt);
  addField(lines, "Submission time (relative)", submission.submittedAtRelative);
  addField(lines, "Detected at", submission.detectedAt);
  addField(lines, "Language", submission.language);
  addField(lines, "Difficulty", submission.difficulty);
  addField(lines, "Rating", submission.rating);
  addField(lines, "Topics", Array.isArray(submission.topicTags) ? submission.topicTags.join(", ") : undefined);
  addField(lines, "Primary topic", submission.primaryTopic);
  addField(lines, "Runtime", submission.runtime);
  addField(lines, "Memory", submission.memory);

  if (
    includeSourceCode
    && submission.sourceCodeAvailable === true
    && typeof submission.sourceCode === "string"
  ) {
    let longestFence = 0;
    for (const match of submission.sourceCode.matchAll(/`+/g)) {
      longestFence = Math.max(longestFence, match[0].length);
    }
    const fence = "`".repeat(Math.max(3, longestFence + 1));
    const language = typeof submission.language === "string"
      ? submission.language.replace(/[^A-Za-z0-9#+._-]/g, "")
      : "";
    lines.push("", "## Source code", "", `${fence}${language}`, submission.sourceCode, fence);
  }

  return `${lines.join("\n")}\n`;
}

export async function fileMatchesContent(file, expectedContent) {
  if (!file || typeof file.content !== "string" || file.encoding !== "base64") {
    return false;
  }
  try {
    return decodeUtf8Base64(file.content) === expectedContent;
  } catch {
    throw new GitHubApiError("file_conflict", "The existing destination file could not be safely compared.");
  }
}
