# SolveFuse Architecture

SolveFuse is a standalone Chrome Extension for tracking accepted DSA submissions from LeetCode, GeeksforGeeks, and Codeforces, synchronizing them with GitHub, and presenting progress analytics.

- **Tagline:** Solve anywhere. Sync everywhere.
- **Developer:** Nethra B
- **License:** MIT
- **Platform:** Chrome Extension, Manifest V3
- **Technology:** Vanilla JavaScript (ES6+), HTML, CSS, Chrome Storage API, and REST APIs

This document describes the architecture and current implementation boundaries. The extension foundation, common submission engine, trusted local storage, and GitHub synchronization queue are implemented; platform detection and automatic submission capture are not. The project is intended to run without a backend, paid APIs, React, or unnecessary dependencies.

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
| `src/background/` | Manifest V3 service worker. Coordinates lifecycle events, trusted extension-page messages, serialized submission writes, and alarm-driven synchronization without owning platform parsing. |
| `src/content/` | Content scripts injected on supported coding-platform pages. Detect submission outcomes and collect the permitted submission details from the page. |
| `src/platforms/leetcode/` | LeetCode page matching, accepted-submission detection, and platform-to-common-model mapping. |
| `src/platforms/geeksforgeeks/` | GeeksforGeeks page matching, accepted-submission detection, and platform-to-common-model mapping. |
| `src/platforms/codeforces/` | Codeforces integration, prioritizing the official `user.status` API using a configured user handle and mapping its submission metadata to the common model. Browser-based source capture is optional and subject to platform restrictions. |
| `src/core/` | Platform-independent submission normalization, validation, stable identity generation, deduplication, and analytics. |
| `src/storage/` | Trusted-context Chrome Storage API access for submissions, GitHub configuration, and the persistent synchronization queue. Chrome local storage is not an encrypted credential vault. |
| `src/github/` | Configuration validation, GitHub REST Contents API client, deterministic Markdown paths, queue recovery, synchronization, and retry policy. |
| `src/utils/` | Small shared utilities, such as date formatting or validation, that do not belong to a platform or feature module. |
| `src/ui/popup/` | Compact extension popup for status, recent activity, and quick access to the dashboard. |
| `src/ui/dashboard/` | Extension dashboard for browsing submissions, filtering activity, reviewing analytics and sync status, and (optionally, after core functionality is stable) managing revision schedules. |
| `assets/icons/` | Extension icon assets for the toolbar and browser surfaces. |
| `tests/` | Automated tests for shared model, queue, platform mapping, and other isolated behavior as implementation is added. |

The Manifest V3 extension uses only the storage and alarms permissions plus the GitHub API host permission. Platform host permissions and content scripts remain deferred until platform integrations are implemented.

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

Each submission is saved locally before being queued for GitHub synchronization. If queue creation is interrupted after the submission is saved, recovery compares local submissions with queue identities and recreates missing entries. The persistent queue uses `pending`, `in_progress`, `synced`, `retryable_failure`, and `blocked` states. Each item retains the owner, repository, and branch it was originally assigned; changing configuration never silently redirects it. Items without a destination because no configuration existed are bound only after the user saves a configuration, which the dashboard explains.

Queue processing is serialized and idempotent. Interrupted `in_progress` items recover as retryable work; deterministic destinations are checked before each create, and ambiguous write outcomes are reconciled by reading the destination. Existing files are never overwritten: identical content counts as already synced, while different content is blocked for review. Network and rate-limit failures use bounded exponential backoff and honor GitHub retry headers; Chrome alarms persist retry and recovery work beyond a service-worker lifetime. Authorization, permission, repository configuration, and file conflict failures are surfaced as blocked states rather than silently discarded. Queue errors contain no credential values.

## GitHub integration

The GitHub module uses the Contents REST API to create deterministic Markdown files under platform/problem/submission-specific paths. It includes available metadata only. Source code is included only when present and the user explicitly enables it in dashboard configuration. The read-only Test Connection action validates repository access; it does not claim token write access based solely on a successful read. A confirmed successful write is required to establish that synchronization works.

The user supplies a fine-grained personal access token scoped to the selected repository and the required Contents read/write operations. The token is stored separately from submission and queue records, read only by trusted extension code, and never returned in status responses, written to logs, or included in synchronized Markdown. Chrome local storage is not encrypted at rest; users should treat this limitation as part of the credential decision. The extension does not perform live API requests during automated tests.

## Popup and dashboard

The popup is the quick status surface: it can summarize recent accepted submissions and indicate whether synchronization is current or needs attention. The dashboard is the detailed local view: it can list and filter submissions, show per-platform totals and progress analytics, configure and test a GitHub destination, disconnect, retry synchronization, and explain pending or failed queue items. Saving a configuration assigns previously unbound local submissions to that destination; already-bound queue items remain attached to their original destination. An optional revision-scheduling feature may let users plan problem reviews; keep its schedule and review state separate from the submission model, and defer its implementation until core capture, storage, and synchronization are stable.

Both surfaces should derive submission data from the same local model and storage layer. Analytics should remain available from locally captured records without requiring a network connection; GitHub synchronization status is displayed separately from submission history. Revision schedules, if introduced, are managed as a separate optional feature and do not change submission history or counts.
