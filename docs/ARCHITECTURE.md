# SolveFuse Architecture

SolveFuse is a standalone Chrome Extension for tracking accepted DSA submissions from LeetCode, GeeksforGeeks, and Codeforces, synchronizing them with GitHub, and presenting progress analytics.

- **Tagline:** Solve anywhere. Sync everywhere.
- **Developer:** Nethra B
- **License:** MIT
- **Platform:** Chrome Extension, Manifest V3
- **Technology:** Vanilla JavaScript (ES6+), HTML, CSS, Chrome Storage API, and REST APIs

This document describes the planned architecture. It does not imply that extension functionality has been implemented. The project is intended to run without a backend, paid APIs, React, or unnecessary dependencies.

## Design principles

- Keep platform-specific detection and parsing isolated from shared application logic.
- Capture only accepted submissions and normalize them before storage or synchronization.
- Prefer supported page data and REST interfaces; do not make platform-specific assumptions part of the common model.
- Keep problem identity distinct from individual submission identity, and do not infer cross-platform problem equivalence.
- Preserve captured records locally and make GitHub synchronization resilient to temporary failures.
- Request only the Chrome extension permissions and host access needed for the planned features.
- Treat credentials and source code as sensitive data; restrict credential access to trusted extension contexts and never expose credentials in content scripts, records, exports, logs, or source control.

## Planned module layout

| Location | Responsibility |
| --- | --- |
| `src/background/` | Manifest V3 service worker. Coordinates lifecycle events, messages, scheduled or resumed work, and synchronization without owning platform parsing. |
| `src/content/` | Content scripts injected on supported coding-platform pages. Detect submission outcomes and collect the permitted submission details from the page. |
| `src/platforms/leetcode/` | LeetCode page matching, accepted-submission detection, and platform-to-common-model mapping. |
| `src/platforms/geeksforgeeks/` | GeeksforGeeks page matching, accepted-submission detection, and platform-to-common-model mapping. |
| `src/platforms/codeforces/` | Codeforces integration, prioritizing the official `user.status` API using a configured user handle and mapping its submission metadata to the common model. Browser-based source capture is optional and subject to platform restrictions. |
| `src/core/` | Platform-independent application rules, submission normalization, deduplication, and coordination between storage and synchronization. |
| `src/storage/` | Chrome Storage API access and persistence for submissions, user preferences, the synchronization queue, and (if needed) separate revision-scheduling data. |
| `src/github/` | GitHub REST API integration, deterministic repository destination paths, synchronization operations, and API error handling. |
| `src/utils/` | Small shared utilities, such as date formatting or validation, that do not belong to a platform or feature module. |
| `src/ui/popup/` | Compact extension popup for status, recent activity, and quick access to the dashboard. |
| `src/ui/dashboard/` | Extension dashboard for browsing submissions, filtering activity, reviewing analytics and sync status, and (optionally, after core functionality is stable) managing revision schedules. |
| `assets/icons/` | Extension icon assets for the toolbar and browser surfaces. |
| `tests/` | Automated tests for shared model, queue, platform mapping, and other isolated behavior as implementation is added. |

The Manifest V3 manifest and any build-free static entry files will be added when implementation begins; this initial structure intentionally does not create extension functionality.

## Submission lifecycle

1. A platform integration obtains a completed **accepted** submission from supported page data or a platform API; for Codeforces, prefer the official `user.status` API with a configured user handle.
2. The platform adapter extracts available details and maps them into the common submission model.
3. Core logic validates and deduplicates the record, then persists it locally before attempting any network synchronization.
4. The GitHub integration processes queued records and updates their sync state after a confirmed result.
5. The popup and dashboard read local records and sync status, so they remain useful when offline.

Rejected, pending, or otherwise unconfirmed submissions are not tracked as accepted submissions.

## Common submission model

The shared model is platform-neutral. A submission is one accepted attempt; a problem is a platform-specific problem entity. Adapters populate fields only when the source provides reliable values, and missing values remain absent rather than being inferred or fabricated.

| Field | Description |
| --- | --- |
| `submissionId` | Stable identity for this accepted submission, using the platform submission ID when available or a deterministic local identity otherwise. |
| `platform` | Source platform identifier: `leetcode`, `geeksforgeeks`, or `codeforces`. |
| `platformSubmissionId` | Platform's submission identifier, when available. |
| `problemKey` | Identity of the problem within its platform, based on `platform` and the platform's stable problem identifier when available. This is distinct from `submissionId`. |
| `problemId` | Platform's stable problem identifier, when available. |
| `problemName` | Display name of the problem. |
| `problemUrl` | Canonical problem URL. |
| `submittedAt` | Submission timestamp in a normalized ISO 8601 representation, when available. |
| `status` | Normalized outcome; records in this collection represent accepted submissions. |
| `language` | Submitted programming language, when available. |
| `runtime` | Reported runtime and, when available, its unit. |
| `memory` | Reported memory usage and, when available, its unit. |
| `difficulty` | Optional platform-provided difficulty; leave absent when unavailable. |
| `rating` | Optional platform-provided problem rating; leave absent when unavailable. |
| `topicTags` | Optional topic labels supplied by the platform; do not infer missing tags. |
| `primaryTopic` | Optional user-editable topic for the problem. It may be explicitly unclassified; classification is not required. |
| `sourceCode` | Optional source text, only when it can be obtained and the user-enabled behavior allows storing/synchronizing it. |
| `sourceCodeAvailable` | Indicates whether source text was captured; false when unavailable or intentionally omitted. |
| `capturedAt` | Local capture timestamp in ISO 8601 format. |
| `sync` | Local synchronization state and last-attempt metadata, maintained independently of platform details. |

The model should tolerate absent optional fields. A missing source-code value, difficulty, rating, topic tag, primary topic, or platform metric must not prevent an otherwise valid accepted submission from being stored. A user edit to `primaryTopic` must not alter platform-provided `topicTags`.

Unique solved-problem analytics count distinct platform-specific `problemKey` values with at least one accepted submission. Repeated accepted submissions for the same platform problem increase the accepted submission count, not the unique solved-problem count. Keep the accepted submission count as a separate metric. Do not attempt automatic equivalence detection across platforms; the same or similar problem on different platforms remains distinct.

## Metadata-only fallback

Some platforms, pages, or browser contexts may not expose submission source code. In that case, SolveFuse stores and synchronizes metadata only: problem identity and URL, platform, acceptance, and any available language, timestamp, difficulty, rating, topic tags, runtime, or memory values. Codeforces synchronization should initially be metadata-only from the official `user.status` API using a configured user handle. `sourceCode` remains absent and `sourceCodeAvailable` is false.

The extension must not fabricate source text, treat inaccessible code as an error that discards the submission, or make metadata capture dependent on source-code access. Browser-based source capture is optional, should be separately enabled if implemented, and must respect platform restrictions and user choice.

## Local persistence and synchronization queue

Chrome Storage API is the planned local persistence layer; no application backend is required. Storage is responsible for submission records, preferences, and pending synchronization state. Core logic should interact through storage helpers rather than accessing Chrome storage directly throughout the application.

Each submission is saved locally before being queued for GitHub synchronization. The queue is persistent so pending work can resume after the service worker stops, the browser restarts, or the network becomes available again. On startup or queue recovery, interrupted `in progress` items must be returned to a recoverable state and reconciled before processing. Queue processing should be idempotent and deduplicate by stable submission identity. Use deterministic GitHub destination paths so a retry targets the same resource. Before retrying a write after an ambiguous network failure, check the destination to determine whether the prior write succeeded.

Each queued item should track its submission identity, status (pending, in progress, synced, or failed/retryable), attempt metadata, and the last error needed to explain a failure without storing sensitive response data. Transient network or rate-limit failures should remain retryable with bounded backoff; use Chrome alarms where appropriate to schedule retry work that must outlast the service worker's current lifetime. Permanent authorization or configuration failures should be surfaced to the user and retained for correction rather than silently discarded. Mark an item synced only after confirming the destination contains the intended write, either from the write response or reconciliation.

## GitHub integration

The GitHub module owns REST API communication and maps normalized submissions to deterministic paths in the selected synchronization destination. Credentials must be narrowly scoped to the required repository operations and accessible only to trusted extension contexts, such as the service worker or extension UI. Never expose credentials to content scripts or include them in submission records, exports, logs, or Git commits. Use a user-authorized credential flow; Chrome Storage API persistence must not be described as encryption at rest. API failures must leave the local submission intact and the queue recoverable.

## Popup and dashboard

The popup is the quick status surface: it can summarize recent accepted submissions and indicate whether synchronization is current or needs attention. The dashboard is the detailed local view: it can list and filter submissions, show per-platform totals and progress analytics, and explain pending or failed synchronization. An optional revision-scheduling feature may let users plan problem reviews; keep its schedule and review state separate from the submission model, and defer its implementation until core capture, storage, and synchronization are stable.

Both surfaces should derive submission data from the same local model and storage layer. Analytics should remain available from locally captured records without requiring a network connection; GitHub synchronization status is displayed separately from submission history. Revision schedules, if introduced, are managed as a separate optional feature and do not change submission history or counts.
