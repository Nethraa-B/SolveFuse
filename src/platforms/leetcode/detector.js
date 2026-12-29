(function exposeLeetCodeDetector(root, createDetector) {
  const detector = createDetector();
  if (typeof module === "object" && module.exports) {
    module.exports = detector;
  }
  if (root) {
    root.SolveFuseLeetCode = detector;
  }
})(typeof globalThis === "object" ? globalThis : this, function createDetector() {
  "use strict";

  const RESULT_SELECTOR = [
    '[data-e2e-locator*="submission-result"]',
    '[data-e2e-locator*="submission-status"]',
    '[role="status"]',
    '[aria-live="polite"]',
    '[aria-live="assertive"]',
    ".text-green-s"
  ].join(",");
  const CAPTURE_CANDIDATE_SELECTOR = `${RESULT_SELECTOR}, tr, [role="row"]`;

  function supportedPageUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:"
        && url.hostname === "leetcode.com"
        && (/^\/problems\/[^/]+(?:\/|$)/i.test(url.pathname)
          || /^\/submissions\/detail\/\d+(?:\/|$)/i.test(url.pathname));
    } catch {
      return false;
    }
  }

  function problemSlugFromPath(pathname) {
    const match = pathname.match(/^\/problems\/([^/]+)(?:\/|$)/i);
    if (!match) {
      return null;
    }
    try {
      const slug = decodeURIComponent(match[1]);
      return /^[a-z0-9-]+$/i.test(slug) ? slug.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  function submissionIdFromUrl(value) {
    try {
      const url = new URL(value, "https://leetcode.com");
      if (url.hostname !== "leetcode.com" || url.protocol !== "https:") {
        return null;
      }
      const match = url.pathname.match(
        /^\/(?:submissions\/detail\/\d+|problems\/[^/]+\/submissions\/(\d+))(?:\/|$)/i
      ) || url.pathname.match(/^\/submissions\/detail\/(\d+)(?:\/|$)/i);
      const id = match && (match[1] || url.pathname.match(/^\/submissions\/detail\/(\d+)/i)?.[1]);
      return id || null;
    } catch {
      return null;
    }
  }

  function readText(element) {
    return String(element?.innerText || element?.textContent || "")
      .replace(/\u00a0/g, " ")
      .trim();
  }

  function isVisible(element) {
    if (
      !element
      || element.hidden
      || element.getAttribute?.("aria-hidden") === "true"
      || element.isConnected === false
    ) {
      return false;
    }

    const view = element.ownerDocument?.defaultView;
    if (view?.getComputedStyle) {
      const style = view.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        return false;
      }
    }
    return typeof element.getClientRects !== "function" || element.getClientRects().length > 0;
  }

  function acceptedStatus(text) {
    const firstLine = String(text)
      .replace(/\u00a0/g, " ")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (!firstLine) {
      return false;
    }
    return /^accepted(?:$|\s*(?:[|·—-]\s*|(?:runtime|memory|language|submitted(?:\s+at)?)\s*:))/i
      .test(firstLine);
  }

  function candidateSubmissionIds(candidate, baseUrl) {
    const ids = [];
    for (const href of candidate.hrefs || []) {
      try {
        const id = submissionIdFromUrl(new URL(href, baseUrl).href);
        if (id) ids.push(id);
      } catch {
        continue;
      }
    }
    return [...new Set(ids)];
  }

  function candidateIsAccepted(candidate) {
    const lines = candidate.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return candidate.source === "submission-row"
      ? lines.some(acceptedStatus)
      : acceptedStatus(candidate.text);
  }

  function candidateForSubmission(submissionId, candidates, href) {
    const routeHasSubmissionId = Boolean(submissionIdFromUrl(href));
    const acceptedCandidates = candidates.filter((candidate) => candidateIsAccepted(candidate));
    const matchingIdentity = acceptedCandidates.find((candidate) => (
      candidateSubmissionIds(candidate, href).includes(submissionId)
    ));
    if (matchingIdentity) {
      return matchingIdentity;
    }
    return acceptedCandidates.find((candidate) => {
      const ids = candidateSubmissionIds(candidate, href);
      return ids.length === 0 && routeHasSubmissionId && candidate.source !== "submission-row";
    });
  }

  function acceptedSubmissionId(href, candidates) {
    if (!supportedPageUrl(href)) {
      return null;
    }
    const fromRoute = submissionIdFromUrl(href);
    if (fromRoute) {
      return candidateForSubmission(fromRoute, candidates, href) ? fromRoute : null;
    }

    for (const candidate of candidates) {
      if (candidateIsAccepted(candidate)) {
        const ids = candidateSubmissionIds(candidate, href);
        const [id] = ids;
        if (id && ids.length === 1) {
          return id;
        }
      }
    }
    return null;
  }

  function safeCanonicalUrl(value, expectedSlug) {
    try {
      const url = new URL(value, "https://leetcode.com");
      const slug = problemSlugFromPath(url.pathname);
      if (url.origin !== "https://leetcode.com" || !slug || slug !== expectedSlug) {
        return null;
      }
      return `https://leetcode.com/problems/${slug}/`;
    } catch {
      return null;
    }
  }

  function problemReference(document, href, problemName) {
    const currentUrl = new URL(href);
    let slug = problemSlugFromPath(currentUrl.pathname);
    const canonical = document.querySelector('link[rel="canonical"]')?.href;

    if (!slug && canonical) {
      try {
        const canonicalUrl = new URL(canonical, href);
        if (canonicalUrl.origin === "https://leetcode.com") {
          slug = problemSlugFromPath(canonicalUrl.pathname);
        }
      } catch {
        slug = null;
      }
    }

    if (!slug) {
      const main = document.querySelector("main") || document.body;
      const links = Array.from(main?.querySelectorAll('a[href*="/problems/"]') || []);
      const matchedLink = links.find((link) => (
        problemName
        && readText(link).toLowerCase() === problemName.toLowerCase()
      ));
      if (matchedLink) {
        try {
          const linkUrl = new URL(matchedLink.href, href);
          if (linkUrl.origin === "https://leetcode.com") {
            slug = problemSlugFromPath(linkUrl.pathname);
          }
        } catch {
          slug = null;
        }
      }
    }

    if (!slug) {
      return null;
    }
    return {
      slug,
      url: safeCanonicalUrl(canonical || href, slug)
        || `https://leetcode.com/problems/${slug}/`
    };
  }

  function difficultyFromDocument(document) {
    const root = document.querySelector("main") || document.body;
    const nodes = Array.from(root?.querySelectorAll('[class*="text-difficulty-"], [data-difficulty]') || []);
    for (const node of nodes) {
      const explicit = node.getAttribute("data-difficulty");
      const classes = String(node.className || "");
      const match = classes.match(/text-difficulty-(easy|medium|hard)/i);
      const value = (explicit || match?.[1] || readText(node)).trim().toLowerCase();
      if (["easy", "medium", "hard"].includes(value)) {
        return value[0].toUpperCase() + value.slice(1);
      }
    }
    return undefined;
  }

  function topicTagsFromDocument(document) {
    const root = document.querySelector("main") || document.body;
    const tags = Array.from(root?.querySelectorAll('a[href*="/tag/"], [data-topic-tag], [data-cy="topic-tag"]') || [])
      .filter((node) => isVisible(node) && !node.closest?.("tr, [role='row']"))
      .map((node) => node.getAttribute("data-topic-tag") || readText(node))
      .filter(Boolean);
    return [...new Set(tags)].slice(0, 30);
  }

  function labeledValue(root, label) {
    if (!root) {
      return undefined;
    }
    const expected = new RegExp(`^${label}(?:\\s*[:：])?$`, "i");
    const labelNodes = Array.from(root.querySelectorAll("dt, th, [data-e2e-locator]"));
    for (const node of labelNodes) {
      if (!expected.test(readText(node))) {
        continue;
      }
      const sibling = node.nextElementSibling;
      if (sibling && readText(sibling)) {
        return readText(sibling);
      }
      const row = node.closest("tr");
      const cells = row ? Array.from(row.querySelectorAll("th, td")) : [];
      const valueCell = cells.find((cell) => cell !== node && readText(cell));
      if (valueCell) {
        return readText(valueCell);
      }
    }

    const lines = readText(root).split(/\r?\n/).map((line) => line.trim());
    const index = lines.findIndex((line) => expected.test(line));
    if (index >= 0 && lines[index + 1]) {
      return lines[index + 1];
    }
    const inline = lines.find((line) => new RegExp(`^${label}\\s*[:：]\\s*.+$`, "i").test(line));
    return inline?.replace(new RegExp(`^${label}\\s*[:：]\\s*`, "i"), "").trim() || undefined;
  }

  function rowMetadata(row) {
    const cells = Array.from(row.querySelectorAll("td"));
    const headers = Array.from(row.closest?.("table")?.querySelectorAll("thead th") || [])
      .map(readText);
    const valueFor = (pattern) => {
      const index = headers.findIndex((header) => pattern.test(header));
      if (index < 0 || !cells[index]) {
        return undefined;
      }
      const cell = cells[index];
      const time = cell.querySelector("time[datetime]");
      return {
        text: readText(cell) || undefined,
        exactTime: time?.dateTime || time?.getAttribute("datetime") || undefined
      };
    };

    return {
      language: valueFor(/^(?:programming\s+)?language$/i)?.text,
      runtime: valueFor(/^runtime$/i)?.text,
      memory: valueFor(/^memory$/i)?.text,
      time: valueFor(/^(?:submitted(?:\s+at)?|submission\s+time|date|time)$/i)
    };
  }

  function exactTimestamp(element, metadata) {
    const values = [
      element?.querySelector("time[datetime]")?.dateTime,
      element?.querySelector("time[datetime]")?.getAttribute("datetime"),
      metadata?.time?.exactTime
    ];
    const value = values.find((candidate) => (
      typeof candidate === "string" && candidate.trim() && Number.isFinite(Date.parse(candidate))
    ));
    return value ? new Date(value).toISOString() : undefined;
  }

  function relativeTimestamp(element, metadata) {
    const value = metadata?.time?.text
      || readText(element?.querySelector("time"))
      || undefined;
    if (!value || Number.isFinite(Date.parse(value))) {
      return undefined;
    }
    return value;
  }

  function metadataFromDocument(document, href, resultCandidates) {
    const main = document.querySelector("main") || document.body;
    const titleElement = main?.querySelector('[data-cy="question-title"], h1')
      || document.querySelector("h1");
    const problemName = readText(titleElement) || undefined;
    const reference = problemReference(document, href, problemName);
    const submissionId = acceptedSubmissionId(href, resultCandidates);
    const resultRoot = submissionId
      ? candidateForSubmission(submissionId, resultCandidates, href)
      : undefined;
    const rowData = resultRoot?.source === "submission-row"
      ? rowMetadata(resultRoot.element)
      : undefined;
    const metadata = {
      problemId: reference?.slug,
      problemUrl: reference?.url,
      problemName,
      difficulty: difficultyFromDocument(document),
      topicTags: topicTagsFromDocument(document)
    };

    if (resultRoot?.element) {
      metadata.language = rowData?.language || labeledValue(resultRoot.element, "Language");
      metadata.runtime = rowData?.runtime || labeledValue(resultRoot.element, "Runtime");
      metadata.memory = rowData?.memory || labeledValue(resultRoot.element, "Memory");
      metadata.submittedAt = exactTimestamp(resultRoot.element, rowData);
      metadata.submittedAtRelative = relativeTimestamp(resultRoot.element, rowData);
    }

    return metadata;
  }

  function collectSnapshot(document, href) {
    if (!supportedPageUrl(href)) {
      return null;
    }

    const root = document.querySelector("main") || document.body || document.documentElement;
    const elements = Array.from(root.querySelectorAll(CAPTURE_CANDIDATE_SELECTOR)).slice(0, 120);
    const resultCandidates = elements
      .filter(isVisible)
      .map((element) => {
        const hrefs = Array.from(element.querySelectorAll("a[href]")).map((link) => link.href);
        if (element.matches?.("a[href]")) {
          hrefs.push(element.href);
        }
        const locator = element.getAttribute("data-e2e-locator") || "";
        let source = "green-status";
        if (element.matches?.("tr, [role='row']")) {
          source = "submission-row";
        } else if (locator.includes("submission-result")) {
          source = "result-panel";
        } else if (locator.includes("submission-status")) {
          source = "submission-status";
        } else if (element.getAttribute("role") === "status") {
          source = "status";
        } else if (element.getAttribute("aria-live")) {
          source = "aria-live";
        }
        return { element, text: readText(element), hrefs, source };
      })
      .filter((candidate) => candidate.text);

    const submissionId = acceptedSubmissionId(href, resultCandidates);
    if (!submissionId) {
      return { accepted: false };
    }

    return {
      accepted: true,
      platformSubmissionId: submissionId,
      ...metadataFromDocument(document, href, resultCandidates)
    };
  }

  function mapSubmission(snapshot) {
    if (
      !snapshot
      || snapshot.accepted !== true
      || typeof snapshot.platformSubmissionId !== "string"
      || !/^\d+$/.test(snapshot.platformSubmissionId)
      || typeof snapshot.problemId !== "string"
      || !/^[a-z0-9-]+$/.test(snapshot.problemId)
      || typeof snapshot.problemUrl !== "string"
      || !safeCanonicalUrl(snapshot.problemUrl, snapshot.problemId)
    ) {
      return null;
    }

    const submission = {
      platform: "leetcode",
      platformSubmissionId: snapshot.platformSubmissionId,
      problemId: snapshot.problemId,
      problemUrl: snapshot.problemUrl,
      status: "accepted"
    };
    for (const field of [
      "problemName",
      "submittedAt",
      "submittedAtRelative",
      "detectedAt",
      "language",
      "difficulty",
      "runtime",
      "memory"
    ]) {
      if (typeof snapshot[field] === "string" && snapshot[field].trim()) {
        submission[field] = snapshot[field].trim();
      }
    }
    if (Array.isArray(snapshot.topicTags)) {
      const tags = [...new Set(snapshot.topicTags.filter(
        (tag) => typeof tag === "string" && tag.trim()
      ).map((tag) => tag.trim()))];
      if (tags.length) {
        submission.topicTags = tags;
      }
    }
    return submission;
  }

  function createObservationDeduper() {
    const captured = new Set();
    const pending = new Set();
    return {
      begin(id) {
        if (typeof id !== "string" || captured.has(id) || pending.has(id)) {
          return false;
        }
        pending.add(id);
        return true;
      },
      finish(id, stored) {
        pending.delete(id);
        if (stored) {
          captured.add(id);
        }
      }
    };
  }

  function createNavigationTracker(initialUrl, onNavigation) {
    let currentUrl = initialUrl;
    return {
      check(nextUrl) {
        if (typeof nextUrl !== "string" || nextUrl === currentUrl) {
          return false;
        }
        currentUrl = nextUrl;
        onNavigation(nextUrl);
        return true;
      }
    };
  }

  function createMetadataSettler({
    waitMs = 3000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    now = () => new Date().toISOString(),
    onCapture
  }) {
    let active = null;

    function finish() {
      if (!active) return;
      const snapshot = active.snapshot;
      clearTimer(active.timer);
      active = null;
      onCapture(snapshot);
    }

    return {
      observe(snapshot) {
        if (!snapshot?.accepted || !snapshot.platformSubmissionId) {
          return;
        }
        if (active && active.snapshot.platformSubmissionId !== snapshot.platformSubmissionId) {
          finish();
        }
        if (!active) {
          active = {
            timer: setTimer(finish, waitMs),
            snapshot: { ...snapshot, detectedAt: now() }
          };
          return;
        }
        active.snapshot = { ...snapshot, detectedAt: active.snapshot.detectedAt };
      },
      flush: finish,
      cancel() {
        if (active) clearTimer(active.timer);
        active = null;
      }
    };
  }

  return {
    acceptedStatus,
    collectSnapshot,
    createMetadataSettler,
    createNavigationTracker,
    createObservationDeduper,
    mapSubmission,
    problemSlugFromPath,
    submissionIdFromUrl,
    supportedPageUrl
  };
});
