# ST-ChapterBuilder — Project Checklist

> **Project purpose:** An independent SillyTavern extension that automatically organizes conversations into scenes and chapters, keeps the complete transcript visible to the user, and excludes completed chapter messages from the context sent to the AI.
>
> **Architecture rule:** This is a new extension. Do not build it on top of Nexus Memory, reuse its memory pipeline, or carry over WKW, memory tiers, or unrelated features. Reuse only general SillyTavern integration knowledge and verified import-format specifications.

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
- [ ] Finalize the previous scene only when the boundary is sufficiently supported.
- [ ] Avoid repeatedly creating duplicate scenes for the same transition.
- [ ] Handle ambiguous boundaries conservatively; allow the user to confirm or correct them.
- [ ] Support manual scene creation, split, merge, rename, and reassignment.
- [ ] Track stable message identifiers or another verified anchor so scene membership survives edits and chat mutations.
- [ ] Handle swipes, regenerations, message edits/deletions, group chats, and chat reloads without corrupting scene boundaries.

## 3. Scene summaries and metadata

- [ ] Generate a concise summary when a scene is finalized.
- [ ] Record present characters, distinguishing actual presence from characters merely mentioned.
- [ ] Record location and in-story time/date when supported by the conversation.
- [ ] Capture important events, decisions, revelations, and unresolved developments.
- [ ] Avoid inventing details; represent unknown or uncertain metadata as unknown/uncertain.
- [ ] Allow users to edit summaries, titles, character lists, and other metadata.
- [ ] Regenerate summaries when source messages materially change.
- [ ] Keep summaries linked to their source message range for traceability.

## 4. Chapter organization

- [ ] Group related scenes into chapters using narrative continuity and configurable/user-controlled boundaries.
- [ ] Support automatic chapter progression without assuming every scene change starts a new chapter.
- [ ] Generate a chapter summary from its constituent scene summaries.
- [ ] Track chapter title, order, status, constituent scenes, and summary.
- [ ] Support manual chapter close, reopen, split, merge, rename, and scene reassignment.
- [ ] Define what happens to the active scene when a chapter is closed.
- [ ] Prevent a chapter from being archived until its summary and message membership are safely saved.
- [ ] Rebuild or update chapter summaries when scenes are edited or reorganized.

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

## 6. Persistence and data integrity

- [ ] Store extension data in a dedicated, chat-scoped namespace using supported SillyTavern persistence mechanisms.
- [ ] Keep source messages separate from generated summaries and metadata.
- [ ] Use stable message anchors and validate them after reload, edit, deletion, swipe, and import.
- [ ] Save scene/chapter changes atomically where the available storage mechanism permits.
- [ ] Handle interrupted writes, malformed data, missing messages, duplicate records, and schema upgrades.
- [ ] Never overwrite or discard unrelated chat metadata.
- [ ] Provide a recoverable backup/export of the extension's scene/chapter data.
- [ ] Ensure disabling or uninstalling the extension does not delete original chat messages.

## 7. Scenario Importer / Exporter compatibility

- [ ] Inspect the current Scenario Importer and Scenario Exporter source and document the exact supported formats before implementing adapters.
- [ ] Build import adapters for verified Scenario Importer output formats rather than guessing from filenames.
- [ ] Verify compatibility with normalized JSON and the supported PNG/JSON package variants.
- [ ] Verify Master package/version handling, including the current Master PNG/JSON v2 format if confirmed by source.
- [ ] Preserve imported characters, lorebooks, world information, assets, and other supported scenario data.
- [ ] Preserve unknown/unconsumed fields where practical; do not silently strip data during round trips.
- [ ] Handle ICA/portrait ZIP assets only where the source format actually contains them and the package is valid.
- [ ] Keep scenario import separate from scene/chapter extraction: importing a scenario must not fabricate conversation history.
- [ ] Test import into a fresh chat and into an existing chat without overwriting unrelated data.
- [ ] Test export/import round trips and report any intentionally unsupported fields.
- [ ] Add fixtures derived from real, sanitized Scenario Importer/Exporter outputs.

## 8. User interface and controls

- [ ] Provide a scene/chapter browser with clear active, completed, and reopened states.
- [ ] Let users view original messages from a scene or chapter without changing the transcript.
- [ ] Show scene summaries, chapter summaries, present characters, and locations.
- [ ] Provide clear controls for closing/reopening chapters and correcting scene boundaries.
- [ ] Show whether a chapter is actually excluded from AI context; do not rely on an unverified visual status.
- [ ] Support mobile layouts and narrow screens.
- [ ] Avoid duplicate event listeners, stale UI, and repeated rendering work.

## 9. Privacy, security, and performance

- [ ] Keep story data local to the supported SillyTavern storage scope unless the user explicitly configures an external service.
- [ ] Do not transmit chat content to an AI provider except through the user's configured generation flow.
- [ ] Escape user/import-derived text before rendering HTML.
- [ ] Validate imported structures, URLs, asset paths, and archive contents.
- [ ] Set defensible archive size, entry-count, image-dimension, and processing limits.
- [ ] Avoid rescanning or resummarizing unchanged message ranges.
- [ ] Prevent concurrent summary jobs from committing stale results after chat switches or message edits.
- [ ] Provide cancellation and cleanup for pending work when changing chats or disabling the extension.

## 10. Testing and release gates

- [ ] Unit-test scene boundary detection and false-positive cases.
- [ ] Unit-test summary metadata validation and chapter grouping.
- [ ] Test message-to-scene mapping after edits, swipes, regenerations, deletions, and reloads.
- [ ] Test that archived messages remain visible to the user.
- [ ] Test that archived messages are absent from the actual payload sent to the AI.
- [ ] Test every supported SillyTavern generation path and document any unsupported path.
- [ ] Test chapter reopen and restoration of its messages to AI context.
- [ ] Test Scenario Importer compatibility against real sanitized fixtures.
- [ ] Test malformed imports, duplicate imports, partial failures, and round trips.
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
