import test from 'node:test';
import assert from 'node:assert/strict';
import { ARCHIVED, ACTIVE, CLOSING, createEmptyState, createChapter, createScene, renameChapter, renameScene, editChapterSummary, editSceneSummary, reassignScene, splitSceneAtAnchor, mergeScenes, splitChapterBeforeScene, mergeChapters, buildContextChat } from '../src/core.js';

function setup(status = ACTIVE) {
    const state = createEmptyState();
    const chapter = createChapter(state, 'Chapter A');
    const one = createScene(state, chapter, 'Scene 1');
    const two = createScene(state, chapter, 'Scene 2');
    for (const [scene, id] of [[one, 'm1'], [one, 'm2'], [two, 'm3'], [two, 'm4']]) {
        scene.messageAnchors.push({ id, fingerprint: id });
        chapter.messageAnchors.push({ id, fingerprint: id });
    }
    if (status === CLOSING) { chapter.status = CLOSING; state.activeChapterId = state.activeSceneId = null; }
    if (status === ARCHIVED) {
        chapter.status = ARCHIVED; chapter.summary = 'Previous valid chapter summary.';
        one.status = two.status = 'closed'; state.activeChapterId = state.activeSceneId = null;
    }
    return { state, chapter, one, two };
}

test('manual rename and summary editing validate non-empty values', () => {
    const { state, chapter, one } = setup();
    renameChapter(state, chapter.id, 'Renamed chapter'); renameScene(state, one.id, 'Renamed scene');
    editChapterSummary(state, chapter.id, 'Edited chapter recap'); editSceneSummary(state, one.id, 'Edited scene recap');
    assert.equal(chapter.title, 'Renamed chapter'); assert.equal(one.title, 'Renamed scene');
    assert.equal(chapter.summary, 'Edited chapter recap'); assert.equal(one.summary, 'Edited scene recap');
    assert.throws(() => renameChapter(state, chapter.id, '  '), /required/);
    assert.throws(() => editSceneSummary(state, one.id, ''), /cannot be empty/);
});

test('scene split partitions stable anchors and keeps archived chapter archived', () => {
    const { state, chapter, one } = setup(ARCHIVED);
    const next = splitSceneAtAnchor(state, one.id, 'm2', 'Split scene');
    assert.deepEqual(one.messageAnchors.map(x => x.id), ['m1']); assert.deepEqual(next.messageAnchors.map(x => x.id), ['m2']);
    assert.equal(next.status, 'closed'); assert.equal(chapter.status, ARCHIVED); assert.equal(chapter.summaryStale, true);
});

test('scene split moves the active tail into a new active scene', () => {
    const { state, one } = setup(ACTIVE); state.activeSceneId = one.id;
    const next = splitSceneAtAnchor(state, one.id, 'm2');
    assert.equal(one.status, 'closed'); assert.equal(next.status, ACTIVE); assert.equal(state.activeSceneId, next.id);
});

test('scene merge preserves chronological order and removes duplicate scene record', () => {
    const { state, chapter, one, two } = setup(ARCHIVED);
    const merged = mergeScenes(state, two.id, one.id);
    assert.equal(merged.id, one.id); assert.deepEqual(merged.messageAnchors.map(x => x.id), ['m1', 'm2', 'm3', 'm4']);
    assert.deepEqual(chapter.sceneIds, [one.id]); assert.equal(state.scenes.length, 1); assert.equal(chapter.summaryStale, true);
});

test('scene reassignment is restricted to matching context lifecycle states', () => {
    const { state, chapter, one, two } = setup(ARCHIVED);
    const destination = createChapter(state, 'Destination'); destination.status = ARCHIVED; destination.summary = 'Destination recap.'; destination.sceneIds = [];
    const moved = reassignScene(state, two.id, destination.id);
    assert.equal(moved.chapterId, destination.id); assert.deepEqual(chapter.sceneIds, [one.id]); assert.deepEqual(destination.sceneIds, [two.id]);
    assert.equal(chapter.summaryStale, true);
    const active = createChapter(state, 'Active destination');
    assert.throws(() => reassignScene(state, one.id, active.id), /same context lifecycle/);
});

test('chapter split preserves archived status and partitions scene membership', () => {
    const { state, chapter, one, two } = setup(ARCHIVED);
    const next = splitChapterBeforeScene(state, chapter.id, two.id, 'Chapter B');
    assert.deepEqual(chapter.sceneIds, [one.id]); assert.deepEqual(next.sceneIds, [two.id]); assert.equal(two.chapterId, next.id);
    assert.equal(next.status, ARCHIVED); assert.equal(next.summary, 'Previous valid chapter summary.');
    assert.equal(chapter.summaryStale, true); assert.equal(next.summaryStale, true);
});

test('archived chapter merge combines scenes and retains a fallback summary', () => {
    const { state, chapter, one, two } = setup(ARCHIVED);
    const second = createChapter(state, 'Chapter B');
    const scene = createScene(state, second, 'Scene B'); scene.status = 'closed'; scene.messageAnchors = [{ id: 'm5', fingerprint: 'm5' }];
    second.status = ARCHIVED; second.summary = 'Second chapter recap.';
    second.messageAnchors = [...scene.messageAnchors];
    const merged = mergeChapters(state, second.id, chapter.id);
    assert.equal(merged.id, chapter.id); assert.deepEqual(merged.sceneIds, [one.id, two.id, scene.id]);
    assert.match(merged.summary, /Previous valid chapter summary/); assert.match(merged.summary, /Second chapter recap/);
    assert.equal(merged.summaryStale, true); assert.equal(state.chapters.length, 1);
});

test('closing chapters cannot be manually reorganized', () => {
    const { state, chapter, one } = setup(CLOSING);
    assert.throws(() => splitChapterBeforeScene(state, chapter.id, one.id), /archived/);
});

test('chapter summary Lorebook scan toggle is independently applied to injected summary', () => {
    const { state, chapter } = setup(ARCHIVED); const chat = [{ mes: 'archived', extra: { chapterBuilderAnchor: 'm1' } }];
    chapter.messageAnchors = [{ id: 'm1', fingerprint: 'm1' }];
    assert.equal(buildContextChat(chat, state, 'Assistant', true)[0].extra.scan, true);
    assert.equal(buildContextChat(chat, state, 'Assistant', false)[0].extra.scan, false);
});

test('deleting a scene summary preserves anchors and invalidates an archived chapter rollup', async () => {
    const { state, chapter, one } = setup(ARCHIVED);
    one.summary = 'Old scene recap.';
    const beforeAnchors = one.messageAnchors.map(item => item.id);
    const { deleteSceneSummary } = await import('../src/core.js');
    deleteSceneSummary(state, one.id);
    assert.equal(one.summary, '');
    assert.deepEqual(one.messageAnchors.map(item => item.id), beforeAnchors);
    assert.equal(chapter.summaryStale, true);
    assert.equal(chapter.status, ARCHIVED);
});

test('chapter summary deletion is safe for active chapters and blocked for archived replacements', async () => {
    const { state, chapter } = setup(ACTIVE);
    chapter.summary = 'Draft recap.';
    const { deleteChapterSummary } = await import('../src/core.js');
    deleteChapterSummary(state, chapter.id);
    assert.equal(chapter.summary, '');
    const archived = setup(ARCHIVED);
    assert.throws(() => deleteChapterSummary(archived.state, archived.chapter.id), /only valid AI-context replacement/);
    assert.equal(archived.chapter.summary, 'Previous valid chapter summary.');
});
