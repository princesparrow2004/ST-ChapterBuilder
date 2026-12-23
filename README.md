# ST-ChapterBuilder

An independent SillyTavern extension that organizes a chat transcript into scenes and chapters. The transcript remains visible to the user. Once a chapter is archived, its original messages are excluded from AI-bound context and replaced by one compact chapter summary.

## Current implementation

- Chat-scoped scene/chapter state stored in SillyTavern chat metadata.
- Stable per-message anchors stored in each message's `extra` object; metadata stores anchor references and fingerprints, never duplicated raw transcript text.
- Message 0 is anchored like every other message.
- Explicit chapter → scene → sub-scene → anchored-message hierarchy, with legacy-scene migration and stable-anchor reconciliation.
- Per-message LLM boundary assessment by default, using recent multi-message context and configurable hourly/daily request and token budgets; local-only and adaptive modes remain available.
- Batched full-history reassessment for the active chapter. **Scan now rebuilds existing scene/sub-scene assignments from stable anchors** instead of skipping already-assigned messages; every batch must return a complete validated decision set before stored structure changes.
- Summary prompts distinguish physical presence from mentions, memories, remote communication, backstory, and deceased characters; real-chat accuracy still requires the acceptance test below.
- Anchored character-presence transitions retained per sub-scene, including across manual splits/merges.
- Ordered sub-scene summaries generated first and rolled up into parent scene summaries, which then feed chapter summaries.
- Background scene/chapter summary queue using a selected SillyTavern Connection Manager profile through `ConnectionManagerRequestService`, with the active SillyTavern connection as an explicit fallback.
- Separate selectable connection profiles and connection-test actions for summaries and boundary assessment; API credentials remain managed by SillyTavern.
- Manual **Scan now** action to reassess every message in the active chapter, rebuild scene/sub-scene assignments from stable anchors, preserve explicit scene markers, and regenerate the resulting scene summaries. Archived chapters are left untouched.
- Manual scene-summary and active chapter-summary generation, summary editing, regeneration, and deletion. The only valid archived chapter context replacement cannot be deleted.
- Editable summary and boundary system prompts.
- Three chapter states only: `active`, `closing`, and `archived`.
- Archived-summary regeneration reads transcript messages by stable anchors and keeps the chapter archived.
- The prior valid summary remains in context until a regenerated summary validates and commits.
- Prompt interceptor replaces archived originals in the ephemeral prompt chat array; original transcript messages are not deleted or hidden.
- A scoped internal-call guard prevents ChapterBuilder's own analysis requests from being intercepted recursively.
- Manual controls for starting scenes/chapters, archiving, regenerating/editing summaries, renaming, splitting, merging, and reassigning scenes/chapters.
- Nested sub-scene display in the extension panel, including per-sub-scene summaries, anchored message counts, present/mentioned characters, and recorded entrances/exits.
- Daily request and estimated-token hard limits, optional INR cost caps, configurable per-million input/output pricing, and usage/latency estimates. Monetary estimates are only as accurate as the pricing values entered by the user.
- Chapter-summary World Info / Lorebook scanning has a dedicated on/off setting; SillyTavern's trigger-keyword matching remains native and unrestricted.
- ICA execution is deliberately disabled: ChapterBuilder does not render avatars, process portraits, inject avatar markup, or register ICA listeners. ICA/package metadata and assets are preserved/validated only; standalone NexusMemory ICA remains responsible for avatar processing.

## Install

Use SillyTavern's **Download Extensions & Assets** menu and install:

`https://github.com/princesparrow2004/ST-ChapterBuilder`

Then reload SillyTavern and enable ST-ChapterBuilder in Extensions.

## Development

Requires Node.js 20+ for the automated test suite.

```sh
npm test
npm run check
```

## Verification status

Automated tests cover state transitions, anchor stability and fingerprint recovery, scene/sub-scene migration and reconciliation, anchored character-presence transitions, scene/sub-scene split and merge behavior, ordered sub-scene summary rollups, boundary classification, summary validation, queue behavior, Scenario Importer/Exporter data-shape adapters, and the prompt-interceptor contract. The current fix-branch suite passes 59/59 tests, and the SillyTavern browser E2E workflow passes, including a full-rescan explicit-scene-boundary check. Large-chat narrative quality and Android/Termux testing remain explicit acceptance requirements, not inferred from unit-test success. The ICA adapter validates manifest metadata and safe package-relative paths; it does not unpack or rewrite ZIP assets. SillyTavern's native card/package import remains responsible for preserving binary assets. A browser E2E workflow checks the extension in a real SillyTavern release server and exercises the actual interceptor with synthetic chat data, the native Connection Manager service contract (mocked provider response), profile selection, manual scanning, summary deletion, budget metering, and responsive styling. It does not validate credentials or make a paid live provider request. SillyTavern's current generation path skips `generate_interceptor` for dry runs, so prompt-preview/token-counter paths remain unfiltered and are explicitly not claimed as verified.

## Design guarantees

- Original transcript text remains in SillyTavern's chat file and visible UI.
- Extension metadata stores IDs, fingerprints, summaries, and organization data—not copies of full raw messages.
- Archived chapter summaries stay in AI context continuously.
- Regenerating an archived summary resolves its source anchors against the current SillyTavern transcript and does not reopen the chapter.
- If context replacement cannot be safely applied, generation is aborted rather than silently leaking archived originals.
