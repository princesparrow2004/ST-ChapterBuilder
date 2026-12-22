# ST-ChapterBuilder

An independent SillyTavern extension that organizes a chat transcript into scenes and chapters. The transcript remains visible to the user. Once a chapter is archived, its original messages are excluded from AI-bound context and replaced by one compact chapter summary.

## Current implementation

- Chat-scoped scene/chapter state stored in SillyTavern chat metadata.
- Stable per-message anchors stored in each message's `extra` object; metadata stores anchor references and fingerprints, never duplicated raw transcript text.
- Message 0 is anchored like every other message.
- Local scene/chapter boundary signals with optional budget-limited LLM assessment.
- Background scene/chapter summary queue using SillyTavern's configured connection through `generateRaw()`.
- Three chapter states only: `active`, `closing`, and `archived`.
- Archived-summary regeneration reads transcript messages by stable anchors and keeps the chapter archived.
- The prior valid summary remains in context until a regenerated summary validates and commits.
- Prompt interceptor replaces archived originals in the ephemeral prompt chat array; original transcript messages are not deleted or hidden.
- A scoped internal-call guard prevents ChapterBuilder's own analysis requests from being intercepted recursively.
- Manual controls for starting scenes/chapters, archiving, and regenerating archived summaries.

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

Automated tests cover state transitions, anchor stability, branch/deletion reconciliation, boundary detection, summary validation, queue behavior, and archived-context replacement. A real SillyTavern browser/runtime E2E pass is still required before declaring runtime compatibility; it cannot be substituted by unit tests.

## Design guarantees

- Original transcript text remains in SillyTavern's chat file and visible UI.
- Extension metadata stores IDs, fingerprints, summaries, and organization data—not copies of full raw messages.
- Archived chapter summaries stay in AI context continuously.
- Regenerating an archived summary resolves its source anchors against the current SillyTavern transcript and does not reopen the chapter.
- If context replacement cannot be safely applied, generation is aborted rather than silently leaking archived originals.
