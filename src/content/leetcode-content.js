(function startLeetCodeContentScript() {
  const detector = globalThis.SolveFuseLeetCode;
  if (!detector || !detector.supportedPageUrl(location.href)) {
    return;
  }

  const deduper = detector.createObservationDeduper();
  const navigation = detector.createNavigationTracker(location.href, () => scheduleScan());
  const metadataSettler = detector.createMetadataSettler({
    waitMs: 5000,
    onCapture(snapshot) {
      const submission = detector.mapSubmission(snapshot);
      if (submission) {
        sendCandidate(submission);
      }
    }
  });
  const observer = new MutationObserver(() => {
    navigation.check(location.href);
    scheduleScan();
  });
  let observedRoot = null;
  let debounceTimer = null;

  function updateObservedRoot() {
    const root = document.querySelector("#root") || document.querySelector("main") || document.body;
    if (root === observedRoot) {
      return;
    }
    observer.disconnect();
    observedRoot = root;
    if (detector.supportedPageUrl(location.href) && observedRoot) {
      observer.observe(observedRoot, {
        childList: true,
        characterData: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-label", "aria-live", "class", "data-e2e-locator", "href"]
      });
    }
  }

  function sendCandidate(submission) {
    const id = submission.platformSubmissionId;
    if (!deduper.begin(id)) {
      return;
    }

    chrome.runtime.sendMessage({
      type: "CAPTURE_LEETCODE_ACCEPTED",
      submission
    }).then((response) => {
      deduper.finish(id, response?.ok === true && response.stored === true);
    }).catch(() => {
      deduper.finish(id, false);
    });
  }

  function scanPage() {
    navigation.check(location.href);
    updateObservedRoot();
    if (!detector.supportedPageUrl(location.href)) {
      return;
    }
    metadataSettler.observe(detector.collectSnapshot(document, location.href));
  }

  function scheduleScan() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      scanPage();
    }, 250);
  }

  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("hashchange", scheduleScan);
  window.addEventListener("pageshow", scheduleScan);
  updateObservedRoot();
  scanPage();
})();
