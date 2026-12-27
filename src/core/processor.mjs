import { normalizeSubmission } from "./submissions.mjs";

export function createSubmissionProcessor(storage) {
  if (
    !storage
    || typeof storage.readSubmissions !== "function"
    || typeof storage.writeSubmissions !== "function"
  ) {
    throw new TypeError("Submission processor requires readSubmissions and writeSubmissions.");
  }

  let writeQueue = Promise.resolve();

  function capture(input) {
    const operation = writeQueue.then(async () => {
      const normalized = normalizeSubmission(input);
      if (!normalized.valid) {
        return normalized;
      }

      const current = await storage.readSubmissions();
      if (!Array.isArray(current)) {
        throw new TypeError("Stored submissions are not in the expected format.");
      }

      const { submission } = normalized;
      if (current.some((item) => item?.submissionId === submission.submissionId)) {
        return { valid: true, duplicate: true, submission };
      }

      await storage.writeSubmissions([...current, submission]);
      return { valid: true, duplicate: false, submission };
    });

    writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  return { capture, waitForIdle: () => writeQueue };
}
