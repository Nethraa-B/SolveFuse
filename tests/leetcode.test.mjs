import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createSubmissionProcessor } from "../src/core/processor.mjs";
import { submissionMarkdown } from "../src/github/format.mjs";
import { validateLeetCodeCaptureMessage } from "../src/platforms/leetcode/message-validation.mjs";

const require = createRequire(import.meta.url);
const detector = require("../src/platforms/leetcode/detector.js");
const EXTENSION_ID = "test-extension-id";

function fakeElement({ text = "", attributes = {}, hrefs = [], selectors = {} } = {}) {
  return {
    innerText: text,
    textContent: text,
    href: attributes.href,
    className: attributes.class || "",
    isConnected: true,
    matches(selector) {
      return selector.includes("tr") && attributes.tagName === "TR"
        || selector.includes("[role='row']") && attributes.role === "row";
    },
    closest(selector) {
      return attributes.closest?.[selector] || null;
    },
    getAttribute(name) {
      return attributes[name] ?? null;
    },
    querySelectorAll(selector) {
      return selectors[selector] || (selector === "a[href]"
        ? hrefs.map((href) => fakeElement({ attributes: { href } }))
        : []);
    },
    querySelector(selector) {
      return selectors[selector] || null;
    }
  };
}

function fakeDocument({
  href = "https://leetcode.com/problems/two-sum/",
  resultText = "Accepted\nRuntime: 4 ms\nMemory: 40 MB",
  resultHref = "/submissions/detail/12345/",
  title = "Two Sum",
  canonical = "https://leetcode.com/problems/two-sum/"
} = {}) {
  const result = fakeElement({
    text: resultText,
    attributes: { "data-e2e-locator": "submission-result" },
    hrefs: resultHref ? [resultHref] : []
  });
  const heading = fakeElement({ text: title });
  const main = {
    querySelector(selector) {
      if (selector === '[data-cy="question-title"], h1' || selector === "h1") {
        return heading;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes("submission-result")) {
        return [result];
      }
      return [];
    }
  };
  const document = {
    body: main,
    querySelector(selector) {
      if (selector === "main") {
        return main;
      }
      if (selector === 'link[rel="canonical"]') {
        return canonical ? { href: canonical } : null;
      }
      if (selector === "h1") {
        return heading;
      }
      return null;
    }
  };
  return { document, href };
}

function tableCell(text, time = null) {
  return fakeElement({
    text,
    selectors: time ? { "time[datetime]": time, time } : {}
  });
}

function submissionRow({ id, values, time = null }) {
  const cells = values.map((value, index) => tableCell(value, index === 0 ? time : null));
  const table = {
    querySelectorAll(selector) {
      return selector === "thead th"
        ? ["Time", "Status", "Language", "Runtime", "Memory"].map((text) => fakeElement({ text }))
        : [];
    }
  };
  return fakeElement({
    text: values.join("\n"),
    attributes: {
      tagName: "TR",
      closest: { table }
    },
    hrefs: [`/submissions/detail/${id}/`],
    selectors: { td: cells }
  });
}

function detailPageWithRows(rows, { topicTags = [], difficulty } = {}) {
  const heading = fakeElement({ text: "Two Sum" });
  const tags = topicTags.map((tag) => fakeElement({
    text: tag,
    attributes: { href: `/tag/${tag.toLowerCase().replace(/ /g, "-")}/` }
  }));
  const difficultyNode = difficulty
    ? fakeElement({ text: difficulty, attributes: { class: `text-difficulty-${difficulty.toLowerCase()}` } })
    : null;
  const main = {
    querySelector(selector) {
      return selector === '[data-cy="question-title"], h1' || selector === "h1"
        ? heading
        : null;
    },
    querySelectorAll(selector) {
      if (selector.includes("submission-result")) return rows;
      if (selector.includes("/tag/")) return tags;
      if (selector.includes("text-difficulty-") || selector.includes("data-difficulty")) {
        return difficultyNode ? [difficultyNode] : [];
      }
      return [];
    }
  };
  return {
    document: {
      body: main,
      querySelector(selector) {
        if (selector === "main") return main;
        if (selector === 'link[rel="canonical"]') {
          return { href: "https://leetcode.com/problems/two-sum/" };
        }
        if (selector === "h1") return heading;
        return null;
      }
    },
    href: "https://leetcode.com/submissions/detail/12345/"
  };
}

function validMessage(overrides = {}) {
  return {
    type: "CAPTURE_LEETCODE_ACCEPTED",
    submission: {
      platform: "leetcode",
      platformSubmissionId: "12345",
      problemId: "two-sum",
      problemUrl: "https://leetcode.com/problems/two-sum/",
      problemName: "Two Sum",
      status: "accepted",
      submittedAtRelative: "2 hours ago",
      detectedAt: "2026-12-29T05:40:00.000Z",
      ...overrides
    }
  };
}

function sender(overrides = {}) {
  return {
    id: EXTENSION_ID,
    origin: "https://leetcode.com",
    url: "https://leetcode.com/problems/two-sum/",
    frameId: 0,
    ...overrides
  };
}

test("detects an accepted problem-page result only when its panel links a stable submission", () => {
  const { document, href } = fakeDocument();
  const snapshot = detector.collectSnapshot(document, href);
  const submission = detector.mapSubmission(snapshot);

  assert.ok(submission, JSON.stringify(snapshot));
  assert.equal(submission.platform, "leetcode");
  assert.equal(submission.platformSubmissionId, "12345");
  assert.equal(submission.problemId, "two-sum");
  assert.equal(submission.problemUrl, "https://leetcode.com/problems/two-sum/");
  assert.equal(submission.status, "accepted");
  assert.equal(submission.runtime, "4 ms");
  assert.equal(submission.memory, "40 MB");
  assert.equal(Object.hasOwn(submission, "sourceCode"), false);
});

test("detects accepted status on a submission-result URL", () => {
  const { document } = fakeDocument({
    href: "https://leetcode.com/submissions/detail/12345/",
    resultHref: null
  });
  const snapshot = detector.collectSnapshot(document, "https://leetcode.com/submissions/detail/12345/");

  assert.equal(snapshot.accepted, true);
  assert.equal(snapshot.platformSubmissionId, "12345");
});

test("does not treat rejected, pending, or test-case output as accepted submissions", () => {
  for (const resultText of ["Wrong Answer", "Pending", "Running", "Accepted"]) {
    const { document, href } = fakeDocument({
      resultText,
      resultHref: resultText === "Accepted" ? null : "/submissions/detail/12345/"
    });
    const snapshot = detector.collectSnapshot(document, href);
    assert.equal(snapshot.accepted, false, `${resultText} must not be captured`);
  }
});

test("leaves missing optional metadata absent and refuses captures without stable identities", () => {
  const { document, href } = fakeDocument({
    resultText: "Accepted",
    title: "",
    canonical: null
  });
  const snapshot = detector.collectSnapshot(document, href);
  const submission = detector.mapSubmission(snapshot);

  assert.ok(submission, JSON.stringify(snapshot));
  assert.equal(submission.problemName, undefined);
  assert.equal(submission.difficulty, undefined);
  assert.equal(submission.topicTags, undefined);
  assert.equal(submission.submittedAt, undefined);
  assert.equal(submission.submittedAtRelative, undefined);
  assert.equal(detector.mapSubmission({ ...snapshot, platformSubmissionId: undefined }), null);
  assert.equal(detector.mapSubmission({ ...snapshot, problemId: undefined }), null);
});

test("extracts metadata only from the accepted row matching the exact submission ID", () => {
  const unrelated = submissionRow({
    id: "99999",
    values: ["3 days ago", "Accepted", "Python3", "12 ms", "48 MB"]
  });
  const matching = submissionRow({
    id: "12345",
    values: ["2 hours ago", "Accepted", "JavaScript", "4 ms", "40 MB"]
  });
  const { document, href } = detailPageWithRows([unrelated, matching], {
    topicTags: ["Array", "Hash Table"],
    difficulty: "Medium"
  });

  const submission = detector.mapSubmission(detector.collectSnapshot(document, href));
  assert.equal(submission.platformSubmissionId, "12345");
  assert.equal(submission.language, "JavaScript");
  assert.equal(submission.runtime, "4 ms");
  assert.equal(submission.memory, "40 MB");
  assert.equal(submission.submittedAt, undefined);
  assert.equal(submission.submittedAtRelative, "2 hours ago");
  assert.deepEqual(submission.topicTags, ["Array", "Hash Table"]);
  assert.equal(submission.difficulty, "Medium");
});

test("uses exact submission datetimes only when supplied by the matching row", () => {
  const exactTime = fakeElement({
    text: "2 hours ago",
    attributes: { datetime: "2026-12-29T05:30:00.000Z" }
  });
  exactTime.dateTime = "2026-12-29T05:30:00.000Z";
  const row = submissionRow({
    id: "12345",
    values: ["2 hours ago", "Accepted", "JavaScript", "4 ms", "40 MB"],
    time: exactTime
  });
  const { document, href } = detailPageWithRows([row]);
  const submission = detector.mapSubmission(detector.collectSnapshot(document, href));

  assert.equal(submission.submittedAt, "2026-12-29T05:30:00.000Z");
  assert.equal(submission.submittedAtRelative, "2 hours ago");
});

test("settles delayed metadata for a bounded window without changing the detection timestamp", () => {
  let scheduled;
  const captures = [];
  const detectedAt = "2026-12-29T05:40:00.000Z";
  const settler = detector.createMetadataSettler({
    waitMs: 5000,
    now: () => detectedAt,
    setTimer(callback, delay) {
      scheduled = { callback, delay };
      return scheduled;
    },
    clearTimer() {},
    onCapture(snapshot) {
      captures.push(snapshot);
    }
  });

  settler.observe({
    accepted: true,
    platformSubmissionId: "12345",
    problemId: "two-sum"
  });
  assert.equal(scheduled.delay, 5000);
  settler.observe({
    accepted: true,
    platformSubmissionId: "12345",
    problemId: "two-sum",
    language: "JavaScript",
    runtime: "4 ms"
  });
  scheduled.callback();

  assert.equal(captures.length, 1);
  assert.equal(captures[0].language, "JavaScript");
  assert.equal(captures[0].detectedAt, detectedAt);
});

test("normalization, local storage, and GitHub Markdown preserve available metadata", async () => {
  let stored = [];
  const processor = createSubmissionProcessor({
    async readSubmissions() {
      return structuredClone(stored);
    },
    async writeSubmissions(submissions) {
      stored = structuredClone(submissions);
    }
  });
  const detectedAt = "2026-12-29T05:40:00.000Z";
  const result = await processor.capture({
    platform: "leetcode",
    platformSubmissionId: "12345",
    problemId: "two-sum",
    status: "accepted",
    difficulty: "Medium",
    submittedAtRelative: "2 hours ago",
    detectedAt,
    language: "JavaScript",
    runtime: "4 ms",
    memory: "40 MB",
    topicTags: ["Array", "Hash Table"]
  });
  assert.equal(result.valid, true);
  assert.equal(stored.length, 1);
  assert.equal(stored[0].submittedAt, undefined);
  assert.equal(stored[0].submittedAtRelative, "2 hours ago");
  assert.equal(stored[0].detectedAt, detectedAt);
  assert.equal(stored[0].language, "JavaScript");
  assert.equal(stored[0].runtime, "4 ms");
  assert.equal(stored[0].memory, "40 MB");
  assert.deepEqual(stored[0].topicTags, ["Array", "Hash Table"]);

  const markdown = submissionMarkdown(stored[0]);
  assert.match(markdown, /Submission time \(relative\):\*\* 2 hours ago/);
  assert.match(markdown, /Detected at:\*\* 2026-12-29T05:40:00\.000Z/);
  assert.match(markdown, /Language:\*\* JavaScript/);
  assert.match(markdown, /Runtime:\*\* 4 ms/);
  assert.match(markdown, /Memory:\*\* 40 MB/);
  assert.match(markdown, /Topics:\*\* Array, Hash Table/);
  assert.match(markdown, /Difficulty:\*\* Medium/);
  assert.doesNotMatch(markdown, /Submitted at:/);
});

test("does not rewrite an existing stored record when a duplicate later has more metadata", async () => {
  let stored = [{
    submissionId: "leetcode:submission:12345",
    platform: "leetcode",
    platformSubmissionId: "12345",
    problemId: "two-sum",
    problemKey: "leetcode:two-sum",
    status: "accepted",
    capturedAt: "2026-12-29T05:00:00.000Z",
    sourceCodeAvailable: false
  }];
  const original = structuredClone(stored);
  const processor = createSubmissionProcessor({
    async readSubmissions() {
      return structuredClone(stored);
    },
    async writeSubmissions(submissions) {
      stored = structuredClone(submissions);
    }
  });

  const result = await processor.capture({
    platform: "leetcode",
    platformSubmissionId: "12345",
    problemId: "two-sum",
    status: "accepted",
    language: "JavaScript",
    runtime: "4 ms"
  });

  assert.equal(result.duplicate, true);
  assert.deepEqual(stored, original);
});

test("maps LeetCode details to the common submission platform schema", () => {
  const mapped = detector.mapSubmission({
    accepted: true,
    platformSubmissionId: "6789",
    problemId: "valid-parentheses",
    problemUrl: "https://leetcode.com/problems/valid-parentheses/",
    problemName: "Valid Parentheses",
    difficulty: "Easy",
    topicTags: ["Stack", "String", "Stack"],
    language: "JavaScript",
    status: "accepted"
  });

  assert.deepEqual(mapped, {
    platform: "leetcode",
    platformSubmissionId: "6789",
    problemId: "valid-parentheses",
    problemUrl: "https://leetcode.com/problems/valid-parentheses/",
    status: "accepted",
    problemName: "Valid Parentheses",
    difficulty: "Easy",
    topicTags: ["Stack", "String"],
    language: "JavaScript"
  });
});

test("deduplicates repeated DOM observations and accepts a new stable submission ID", () => {
  const deduper = detector.createObservationDeduper();

  assert.equal(deduper.begin("12345"), true);
  assert.equal(deduper.begin("12345"), false);
  deduper.finish("12345", true);
  assert.equal(deduper.begin("12345"), false);
  assert.equal(deduper.begin("12346"), true);
});

test("SPA navigation tracker reacts once to each changed URL", () => {
  const navigations = [];
  const tracker = detector.createNavigationTracker(
    "https://leetcode.com/problems/two-sum/",
    (url) => navigations.push(url)
  );
  const next = "https://leetcode.com/problems/valid-parentheses/";

  assert.equal(tracker.check(next), true);
  assert.equal(tracker.check(next), false);
  assert.deepEqual(navigations, [next]);
});

test("rejects malformed or unauthorized LeetCode capture messages", () => {
  assert.equal(validateLeetCodeCaptureMessage(
    validMessage(),
    sender(),
    EXTENSION_ID
  ).valid, true);

  const invalidCases = [
    [validMessage({ status: "pending" }), sender()],
    [validMessage({ sourceCode: "not allowed" }), sender()],
    [validMessage({ platform: "codeforces" }), sender()],
    [validMessage(), sender({ origin: "https://attacker.example" })],
    [validMessage(), sender({ frameId: 2 })],
    [validMessage(), sender({ url: "https://leetcode.com/discuss/" })],
    [validMessage(), sender({ url: "https://leetcode.com/problems/two-sum/submissions/999/" })],
    [validMessage({ problemId: "different-problem" }), sender()],
    [{ ...validMessage(), extra: true }, sender()]
  ];

  for (const [message, messageSender] of invalidCases) {
    assert.equal(validateLeetCodeCaptureMessage(message, messageSender, EXTENSION_ID).valid, false);
  }
});
