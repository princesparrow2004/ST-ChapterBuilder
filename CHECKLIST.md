# ST-ChapterBuilder — Project Checklist

> **Project purpose:** An independent SillyTavern extension that automatically organizes conversations into scenes and chapters, keeps the complete transcript visible to the user, and excludes completed chapter messages from the context sent to the AI.
>
> **Architecture rule:** This is a new extension. Do not build it on top of Nexus Memory, reuse its memory pipeline, or carry over WKW, memory tiers, or unrelated features. Reuse only general SillyTavern integration knowledge and verified import-format specifications.

## Build Milestones / Implementation Order

- [ ] **Milestone 1 — Technical foundation:** Verify SillyTavern APIs/hooks; design immutable message anchors; implement manual scene/chapter creation; prove AI-context exclusion with a live SillyTavern check; implement safe, chat-scoped persistence.
- [ ] **Milestone 2 — Story organization:** Implement scene/chapter summary generation and validation; conservative automatic scene detection; chapter rollups; and reopen, split, merge, and reorganize flows.
- [ ] **Milestone 3 — Reliability and UX:** Polish UI; support mobile/narrow screens; harden concurrency, cancellation, and stale-result handling; cover branch/edit/swipe/delete edge cases; complete live desktop and Android testing.
- [ ] **Milestone 4 — Full compatibility:** Implement and verify full Scenario Importer / Exporter compatibility, including Master PNG/JSON v2, normalized JSON, characters, lorebooks, world information, assets, ICA/portrait ZIPs, round-trip preservation, and sanitized real-world fixtures.
- [ ] Do not skip, silently narrow, or mark a milestone complete without its listed tests and evidence.
- [ ] Keep the full project scope and all compatibility requirements; milestones define implementation order, not permission to drop later work.

## 1. Product requirements

- [ ] Define the extension's supported SillyTavern versions and installation layout.
- [ ] Keep the original conversation transcript intact and visible to the user.
- [ ] Exclude archived/completed chapter messages from every applicable AI context path.
- [ ] Preserve continuity by supplying scene/chapter summaries and the active chapter's messages.
- [ ] Keep scene/chapter organization separate from the underlying chat message data.
- [ ] Provide user controls to inspect, correct, reopen, and reorganize scenes and chapters.
- [ ] Keep the extension independent of Nexus Memory and other memory extensions.

## 2. Scene detection and lifecycle

- [ ] Identify scene-boundary signals: location changes, time jumps, participant changes, explicit scene breaks, and meaningful narrative transitions.
- [ ] Use recent conversational context to distinguish a genuine scene transition from an ordinary action or character movement.
- [ ] Detect a likely boundary automatically without requiring the user to close every scene manually.
- [ ] Use a conservative, cost-aware detection policy: lightweight local/pre-check signals first, configurable thresholds and cooldowns, and confirmation or user policy before any expensive model call.
- [ ] Do not issue an additional LLM request on every message by default; make detection cadence, trigger conditions, and automatic/manual policy configurable.
- [ ] Finalize the previous scene only when the boundary is sufficiently supported.
- [ ] Avoid repeatedly creating duplicate scenes for the same transition.
- [ ] Handle ambiguous boundaries conservatively; allow the user to confirm or correct them.
- [ ] Support manual scene creation, split, merge, rename, and reassignment.
- [ ] Treat SillyTavern's `mesid` as a mutable zero-based array index, not a permanent message ID.
- [ ] Use an immutable message-anchor strategy, such as a generated ID stored in `message.extra`, with fallback fingerprint validation when IDs are absent or cloned.
- [ ] Ensure cloned `message.extra` IDs cannot create cross-chat collisions; scope anchors to a chat identity and reconcile cloned IDs on branch creation/load.
- [ ] Handle SillyTavern chat branching, checkpoints, and “New chat from here”; clone or branch metadata safely and remove stale scene/chapter mappings for messages no longer present in the diverged branch.
- [ ] Handle Message 0, including the character greeting and greeting swipes, without assuming it is an ordinary user message or omitting it from anchoring.
- [ ] Handle swipes, regenerations, message edits/deletions, group chats, and chat reloads without corrupting scene boundaries.
- [ ] Reconcile anchors against the current chat after branch changes, imports, edits, deletions, and swipe changes; never rely on array position alone.

## 3. Scene summaries and metadata

- [ ] Generate a concise summary when a scene is finalized.
- [ ] Record present characters, distinguishing actual presence from characters merely mentioned.
- [ ] Record location and in-story time/date when supported by the conversation.
- [ ] Capture important events, decisions, revelations, and unresolved developments.
- [ ] Avoid inventing details; represent unknown or uncertain metadata as unknown/uncertain.
- [ ] Allow users to edit summaries, titles, character lists, and other metadata.
- [ ] Regenerate summaries when source messages materially change.
- [ ] Keep summaries linked to their source message anchors for traceability.
- [ ] Validate all model output against a defined schema; handle malformed JSON, missing fields, wrong types, extra fields, and empty responses without corrupting saved data.
- [ ] Support resilient extraction/repair of structured output where safe; if validation still fails, retain the previous valid summary and expose a retry/manual-edit path.
- [ ] Strip or safely remove model-internal `<think>` and `<reasoning>` blocks before parsing or displaying summary output.
- [ ] Make summary triggers configurable (manual, automatic on scene close, or other verified policy).
- [ ] Make summary model/connection selection configurable, including an optional SillyTavern Connection Profile or dedicated summary prompt/settings when supported by verified APIs.
- [ ] Run automatic summarization through a non-blocking background queue; do not stall the user's primary roleplay generation.
- [ ] Provide queue status, retry, cancellation, and safe fallback behavior when a summary request fails.

## 4. Chapter organization

- [ ] Group related scenes into chapters using narrative continuity and configurable/user-controlled boundaries.
- [ ] Support automatic chapter progression without assuming every scene change starts a new chapter.
- [ ] Generate a chapter summary from its constituent scene summaries.
- [ ] Track chapter title, order, status, constituent scenes, and summary.
- [ ] Support manual chapter close, reopen, split, merge, rename, and scene reassignment.
- [ ] Define what happens to the active scene when a chapter is closed.
- [ ] Prevent a chapter from being archived until its summary and message membership are safely saved.
- [ ] Rebuild or update chapter summaries when scenes are edited or reorganized.
- [ ] Validate chapter rollup output with the same malformed-output, missing-field, type, and reasoning-tag safeguards used for scene summaries.
- [ ] Make chapter-summary triggers and model/connection policy configurable; run rollups in the non-blocking background queue.
- [ ] Ensure failed or interrupted rollups do not mark a chapter complete or replace its last valid summary.

## 5. AI context management — critical

- [ ] Identify and document SillyTavern's actual prompt/context construction hooks before implementation.
- [ ] Exclude completed chapter messages from the AI context while keeping those messages visible in the normal user transcript.
- [ ] Supply relevant completed-scene/chapter summaries to preserve continuity.
- [ ] Include the active chapter's messages according to the configured context policy.
- [ ] Verify exclusion across normal generation, regeneration, swipe, continue, group chat, impersonation/other supported generation paths, and extensions that alter prompts.
- [ ] Ensure archived messages cannot leak back into context through alternate message arrays, prompt caches, summaries, or fallback paths.
- [ ] Avoid deleting, rewriting, or visually hiding original transcript messages as a method of context exclusion.
- [ ] Make context changes reversible when a chapter is reopened.
- [ ] Handle edits to archived messages by updating their summaries and context representation safely.
- [ ] Fail safely: if context filtering cannot be applied or verified, do not silently claim archived messages are excluded.
- [ ] Prevent self-interception and recursion: internal scene-detection or summarization requests must be explicitly identified and must not have their target messages stripped by ChapterBuilder's own `generate_interceptor` or context filter.
- [ ] Ensure internal analysis/summarization calls do not trigger another scene-detection or summarization cycle; use a scoped, reliably cleared internal-call guard rather than a broad persistent bypass.
- [ ] Verify hook ordering with World Info / Lorebook scanning: determine and document whether archived messages are scanned before context exclusion and whether that behavior can be controlled safely.
- [ ] Define summary message metadata intentionally, including whether injected summaries should have World Info/Lorebook `scan` disabled or explicitly configured; test the chosen behavior.
- [ ] Inspect and document `dryRun` behavior, including token counter and prompt-preview paths that may bypass `generate_interceptor`; disclose and test any preview-versus-real-generation discrepancy.
- [ ] Verify that prompt previews, token counts, and actual generation do not give contradictory claims about which archived messages are included.
- [ ] Confirm context exclusion against the actual payload delivered to the backend, not only the visible prompt UI or an intermediate message array.

## 6. Persistence and data integrity

- [ ] Store extension data in a dedicated, chat-scoped namespace using supported SillyTavern persistence mechanisms.
- [ ] Keep source messages separate from generated summaries and metadata.
- [ ] Treat `mesid` as a mutable zero-based array index only; never persist it as the sole or permanent identity of a message.
- [ ] Persist immutable per-message anchors (for example, generated IDs in `message.extra`) and validate fallback fingerprints before associating an anchor with a message.
- [ ] Scope message anchors and scene/chapter mappings to a chat identity; handle cloned `chatMetadata` and `message.extra` during branching so IDs cannot collide across chats.
- [ ] On checkpoints and “New chat from here”, reconcile the new branch against its actual message sequence and discard or detach mappings for diverged/removed messages; do not inherit stale future scene/chapter membership.
- [ ] Handle Message 0 and greeting swipes in persistence, anchoring, migration, and branch reconciliation.
- [ ] Use stable message anchors and validate them after reload, edit, deletion, swipe, branch, checkpoint, and import.
- [ ] Save scene/chapter changes atomically where the available storage mechanism permits.
- [ ] Handle interrupted writes, malformed data, missing messages, duplicate records, and schema upgrades.
- [ ] Never overwrite or discard unrelated chat metadata.
- [ ] Provide a recoverable backup/export of the extension's scene/chapter data.
- [ ] Ensure disabling or uninstalling the extension does not delete original chat messages.
- [ ] Prevent stale asynchronous jobs from writing to a different chat or overwriting newer state after chat switches, branch changes, edits, or deletions.
- [ ] Version the extension's persisted schema and test forward migration, recovery, and invalid-record handling.

## 7. Scenario Importer / Exporter compatibility

- [ ] Inspect the current Scenario Importer and Scenario Exporter source and document the exact supported formats before implementing adapters.
- [ ] Build import adapters for verified Scenario Importer output formats rather than guessing from filenames.
- [ ] Verify compatibility with normalized JSON and the supported PNG/JSON package variants.
- [ ] Verify Master package/version handling, including the current Master PNG/JSON v2 format if confirmed by source.
- [ ] Preserve imported characters, lorebooks, world information, assets, and other supported scenario data.
- [ ] Preserve unknown/unconsumed fields where practical; do not silently strip data during round trips.
- [ ] Handle ICA/portrait ZIP assets only where the source format actually contains them and the package is valid.
- [ ] Preserve and process all supported scenario assets and ICA/portrait ZIP contents according to the verified Scenario Importer/Exporter specification, including safe archive/path validation and asset references.
- [ ] Treat imported lorebook content—including characters, rules, events, and world data—as input to ChapterBuilder's narrative/entity awareness; do not reinterpret it as conversation messages or automatically fabricate scenes or chapters from it.
- [ ] Handle scenario assets, portraits, ICA packages, ZIP contents, and other package data as scenario resources to be imported and preserved according to the verified format specification, independently of scene/chapter creation.
- [ ] Keep scenario import separate from scene/chapter extraction: importing a scenario must not fabricate conversation history.
- [ ] Test import into a fresh chat and into an existing chat without overwriting unrelated data.
- [ ] Test export/import round trips and report any intentionally unsupported fields.
- [ ] Add fixtures derived from real, sanitized Scenario Importer/Exporter outputs.
- [ ] Verify Master PNG/JSON v2, normalized JSON, lorebooks, characters, World Info, assets, and ICA/portrait ZIP compatibility end to end.
- [ ] Preserve asset bytes, names/paths, references, and package relationships where the source format requires them; do not silently omit unsupported assets.
- [ ] Validate archive entry count, compressed/uncompressed size, path traversal, file types, image dimensions, and decompression/resource limits before processing ZIP or image assets.
- [ ] Document any format limitation as an explicit tested compatibility exception rather than silently dropping data.

## 8. User interface and controls

- [ ] Provide a scene/chapter browser with clear active, completed, and reopened states.
- [ ] Let users view original messages from a scene or chapter without changing the transcript.
- [ ] Show scene summaries, chapter summaries, present characters, and locations.
- [ ] Provide clear controls for closing/reopening chapters and correcting scene boundaries.
- [ ] Show whether a chapter is actually excluded from AI context; do not rely on an unverified visual status.
- [ ] Support mobile layouts and narrow screens.
- [ ] Avoid duplicate event listeners, stale UI, and repeated rendering work.
- [ ] Expose summary queue state and errors without blocking normal chat use.
- [ ] Make automatic detection, confirmation, summary trigger, and summary connection settings understandable and reversible.

## 9. Privacy, security, and performance

- [ ] Keep story data local to the supported SillyTavern storage scope unless the user explicitly configures an external service.
- [ ] Do not transmit chat content to an AI provider except through the user's configured generation flow.
- [ ] Escape user/import-derived text before rendering HTML.
- [ ] Validate imported structures, URLs, asset paths, and archive contents.
- [ ] Set defensible archive size, entry-count, image-dimension, and processing limits.
- [ ] Avoid rescanning or resummarizing unchanged message ranges.
- [ ] Prevent concurrent summary jobs from committing stale results after chat switches or message edits.
- [ ] Provide cancellation and cleanup for pending work when changing chats or disabling the extension.
- [ ] Ensure internal-call guards, abort controllers, timers, and event listeners are released on success, error, cancellation, chat switch, and extension teardown.
- [ ] Keep scene detection cost bounded through configurable pre-checks, cooldowns, batching, and explicit automatic/manual policies.

## 10. Testing and release gates

- [ ] Unit-test scene boundary detection and false-positive cases.
- [ ] Unit-test summary metadata validation and chapter grouping.
- [ ] Test message-to-scene mapping after edits, swipes, regenerations, deletions, and reloads.
- [ ] Test immutable anchor validation when `mesid` indexes shift.
- [ ] Test Message 0 greeting and greeting-swipes anchoring and mapping.
- [ ] Test branch/checkpoint/“New chat from here” behavior, including cloned metadata and prevention of cross-chat anchor collisions or stale mappings.
- [ ] Test that archived messages remain visible to the user.
- [ ] Test that archived messages are absent from the actual payload sent to the AI.
- [ ] Test internal summary/detection calls for self-interception, message stripping, and recursive-trigger prevention.
- [ ] Test World Info/Lorebook scan ordering and the configured scan behavior of injected summaries.
- [ ] Test and document `dryRun`, token counter, and prompt-preview behavior against actual generation.
- [ ] Test every supported SillyTavern generation path and document any unsupported path.
- [ ] Test chapter reopen and restoration of its messages to AI context.
- [ ] Test malformed LLM output, missing fields, reasoning-tag removal, retries, cancellation, and preservation of the last valid summary.
- [ ] Test background queue non-blocking behavior and stale-result rejection after chat switches or source edits.
- [ ] Test Scenario Importer compatibility against real sanitized fixtures.
- [ ] Test Master PNG/JSON v2, normalized JSON, lorebooks, characters, World Info, assets, and ICA/portrait ZIPs.
- [ ] Test malformed imports, duplicate imports, partial failures, archive limits, asset preservation, and round trips.
- [ ] Run JavaScript syntax checks and automated tests in CI.
- [ ] Perform live SillyTavern browser testing on desktop and Android before declaring runtime compatibility.
- [ ] Do not mark a feature complete based only on static inspection or mocked tests.

## 11. Explicit non-goals

- [ ] No Nexus Memory dependency or reuse of its internal architecture.
- [ ] No WKW or separate character-knowledge ledger.
- [ ] No memory-tier system or general-purpose memory extraction pipeline.
- [ ] No deletion or visual hiding of archived transcript messages.
- [ ] No automatic rewriting of original chat messages.
- [ ] No assumption that a scene boundary is also a chapter boundary.

## 12. Audit log and decisions

- [ ] Record the repository baseline, branch, and commit before implementation.
- [ ] Record verified SillyTavern APIs/hooks and their compatibility constraints.
- [ ] Record the exact Scenario Importer/Exporter formats and source revisions used for compatibility.
- [ ] Track each finding as confirmed, suspected, or not yet tested.
- [ ] Keep this checklist updated as implementation and runtime tests progress.
