import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContextChat, createChapter, createEmptyState, createScene, ensureMessageAnchors, addMessageToActiveScene, beginChapterClosing, archiveChapter, ARCHIVED } from '../src/core.js';

test('end-to-end context contract: archived chapter summary stays while next chapter originals stay live', () => {
    const chat = [
        { name: 'User', is_user: true, mes: 'Chapter one start', extra: {} },
        { name: 'Hero', is_user: false, mes: 'Chapter one end', extra: {} },
        { name: 'User', is_user: true, mes: 'Chapter two start', extra: {} },
    ];
    let id = 0;
    ensureMessageAnchors(chat, () => `anchor-${++id}`);
    const state = createEmptyState();
    const first = createChapter(state, 'Chapter One');
    const firstScene = createScene(state, first);
    addMessageToActiveScene(state, { id: chat[0].extra.chapterBuilderAnchor, fingerprint: 'a' });
    addMessageToActiveScene(state, { id: chat[1].extra.chapterBuilderAnchor, fingerprint: 'b' });
    firstScene.status = 'closed';
    beginChapterClosing(state);
    archiveChapter(state, first.id, 'Chapter one recap.');
    const second = createChapter(state, 'Chapter Two');
    createScene(state, second);
    addMessageToActiveScene(state, { id: chat[2].extra.chapterBuilderAnchor, fingerprint: 'c' });

    const prompt = buildContextChat(chat, state);
    assert.equal(first.status, ARCHIVED);
    assert.equal(prompt.length, 2);
    assert.match(prompt[0].mes, /Chapter one recap/);
    assert.equal(prompt[1].mes, 'Chapter two start');
    assert.equal(prompt.some(item => item.mes === 'Chapter one start' || item.mes === 'Chapter one end'), false);
});
