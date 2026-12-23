import test from 'node:test';
import assert from 'node:assert/strict';
import { createSummarizer } from '../src/summarizer.js';
import { SerialQueue } from '../src/queue.js';
import { createEmptyState, createChapter, createScene, createSubScene, addMessageToActiveScene, ARCHIVED, CLOSING } from '../src/core.js';

function setup(status = ARCHIVED) {
    const state = createEmptyState();
    const chapter = createChapter(state, 'The old city');
    const scene = createScene(state, chapter, 'Arrival');
    const message = {
        name: 'Narrator',
        is_user: false,
        mes: 'The travelers arrive at the old city gates.',
        extra: { chapterBuilderAnchor: 'source-1' },
    };
    addMessageToActiveScene(state, { id: 'source-1', fingerprint: 'fingerprint-1' });
    scene.status = 'closed';
    chapter.status = status;
    chapter.summary = status === ARCHIVED ? 'Previous valid summary.' : '';
    let token = 'chat-A';
    const prompts = [];
    let summarizer;
    const context = {
        chat: [message],
        generateRaw: async ({ prompt }) => {
            assert.equal(summarizer.isInternalCall(), true, 'raw summary/assessment work must run under the scoped bypass guard');
            prompts.push(prompt);
            return JSON.stringify({ title: 'Arrival', summary: 'The travelers reach the old city.' });
        },
    };
    const queue = new SerialQueue();
    summarizer = createSummarizer({
        getContext: () => context,
        getState: () => state,
        setState: async next => Object.assign(state, next),
        queue,
        getChatToken: () => token,
        isCurrentChat: candidate => candidate === token,
    });
    return { state, chapter, scene, context, prompts, summarizer, setToken: value => { token = value; } };
}

test('archived regeneration reads source transcript by stable anchors and stays archived', async () => {
    const fixture = setup(ARCHIVED);
    await fixture.summarizer.summarizeChapter(fixture.chapter.id, { archivedRegeneration: true });
    assert.match(fixture.prompts[0], /The travelers arrive at the old city gates/);
    assert.equal(fixture.chapter.status, ARCHIVED);
    assert.equal(fixture.chapter.summary, 'The travelers reach the old city.');
    assert.equal(JSON.stringify(fixture.state).includes('travelers arrive at the old city gates'), false);
});

test('initial chapter rollup is generated from scene summaries', async () => {
    const fixture = setup(CLOSING);
    await fixture.summarizer.summarizeChapter(fixture.chapter.id);
    assert.equal(fixture.prompts.length, 2);
    assert.match(fixture.prompts[0], /The travelers arrive at the old city gates/);
    assert.match(fixture.prompts[1], /The travelers reach the old city/);
    assert.equal(fixture.chapter.status, ARCHIVED);
});

test('source edits during background regeneration preserve the previous valid summary', async () => {
    const fixture = setup(ARCHIVED);
    let resolveGeneration;
    fixture.context.generateRaw = async () => new Promise(resolve => { resolveGeneration = resolve; });
    const task = fixture.summarizer.summarizeChapter(fixture.chapter.id, { archivedRegeneration: true });
    await new Promise(resolve => setImmediate(resolve));
    fixture.context.chat[0].mes = 'The source message was edited while the model was working.';
    resolveGeneration(JSON.stringify({ title: 'Stale', summary: 'This result must not commit.' }));
    await assert.rejects(task, /source message changed/);
    assert.equal(fixture.chapter.summary, 'Previous valid summary.');
    assert.equal(fixture.chapter.status, ARCHIVED);
});

test('stale background results are rejected after a chat switch', async () => {
    const fixture = setup(ARCHIVED);
    let resolveGeneration;
    fixture.context.generateRaw = async () => new Promise(resolve => { resolveGeneration = resolve; });
    const task = fixture.summarizer.summarizeChapter(fixture.chapter.id, { archivedRegeneration: true });
    await new Promise(resolve => setImmediate(resolve));
    fixture.setToken('chat-B');
    resolveGeneration(JSON.stringify({ title: 'Wrong chat', summary: 'Must not be saved.' }));
    await assert.rejects(task, /Chat changed/);
    assert.equal(fixture.chapter.summary, 'Previous valid summary.');
    assert.equal(fixture.chapter.status, ARCHIVED);
});

test('scene summaries roll up ordered sub-scene summaries instead of flattening their transcripts', async () => {
    const fixture = setup(ARCHIVED);
    const secondMessage = {
        name: 'Tomas', is_user: false, mes: 'Tomas enters the chamber.',
        extra: { chapterBuilderAnchor: 'source-2' },
    };
    fixture.context.chat.push(secondMessage);
    const secondSubScene = createSubScene(fixture.scene, 'Tomas arrives');
    secondSubScene.messageAnchors.push({ id: 'source-2', fingerprint: 'fingerprint-2' });
    secondSubScene.charactersPresent = ['Tomas'];
    fixture.scene.subScenes.push(secondSubScene);
    await fixture.summarizer.summarizeScene(fixture.scene.id);
    assert.equal(fixture.prompts.length, 3, 'two sub-scenes and one parent scene rollup are summarized');
    assert.match(fixture.prompts[0], /travelers arrive at the old city gates/);
    assert.doesNotMatch(fixture.prompts[0], /Tomas enters the chamber/);
    assert.match(fixture.prompts[1], /Tomas enters the chamber/);
    assert.match(fixture.prompts[2], /ordered sub-scene summaries/);
    assert.match(fixture.prompts[2], /Tomas/);
    assert.ok(fixture.scene.subScenes.every(item => item.summary));
    assert.equal(fixture.scene.summary, 'The travelers reach the old city.');
});

test('sub-scene summary prompt rejects deceased and merely mentioned characters as present', async () => {
    const fixture = setup(ARCHIVED);
    fixture.context.chat[0].mes = "Kaito says his brother died years ago. He remembers him while speaking with Hana.";
    await fixture.summarizer.summarizeScene(fixture.scene.id);
    assert.match(fixture.prompts[0], /charactersPresent must contain only people physically present at this specific location/);
    assert.match(fixture.prompts[0], /Anyone identified as dead\/deceased\/killed in the current timeline must not be listed as present/);
    assert.match(fixture.prompts[0], /Put absent, deceased, historical, or remotely communicating people in charactersMentioned/);
});

test('boundary assessment uses recent multi-message context for task, location, and presence decisions', async () => {
    const fixture = setup(ARCHIVED);
    fixture.context.generateRaw = async ({ prompt }) => {
        fixture.prompts.push(prompt);
        return JSON.stringify({ scene: false, chapter: false, subScene: true, presenceChanges: [{ character: 'Mira', action: 'enters' }], reason: 'Mira physically enters the room', confidence: 0.94 });
    };
    const previous = [
        { name: 'Julian', mes: 'Julian and Hana continue their discussion in the library.' },
        { name: 'Hana', mes: 'The research task is still underway.' },
    ];
    const result = await fixture.summarizer.assessBoundary({ mes: 'Mira enters the library.' }, previous, 'chat-A', '');
    assert.equal(result.subScene, true);
    assert.deepEqual(result.presenceChanges, [{ character: 'Mira', action: 'enters' }]);
    assert.match(fixture.prompts.at(-1), /Julian and Hana continue their discussion/);
    assert.match(fixture.prompts.at(-1), /The research task is still underway/);
    assert.match(fixture.prompts.at(-1), /A character merely mentioned, remembered, discussed, named in a letter/);
});

test('batched boundary assessment returns one validated decision per message in order', async () => {
    const fixture = setup(ARCHIVED);
    fixture.context.generateRaw = async ({ prompt }) => {
        fixture.prompts.push(prompt);
        return JSON.stringify({ results: [
            { index: 0, scene: false, chapter: false, subScene: false, presenceChanges: [], reason: 'same scene', confidence: 0.8 },
            { index: 1, scene: true, chapter: false, subScene: false, presenceChanges: [], reason: 'new location', confidence: 0.95 },
        ] });
    };
    const messages = [
        { name: 'Julian', mes: 'Julian finishes the discussion in the library.' },
        { name: 'Hana', mes: 'At the Shardwood, Hana begins a separate expedition.' },
    ];
    const results = await fixture.summarizer.assessBoundaries(messages, [{ name: 'Julian', mes: 'They were in the library.' }], 'chat-A', '');
    assert.equal(results.length, 2);
    assert.equal(results[0].scene, false);
    assert.equal(results[1].scene, true);
    assert.match(fixture.prompts.at(-1), /CURRENT MESSAGES/);
    assert.match(fixture.prompts.at(-1), /Julian finishes the discussion/);
    assert.match(fixture.prompts.at(-1), /Hana begins a separate expedition/);
});
