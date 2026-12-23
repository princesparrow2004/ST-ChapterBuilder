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
    assert.match(summarizerSource, /A character merely mentioned, remembered, discussed, named in a letter, heard remotely, described in backstory, or stated to be deceased is NOT physically present/);
    assert.match(indexSource, /boundary\.subScene && activeScene/);
    assert.match(indexSource, /recordCharacterPresenceTransition\(state, activeScene\.id, nextSubScene\.id/);
});

test('automatic boundary assessment defaults to every message with a substantial configurable budget', async () => {
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const settingsSource = await readFile(new URL('../settings.html', import.meta.url), 'utf8');
    assert.match(indexSource, /assessmentMode: 'every-message'/);
    assert.match(indexSource, /maxAssessmentsPerHour: 120/);
    assert.match(indexSource, /dailyRequestLimit: 1000/);
    assert.match(indexSource, /dailyTokenLimit: 1000000/);
    assert.match(indexSource, /settings\.maxAssessmentsPerHour > 0 && assessmentTimes\.length >= settings\.maxAssessmentsPerHour/);
    assert.match(indexSource, /context\.chat\.slice\(Math\.max\(0, context\.chat\.length - 9\), context\.chat\.length - 1\)/);
    assert.match(settingsSource, /Every message \(budget limited\)/);
    assert.match(settingsSource, /0 = unlimited; max 240/);
});

test('summary prompts explicitly exclude deceased and merely mentioned people from physical presence', async () => {
    const summarizerSource = await readFile(new URL('../src/summarizer.js', import.meta.url), 'utf8');
    assert.match(summarizerSource, /Never list someone who is deceased in the current timeline/);
    assert.match(summarizerSource, /A name appearing in dialogue, narration, memories, letters, reports, dreams, or backstory is not evidence of physical presence/);
    assert.match(summarizerSource, /Put absent, deceased, historical, or remotely communicating people in charactersMentioned/);
});

test('Scan now reclassifies existing active-chapter anchors in validated batches', async () => {
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const scan = indexSource.slice(indexSource.indexOf('async function scanCurrentChat'), indexSource.indexOf('async function regenerateArchivedChapter'));
    assert.match(scan, /chapter\.messageAnchors\.map/);
    assert.match(scan, /context\.chat\.filter/);
    assert.match(scan, /runtime\.summarizer\.assessBoundaries\(batch, prior, token/);
    assert.match(scan, /state\.scenes = state\.scenes\.filter\(scene => scene\.chapterId !== chapter\.id\)/);
    assert.match(scan, /Previous scene assignments were rebuilt from stable anchors/);
    assert.doesNotMatch(scan, /if \(id && !assigned\.has\(id\)\)/);
});

test('existing installs migrate the former adaptive defaults to per-message assessment', async () => {
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    assert.match(indexSource, /boundaryAssessmentVersion: 2/);
    assert.match(indexSource, /if \(assessmentVersion < 2\)/);
    assert.match(indexSource, /if \(settings\.assessmentMode === 'adaptive'\) settings\.assessmentMode = 'every-message'/);
    assert.match(indexSource, /if \(Number\(settings\.maxAssessmentsPerHour\) === 30\) settings\.maxAssessmentsPerHour = 120/);
    assert.match(indexSource, /if \(Number\(settings\.dailyRequestLimit\) === 80\) settings\.dailyRequestLimit = 1000/);
    assert.match(indexSource, /if \(Number\(settings\.dailyTokenLimit\) === 80000\) settings\.dailyTokenLimit = 1000000/);
});

test('full scan protects explicit markers and validates anchors before mutating stored scenes', async () => {
    const indexSource = await readFile(new URL('../index.js', import.meta.url), 'utf8');
    const scan = indexSource.slice(indexSource.indexOf('async function scanCurrentChat'), indexSource.indexOf('async function regenerateArchivedChapter'));
    assert.match(scan, /const protectedResults = batchResults\.map/);
    assert.match(scan, /return local\.confidence >= 0\.99 \? local : decision/);
    assert.ok(scan.indexOf('const messageRecords = messages.map') < scan.indexOf('state.scenes = state.scenes.filter'));
});
