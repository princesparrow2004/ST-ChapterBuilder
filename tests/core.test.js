import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ARCHIVED, ACTIVE, CLOSING, addMessageToActiveScene, archiveChapter,
    beginChapterClosing, buildContextChat, createChapter, createEmptyState,
    createScene, detectBoundary, ensureActiveStructure, ensureMessageAnchors,
    failChapterClosing, fingerprintMessage, normalizeState, parseSummaryOutput,
    reconcileState, replaceArchivedSummary, createSubScene, splitSubSceneAtAnchor, recordCharacterPresenceTransition, splitSceneAtAnchor, mergeScenes,
} from '../src/core.js';

function fixtureChat(texts = ['hello', 'world']) {
    return texts.map((mes, i) => ({ name: i % 2 ? 'Character' : 'User', is_user: i % 2 === 0, mes, send_date: String(i), extra: {} }));
}

test('anchors include Message 0 and remain stable across index shifts', () => {
    const chat = fixtureChat();
    const first = ensureMessageAnchors(chat, (() => { let i = 0; return () => `id-${++i}`; })());
    assert.equal(first.records.size, 2);
    const id = chat[1].extra.chapterBuilderAnchor;
    chat.splice(0, 1);
    const second = ensureMessageAnchors(chat, () => 'unused');
    assert.equal(chat[0].extra.chapterBuilderAnchor, id);
    assert.equal(second.changed, false);
});

test('duplicate cloned anchors are repaired rather than colliding', () => {
    const chat = fixtureChat();
    chat[0].extra.chapterBuilderAnchor = 'duplicate';
    chat[1].extra.chapterBuilderAnchor = 'duplicate';
    let next = 0;
    ensureMessageAnchors(chat, () => `new-${++next}`);
    assert.notEqual(chat[0].extra.chapterBuilderAnchor, chat[1].extra.chapterBuilderAnchor);
});

test('initial structure and message assignment keep only anchor metadata', () => {
    const state = createEmptyState();
    const { chapter, scene } = ensureActiveStructure(state);
    addMessageToActiveScene(state, { id: 'm1', fingerprint: 'abc' });
    assert.equal(chapter.messageAnchors[0].id, 'm1');
    assert.equal(scene.messageAnchors[0].fingerprint, 'abc');
    assert.equal(JSON.stringify(state).includes('raw transcript text'), false);
});

test('chapter lifecycle archives only after a valid summary', () => {
    const state = createEmptyState();
    const chapter = createChapter(state);
    createScene(state, chapter);
    assert.equal(beginChapterClosing(state).status, CLOSING);
    assert.throws(() => archiveChapter(state, chapter.id, ''), /non-empty/);
    archiveChapter(state, chapter.id, 'A valid summary.');
    assert.equal(chapter.status, ARCHIVED);
    assert.throws(() => replaceArchivedSummary(state, chapter.id, ''), /non-empty/);
    replaceArchivedSummary(state, chapter.id, 'Improved summary.');
    assert.equal(chapter.status, ARCHIVED);
    assert.equal(chapter.summary, 'Improved summary.');
});

test('failed chapter close returns to active and keeps originals available', () => {
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    assert.equal(beginChapterClosing(state).status, CLOSING);
    assert.equal(failChapterClosing(state, chapter.id), true);
    assert.equal(chapter.status, ACTIVE);
    assert.equal(scene.status, ACTIVE);
});

test('archived context replacement excludes originals and injects each summary once', () => {
    const chat = fixtureChat(['one', 'two', 'three']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `m-${++i}`; })());
    const state = createEmptyState();
    const chapter = createChapter(state, 'Old chapter');
    const scene = createScene(state, chapter);
    for (const message of chat.slice(0, 2)) addMessageToActiveScene(state, { id: message.extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(message) });
    scene.status = 'closed';
    chapter.status = CLOSING;
    archiveChapter(state, chapter.id, 'The first two messages happened.');
    const output = buildContextChat(chat, state);
    assert.equal(output.length, 2);
    assert.match(output[0].mes, /The first two messages happened/);
    assert.equal(output[0].extra.chapterBuilderInjectedSummary, chapter.id);
    assert.equal(output[1].mes, 'three');
});

test('all archived chapter summaries remain in context while active messages stay live', () => {
    const chat = fixtureChat(['chapter one', 'chapter two', 'active chapter']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `multi-${++i}`; })());
    const state = createEmptyState();
    const first = createChapter(state, 'One');
    const firstScene = createScene(state, first);
    addMessageToActiveScene(state, { id: chat[0].extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(chat[0]) });
    firstScene.status = 'closed';
    first.status = CLOSING;
    archiveChapter(state, first.id, 'First chapter summary.');

    const second = createChapter(state, 'Two');
    const secondScene = createScene(state, second);
    addMessageToActiveScene(state, { id: chat[1].extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(chat[1]) });
    secondScene.status = 'closed';
    second.status = CLOSING;
    archiveChapter(state, second.id, 'Second chapter summary.');

    const active = createChapter(state, 'Three');
    createScene(state, active);
    addMessageToActiveScene(state, { id: chat[2].extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(chat[2]) });

    const output = buildContextChat(chat, state);
    assert.equal(output.length, 3);
    assert.match(output[0].mes, /First chapter summary/);
    assert.match(output[1].mes, /Second chapter summary/);
    assert.equal(output[2].mes, 'active chapter');
});

test('archived summary is still injected when a prompt omits its source message', () => {
    const transcript = fixtureChat(['archived only message', 'active message']);
    ensureMessageAnchors(transcript, (() => { let i = 0; return () => `omitted-${++i}`; })());
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    addMessageToActiveScene(state, { id: transcript[0].extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(transcript[0]) });
    scene.status = 'closed';
    chapter.status = CLOSING;
    archiveChapter(state, chapter.id, 'Archived recap.');
    const output = buildContextChat([transcript[1]], state);
    assert.equal(output.length, 2);
    assert.match(output[0].mes, /Archived recap/);
    assert.equal(output[1].mes, 'active message');
});

test('archived chapter with no valid replacement summary fails closed', () => {
    const chat = fixtureChat(['archived']);
    ensureMessageAnchors(chat);
    const state = createEmptyState();
    const chapter = createChapter(state);
    createScene(state, chapter);
    chapter.status = ARCHIVED;
    chapter.summary = '';
    assert.throws(() => buildContextChat(chat, state), /no valid replacement summary/);
});

test('unarchived active messages remain unchanged', () => {
    const chat = fixtureChat();
    ensureMessageAnchors(chat);
    const state = createEmptyState();
    const output = buildContextChat(chat, state);
    assert.deepEqual(output, chat);
});

test('fingerprint recovery restores a missing extra anchor only on a unique transcript match', () => {
    const chat = fixtureChat(['unique recovery candidate']);
    chat[0].extra.chapterBuilderAnchor = 'newly-generated-id';
    const fingerprint = fingerprintMessage(chat[0]);
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    scene.messageAnchors.push({ id: 'previous-anchor-id', fingerprint });
    chapter.messageAnchors.push({ id: 'previous-anchor-id', fingerprint });
    const result = reconcileState(state, chat);
    assert.equal(chat[0].extra.chapterBuilderAnchor, 'previous-anchor-id');
    assert.equal(result.state.scenes[0].messageAnchors[0].id, 'previous-anchor-id');
    assert.equal(result.changed, true);
});

test('ambiguous fingerprint recovery does not guess between identical transcript messages', () => {
    const chat = fixtureChat(['same', 'same']);
    chat[0].send_date = 'same-date';
    chat[1].send_date = 'same-date';
    chat[1].name = chat[0].name;
    chat[1].is_user = chat[0].is_user;
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `generated-${++i}`; })());
    const fingerprint = fingerprintMessage(chat[0]);
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    scene.messageAnchors.push({ id: 'lost-anchor', fingerprint });
    chapter.messageAnchors.push({ id: 'lost-anchor', fingerprint });
    const result = reconcileState(state, chat);
    assert.equal(result.state.scenes[0].messageAnchors.length, 0);
});

test('reconciliation drops stale branch/deletion anchors without storing raw text', () => {
    const chat = fixtureChat(['kept', 'removed']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `m-${++i}`; })());
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    for (const message of chat) addMessageToActiveScene(state, { id: message.extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(message) });
    const result = reconcileState(state, chat.slice(0, 1));
    assert.equal(result.state.scenes[0].messageAnchors.length, 1);
    assert.equal(result.state.chapters[0].messageAnchors.length, 1);
});

test('boundary detector distinguishes explicit scene and chapter transitions', () => {
    const previous = { mes: 'They continue talking.' };
    assert.equal(detectBoundary({ mes: '---\nA new place.' }, previous).scene, true);
    assert.equal(detectBoundary({ mes: '[New Chapter]\nMonths later.' }, previous).chapter, true);
    assert.equal(detectBoundary({ mes: 'Later, he answers.' }, previous).needsAssessment, true);
    assert.equal(detectBoundary({ mes: 'Mira enters the courtyard.' }, previous).needsAssessment, true);
    assert.equal(Boolean(detectBoundary({ mes: 'Mira is mentioned in the letter.' }, previous).needsAssessment), false);
});

test('summary parser preserves structured presence, location, events, and threads', () => {
    const parsed = parseSummaryOutput(JSON.stringify({
        title: 'At the gate',
        summary: 'Mira and the guard negotiate.',
        charactersPresent: ['Mira', 'Guard'],
        charactersMentioned: ['Council'],
        presenceChanges: ['Mira enters'],
        location: 'North Gate',
        storyTime: 'Late evening',
        events: ['The gate is closed'],
        unresolvedThreads: ['The council summons'],
    }));
    assert.deepEqual(parsed.charactersPresent, ['Mira', 'Guard']);
    assert.deepEqual(parsed.charactersMentioned, ['Council']);
    assert.equal(parsed.location, 'North Gate');
    assert.deepEqual(parsed.unresolvedThreads, ['The council summons']);
    assert.throws(() => parseSummaryOutput(JSON.stringify({ summary: 'bad', events: 'not-an-array' })), /array of strings/);
});

test('summary parser strips reasoning tags and validates structured output', () => {
    const parsed = parseSummaryOutput('<think>hidden</think>{"title":"Arrival","summary":"They reach the city."}');
    assert.equal(parsed.title, 'Arrival');
    assert.equal(parsed.summary, 'They reach the city.');
    assert.deepEqual(parsed.charactersPresent, []);
    assert.deepEqual(parsed.unresolvedThreads, []);
    assert.throws(() => parseSummaryOutput('{"title":"Missing"}'), /missing/);
    assert.throws(() => parseSummaryOutput('   '), /empty/);
});

test('legacy scenes migrate into one anchored sub-scene without losing message anchors', () => {
    const legacy = {
        version: 1, chapters: [{ id: 'c1', status: 'active', sceneIds: ['s1'], messageAnchors: [] }],
        scenes: [{ id: 's1', chapterId: 'c1', status: 'active', messageAnchors: [{ id: 'a1', fingerprint: 'fp1' }, { id: 'a2', fingerprint: 'fp2' }] }],
        activeChapterId: 'c1', activeSceneId: 's1',
    };
    const state = normalizeState(legacy);
    assert.equal(state.scenes[0].subScenes.length, 1);
    assert.deepEqual(state.scenes[0].subScenes[0].messageAnchors.map(ref => ref.id), ['a1', 'a2']);
});

test('sub-scene splits preserve ordered anchored messages and character presence', () => {
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    const chat = fixtureChat(['Mira enters the hall.', 'They discuss the map.', 'Tomas arrives.', 'The group studies the map.']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `sub-${++i}`; })());
    for (const message of chat) addMessageToActiveScene(state, {
        id: message.extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(message),
    });
    recordCharacterPresenceTransition(state, scene.id, scene.subScenes[0].id, 'Mira', 'enters', 'sub-1');
    recordCharacterPresenceTransition(state, scene.id, scene.subScenes[0].id, 'Mira', 'leaves', 'sub-3');
    const second = splitSubSceneAtAnchor(state, scene.id, chat[2].extra.chapterBuilderAnchor, 'Tomas arrives');
    assert.deepEqual(scene.subScenes[0].messageAnchors.map(ref => ref.id), ['sub-1', 'sub-2']);
    assert.deepEqual(scene.subScenes[0].charactersPresent, ['Mira']);
    assert.deepEqual(second.presenceTransitions.map(item => item.anchorId), ['sub-3']);
    assert.deepEqual(second.messageAnchors.map(ref => ref.id), ['sub-3', 'sub-4']);
    assert.deepEqual(second.charactersPresent, []);
    assert.throws(() => splitSubSceneAtAnchor(state, scene.id, 'missing-anchor'), /does not belong/);
});

test('character entrance and departure are recorded against the exact sub-scene anchor', () => {
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    const sub = scene.subScenes[0];
    recordCharacterPresenceTransition(state, scene.id, sub.id, 'Mira', 'enters', 'anchor-enter');
    assert.deepEqual(sub.charactersPresent, ['Mira']);
    recordCharacterPresenceTransition(state, scene.id, sub.id, 'Mira', 'leaves', 'anchor-leave');
    assert.deepEqual(sub.charactersPresent, []);
    assert.deepEqual(sub.presenceTransitions.map(item => [item.character, item.action, item.anchorId]), [
        ['Mira', 'enters', 'anchor-enter'], ['Mira', 'leaves', 'anchor-leave'],
    ]);
});

test('scene split and merge preserve sub-scene message membership and order', () => {
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    const chat = fixtureChat(['one', 'two', 'three', 'four']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `split-${++i}`; })());
    for (const message of chat) addMessageToActiveScene(state, {
        id: message.extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(message),
    });
    const next = splitSceneAtAnchor(state, scene.id, chat[2].extra.chapterBuilderAnchor);
    assert.deepEqual(scene.subScenes.flatMap(sub => sub.messageAnchors.map(ref => ref.id)), ['split-1', 'split-2']);
    assert.deepEqual(next.subScenes.flatMap(sub => sub.messageAnchors.map(ref => ref.id)), ['split-3', 'split-4']);
    const merged = mergeScenes(state, next.id, scene.id);
    assert.deepEqual(merged.subScenes.flatMap(sub => sub.messageAnchors.map(ref => ref.id)), ['split-1', 'split-2', 'split-3', 'split-4']);
});

test('reconciliation repairs missing sub-scene membership and removes deleted anchors', () => {
    const chat = fixtureChat(['first', 'second', 'third']);
    ensureMessageAnchors(chat, (() => { let i = 0; return () => `repair-${++i}`; })());
    const state = createEmptyState();
    const chapter = createChapter(state);
    const scene = createScene(state, chapter);
    for (const message of chat) addMessageToActiveScene(state, {
        id: message.extra.chapterBuilderAnchor, fingerprint: fingerprintMessage(message),
    });
    scene.subScenes[0].messageAnchors.pop();
    reconcileState(state, chat);
    assert.deepEqual(scene.subScenes[0].messageAnchors.map(ref => ref.id), ['repair-1', 'repair-2', 'repair-3']);
    chat.splice(1, 1);
    reconcileState(state, chat);
    assert.deepEqual(scene.messageAnchors.map(ref => ref.id), ['repair-1', 'repair-3']);
    assert.deepEqual(scene.subScenes.flatMap(sub => sub.messageAnchors.map(ref => ref.id)), ['repair-1', 'repair-3']);
});


test('deleteScene removes an active scene and updates its chapter membership without touching messages', async () => {
    const { deleteScene } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Chapter');
    const first = createScene(state, chapter, 'Scene 1');
    const second = createScene(state, chapter, 'Scene 2');
    first.messageAnchors = [{ id: 'a1', fingerprint: 'f1' }];
    second.messageAnchors = [{ id: 'a2', fingerprint: 'f2' }];
    chapter.messageAnchors = [...first.messageAnchors, ...second.messageAnchors];
    const removed = deleteScene(state, first.id);
    assert.equal(removed.id, first.id);
    assert.deepEqual(chapter.sceneIds, [second.id]);
    assert.deepEqual(chapter.messageAnchors.map(ref => ref.id), ['a2']);
    assert.equal(state.scenes.some(scene => scene.id === first.id), false);
});

test('deleteScene refuses to remove a scene from an archived chapter', async () => {
    const { deleteScene } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Archived');
    const scene = createScene(state, chapter);
    chapter.status = ARCHIVED;
    assert.throws(() => deleteScene(state, scene.id), /archived chapter/);
    assert.equal(state.scenes.some(item => item.id === scene.id), true);
});

test('deleteChapter removes chapter and scene organization while preserving chat transcript data', async () => {
    const { deleteChapter } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Chapter');
    const scene = createScene(state, chapter);
    scene.messageAnchors = [{ id: 'a1', fingerprint: 'f1' }];
    chapter.messageAnchors = [...scene.messageAnchors];
    const transcript = [{ mes: 'original message', extra: { chapterBuilderAnchor: 'a1' } }];
    const before = structuredClone(transcript);
    deleteChapter(state, chapter.id);
    assert.equal(state.chapters.length, 0);
    assert.equal(state.scenes.length, 0);
    assert.deepEqual(transcript, before);
    assert.equal(state.activeChapterId, null);
    assert.equal(state.activeSceneId, null);
});


test('deleteScene removes an active scene and updates chapter membership without touching transcript data', async () => {
    const { deleteScene } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Chapter');
    const first = createScene(state, chapter, 'Scene 1');
    const second = createScene(state, chapter, 'Scene 2');
    first.messageAnchors = [{ id: 'a1', fingerprint: 'f1' }];
    second.messageAnchors = [{ id: 'a2', fingerprint: 'f2' }];
    chapter.messageAnchors = [...first.messageAnchors, ...second.messageAnchors];
    const transcript = [{ mes: 'original message', extra: { chapterBuilderAnchor: 'a1' } }];
    const before = structuredClone(transcript);
    deleteScene(state, first.id);
    assert.deepEqual(chapter.sceneIds, [second.id]);
    assert.deepEqual(chapter.messageAnchors.map(ref => ref.id), ['a2']);
    assert.equal(state.scenes.some(scene => scene.id === first.id), false);
    assert.deepEqual(transcript, before);
});

test('deleteScene refuses to remove a scene from an archived chapter', async () => {
    const { deleteScene } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Archived');
    const scene = createScene(state, chapter);
    chapter.status = ARCHIVED;
    assert.throws(() => deleteScene(state, scene.id), /archived chapter/);
    assert.equal(state.scenes.some(item => item.id === scene.id), true);
});

test('deleteChapter removes organization records while preserving transcript data', async () => {
    const { deleteChapter } = await import('../src/core.js');
    const state = createEmptyState();
    const chapter = createChapter(state, 'Chapter');
    const scene = createScene(state, chapter);
    scene.messageAnchors = [{ id: 'a1', fingerprint: 'f1' }];
    chapter.messageAnchors = [...scene.messageAnchors];
    const transcript = [{ mes: 'original message', extra: { chapterBuilderAnchor: 'a1' } }];
    const before = structuredClone(transcript);
    deleteChapter(state, chapter.id);
    assert.equal(state.chapters.length, 0);
    assert.equal(state.scenes.length, 0);
    assert.deepEqual(transcript, before);
    assert.equal(state.activeChapterId, null);
    assert.equal(state.activeSceneId, null);
});
