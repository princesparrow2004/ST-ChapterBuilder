import test from 'node:test';
import assert from 'node:assert/strict';

test('SillyTavern interceptor replaces prompt messages without mutating transcript', async () => {
    globalThis.document = { getElementById: () => null };
    let id = 0;
    const transcript = [
        { name: 'User', is_user: true, mes: 'The party enters the city.', extra: {} },
        { name: 'Hero', is_user: false, mes: 'The gates close behind them.', extra: {} },
        { name: 'User', is_user: true, mes: 'They look for an inn.', extra: {} },
    ];
    const context = {
        chat: transcript,
        chatMetadata: { integrity: 'integration-chat' },
        extensionSettings: {},
        eventTypes: {},
        eventSource: { on() {}, off() {} },
        uuidv4: () => `anchor-${++id}`,
        getCurrentChatId: () => 'integration-chat',
        saveChat: async () => {},
        saveMetadata: async () => {},
        saveSettingsDebounced: () => {},
        generateRaw: async () => JSON.stringify({ title: 'unused', summary: 'unused' }),
    };
    globalThis.SillyTavern = { getContext: () => context };
    const extension = await import('../index.js');
    await extension.activate();

    const state = context.chatMetadata.stChapterBuilder;
    const archived = state.chapters[0];
    const oldScene = state.scenes.find(scene => scene.id === state.activeSceneId);
    const lastAnchor = transcript[2].extra.chapterBuilderAnchor;
    oldScene.messageAnchors = oldScene.messageAnchors.filter(ref => ref.id !== lastAnchor);
    oldScene.status = 'closed';
    archived.messageAnchors = oldScene.messageAnchors.map(ref => ({ ...ref }));
    archived.status = 'archived';
    archived.summary = 'The party enters the city and the gates close.';

    const currentChapter = {
        id: 'chapter-current',
        title: 'Chapter Two',
        status: 'active',
        sceneIds: ['scene-current'],
        messageAnchors: [{ id: lastAnchor, fingerprint: 'current-fingerprint' }],
        summary: '',
        createdAt: 2,
        updatedAt: 2,
    };
    const currentScene = {
        id: 'scene-current',
        title: 'Current scene',
        chapterId: currentChapter.id,
        status: 'active',
        messageAnchors: [{ id: lastAnchor, fingerprint: 'current-fingerprint' }],
        summary: '',
    };
    state.chapters.push(currentChapter);
    state.scenes.push(currentScene);
    state.activeChapterId = currentChapter.id;
    state.activeSceneId = currentScene.id;
    await context.saveMetadata();

    const promptChat = context.chat.map(message => ({ ...message, extra: { ...message.extra } }));
    let aborted = false;
    await globalThis.chapterBuilderGenerateInterceptor(promptChat, 4096, () => { aborted = true; }, 'normal');

    assert.equal(aborted, false);
    assert.equal(context.chat.length, 3, 'the original SillyTavern transcript must remain untouched');
    assert.equal(promptChat.length, 2, 'archived originals should be replaced by one summary while the active message remains');
    assert.match(promptChat[0].mes, /The party enters the city and the gates close/);
    assert.equal(promptChat[0].extra.chapterBuilderInjectedSummary, archived.id);
    assert.equal(promptChat[0].is_system, false, 'summary replacement must remain an ordinary assistant context message');
    assert.equal(promptChat[1].mes, 'They look for an inn.');

    currentChapter.status = 'archived';
    currentChapter.summary = 'Chapter two recap.';
    currentScene.status = 'closed';
    const continuePrompt = context.chat.map(message => ({ ...message, extra: { ...message.extra } }));
    let continueAborted = false;
    await globalThis.chapterBuilderGenerateInterceptor(continuePrompt, 4096, () => { continueAborted = true; }, 'continue');
    assert.equal(continueAborted, true, 'continuing an archived final message must be blocked rather than silently changing its context');
    assert.equal(context.chat.length, 3, 'the transcript must remain intact when an archived continuation is blocked');
    extension.onDisable();
    delete globalThis.SillyTavern;
    delete globalThis.document;
});
