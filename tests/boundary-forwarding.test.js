import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('boundary assessment forwards the chat token and scenario hints to the summarizer', async () => {
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const summarizerSource = await readFile(new URL('../src/summarizer.js', import.meta.url), 'utf8');

    assert.match(
        indexSource,
        /async function assessBoundary\(message, previousMessage, token, scenarioHints\)\s*\{[\s\S]*?runtime\.summarizer\.assessBoundary\(message, previousMessage, token, scenarioHints\)/,
        'the runtime wrapper must forward both arguments unchanged',
    );
    assert.match(
        summarizerSource,
        /async function assessBoundary\(message, previousMessage, chatToken = getChatToken\(\), scenarioHints = ''\)/,
        'the summarizer must accept the chat token and scenario hints',
    );
    assert.match(
        summarizerSource,
        /if \(!isCurrentChat\(chatToken\)\) throw new Error\('Chat changed before boundary assessment\.'\)/,
        'the summarizer must reject a stale chat token before generation',
    );
    assert.match(
        summarizerSource,
        /String\(scenarioHints \?\? ''\)\.slice\(0, 2400\)/,
        'the summarizer must include bounded scenario hints in its assessment prompt',
    );
});

test('boundary classifier distinguishes top-level scene changes from sub-scene presence changes', async () => {
    const summarizerSource = await readFile(new URL('../src/summarizer.js', import.meta.url), 'utf8');
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    assert.match(summarizerSource, /"subScene": boolean/);
    assert.ok(summarizerSource.includes('"presenceChanges": [{"character": string, "action": "enters"|"leaves"}]'));
    assert.match(summarizerSource, /A character merely mentioned, remembered, heard remotely, or described elsewhere is NOT entering or leaving/);
    assert.match(indexSource, /boundary\.subScene && activeScene/);
    assert.match(indexSource, /recordCharacterPresenceTransition\(state, activeScene\.id, nextSubScene\.id/);
});
