import {
    ARCHIVED,
    STATE_KEY,
    addMessageToActiveScene,
    archiveChapter,
    beginChapterClosing,
    buildContextChat,
    createChapter,
    createScene,
    createEmptyState,
    detectBoundary,
    ensureActiveStructure,
    ensureMessageAnchors,
    fingerprintMessage,
    failChapterClosing,
    normalizeState,
    reconcileState,
    closeScene,
    createSubScene, recordCharacterPresenceTransition,
    renameChapter, renameScene, editChapterSummary, editSceneSummary, deleteChapterSummary, deleteSceneSummary, deleteChapter, deleteScene,
    reassignScene, splitSceneAtAnchor, mergeScenes, splitChapterBeforeScene, mergeChapters,
} from './src/core.js';
import { SerialQueue } from './src/queue.js';
import { createSummarizer } from './src/summarizer.js';
import { buildNarrativeHints, extractScenarioContext } from './src/scenario.js';

const EXTENSION_SETTINGS_KEY = 'chapterBuilder';
const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    automaticDetection: true,
    boundaryAssessmentVersion: 2,
    assessmentMode: 'every-message',
    maxAssessmentsPerHour: 120,
    confirmBoundaries: false,
    chapterSummaryScan: true,
    summaryProfileId: '',
    boundaryProfileId: '',
    summarySystemPrompt: '',
    boundarySystemPrompt: '',
    dailyRequestLimit: 1000,
    dailyTokenLimit: 1000000,
    dailyCostLimit: 0,
    inputCostPerMillion: 0,
    outputCostPerMillion: 0,
    usage: { day: new Date().toISOString().slice(0, 10), requests: 0, estimatedTokens: 0 },
});
const EXTENSION_FOLDER = 'third-party/ST-ChapterBuilder';

let runtime = null;
let messageWork = Promise.resolve();
let anchorSaveTimer = null;
let assessmentTimes = [];
let registeredEventSource = null;
let registeredHandlers = [];
let lifecycleGeneration = 0;

function getContext() {
    if (!globalThis.SillyTavern?.getContext) throw new Error('SillyTavern context is unavailable.');
    return globalThis.SillyTavern.getContext();
}

function getSettings() {
    const context = getContext();
    context.extensionSettings[EXTENSION_SETTINGS_KEY] ??= structuredClone(DEFAULT_SETTINGS);
    const settings = context.extensionSettings[EXTENSION_SETTINGS_KEY];
    const assessmentVersion = Number(settings.boundaryAssessmentVersion) || 1;
    if (assessmentVersion < 2) {
        if (settings.assessmentMode === 'adaptive') settings.assessmentMode = 'every-message';
        if (Number(settings.maxAssessmentsPerHour) === 30) settings.maxAssessmentsPerHour = 120;
        if (Number(settings.dailyRequestLimit) === 80) settings.dailyRequestLimit = 1000;
        if (Number(settings.dailyTokenLimit) === 80000) settings.dailyTokenLimit = 1000000;
        settings.boundaryAssessmentVersion = 2;
    }
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (!(key in settings)) settings[key] = value;
    }
    if (!['adaptive', 'every-message', 'local-only'].includes(settings.assessmentMode)) settings.assessmentMode = 'every-message';
    settings.maxAssessmentsPerHour = Math.max(0, Math.min(240, Number(settings.maxAssessmentsPerHour) || 0));
    settings.dailyRequestLimit = Math.max(0, Math.min(10000, Number(settings.dailyRequestLimit) || 0));
    settings.dailyTokenLimit = Math.max(0, Math.min(5000000, Number(settings.dailyTokenLimit) || 0));
    settings.dailyCostLimit = Math.max(0, Number(settings.dailyCostLimit) || 0);
    settings.inputCostPerMillion = Math.max(0, Number(settings.inputCostPerMillion) || 0);
    settings.outputCostPerMillion = Math.max(0, Number(settings.outputCostPerMillion) || 0);
    if (!settings.usage || settings.usage.day !== new Date().toISOString().slice(0, 10)) settings.usage = { day: new Date().toISOString().slice(0, 10), requests: 0, estimatedTokens: 0 };
    settings.usage.requests = Math.max(0, Number(settings.usage.requests) || 0);
    settings.usage.estimatedTokens = Math.max(0, Number(settings.usage.estimatedTokens) || 0);
    settings.usage.estimatedCost = Math.max(0, Number(settings.usage.estimatedCost) || 0);
    return settings;
}


function reserveGenerationBudget(kind, prompt, systemPrompt = '') {
    const settings = getSettings();
    const usage = settings.usage;
    const inputTokens = Math.max(1, Math.ceil((String(prompt ?? '').length + String(systemPrompt ?? '').length) / 4));
    if (settings.dailyRequestLimit > 0 && usage.requests >= settings.dailyRequestLimit) {
        throw new Error(`Daily ChapterBuilder request limit reached (${settings.dailyRequestLimit}). Increase the limit or wait for the daily reset.`);
    }
    const inputCost = inputTokens / 1000000 * settings.inputCostPerMillion;
    if (settings.dailyCostLimit > 0 && usage.estimatedCost + inputCost > settings.dailyCostLimit) throw new Error(`Daily ChapterBuilder cost budget would be exceeded (₹${settings.dailyCostLimit}).`);
    if (settings.dailyTokenLimit > 0 && usage.estimatedTokens + inputTokens > settings.dailyTokenLimit) {
        throw new Error(`Daily ChapterBuilder token limit would be exceeded (${settings.dailyTokenLimit}).`);
    }
    usage.requests++;
    usage.estimatedTokens += inputTokens;
    usage.estimatedCost += inputCost;
    usage.byKind ??= {};
    usage.byKind[kind] = (usage.byKind[kind] ?? 0) + 1;
    usage.lastOperation = kind;
    usage.lastRequestAt = Date.now();
    getContext().saveSettingsDebounced();
    return { inputTokens, startedAt: Date.now(), kind };
}
function finishGenerationBudget(ticket, result) {
    if (!ticket) return;
    const settings = getSettings();
    const output = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
    const outputTokens = Math.max(0, Math.ceil(String(output).length / 4));
    settings.usage.estimatedTokens += outputTokens;
    settings.usage.estimatedCost += outputTokens / 1000000 * settings.outputCostPerMillion;
    settings.usage.lastOutputTokens = outputTokens;
    settings.usage.lastLatencyMs = Date.now() - ticket.startedAt;
    getContext().saveSettingsDebounced();
}


async function generateWithConfiguredConnection(kind, prompt, systemPrompt) {
    const context = getContext();
    const settings = getSettings();
    const profileId = kind === 'boundary-assessment' ? settings.boundaryProfileId : settings.summaryProfileId;
    if (kind === 'boundary-assessment' && settings.boundarySystemPrompt.trim()) systemPrompt = settings.boundarySystemPrompt;
    if (kind !== 'boundary-assessment' && settings.summarySystemPrompt.trim()) systemPrompt = settings.summarySystemPrompt;
    const ticket = reserveGenerationBudget(kind, prompt, systemPrompt);
    try {
        let result;
        if (profileId) {
            const service = context.ConnectionManagerRequestService;
            if (!service) throw new Error('This SillyTavern version does not expose ConnectionManagerRequestService.');
            const profile = service.getProfile(profileId);
            service.validateProfile(profile);
            const response = await service.sendRequest(
                profileId,
                [{ role: 'system', content: String(systemPrompt ?? '') }, { role: 'user', content: String(prompt ?? '') }],
                2048,
                { stream: false, extractData: true, includePreset: true, includeInstruct: true },
            );
            result = { text: response?.content ?? response?.text ?? '' };
            if (!result.text) throw new Error('The selected connection profile returned an empty response.');
            if (!result.text.includes('CONNECTION_OK') && prompt === 'Reply with exactly: CONNECTION_OK') throw new Error('The selected connection profile returned an unexpected connection-test response.');
        } else {
            result = await context.generateRaw({ systemPrompt, prompt });
        }
        finishGenerationBudget(ticket, result);
        return result;
    } catch (error) {
        finishGenerationBudget(ticket, null);
        throw error;
    }
}
function getSupportedConnectionProfiles() {
    try {
        const context = getContext();
        if (context.extensionSettings?.disabledExtensions?.includes('connection-manager')) return [];
        return context.ConnectionManagerRequestService?.getSupportedProfiles?.() ?? [];
    } catch (error) {
        console.warn('[ChapterBuilder] Could not list connection profiles.', error);
        return [];
    }
}
async function testConnectionProfile(kind) {
    const settings = getSettings();
    const profileId = kind === 'boundary-assessment' ? settings.boundaryProfileId : settings.summaryProfileId;
    if (!profileId) {
        await generateWithConfiguredConnection(kind, 'Reply with exactly: CONNECTION_OK', 'You are a connection test.');
    } else {
        await generateWithConfiguredConnection(kind, 'Reply with exactly: CONNECTION_OK', 'You are a connection test.');
    }
    notify(`${kind === 'boundary-assessment' ? 'Boundary' : 'Summary'} connection test succeeded.`, 'success');
}

function getState() {
    const metadata = getContext().chatMetadata;
    if (!metadata || typeof metadata !== 'object') return createEmptyState();
    metadata[STATE_KEY] = normalizeState(metadata[STATE_KEY]);
    return metadata[STATE_KEY];
}

async function setState(state) {
    const context = getContext();
    if (!context.chatMetadata || typeof context.chatMetadata !== 'object') throw new Error('No active chat metadata is available.');
    context.chatMetadata[STATE_KEY] = normalizeState(state);
    await context.saveMetadata();
}

function anchorIds(items = []) {
    return new Set(items.map(ref => typeof ref === 'string' ? ref : ref?.id).filter(Boolean));
}

async function restoreChapterMessages(chapter) {
    const context = getContext();
    const ids = anchorIds(chapter?.messageAnchors);
    let changed = false;
    for (const message of context.chat ?? []) {
        if (!ids.has(message?.extra?.chapterBuilderAnchor) || !message?.extra?.chapterBuilderHiddenByExtension) continue;
        message.is_hidden = false;
        delete message.extra.chapterBuilderHiddenByExtension;
        changed = true;
    }
    if (changed) await context.saveChat();
}

async function syncArchivedMessageVisibility(chapterId) {
    const context = getContext();
    const chapter = getState().chapters.find(item => item.id === chapterId);
    if (!chapter || chapter.status !== ARCHIVED || !chapter.summary?.trim()) return;
    const ids = anchorIds(chapter.messageAnchors);
    let changed = false;
    for (const message of context.chat ?? []) {
        if (!ids.has(message?.extra?.chapterBuilderAnchor)) continue;
        message.extra ??= {};
        if (message.is_hidden === true) continue;
        message.extra.chapterBuilderHiddenByExtension = true;
        message.is_hidden = true;
        changed = true;
    }
    if (changed) await context.saveChat();
}

async function resetCurrentChat() {
    const context = getContext();
    const state = getState();
    for (const message of context.chat ?? []) {
        if (!message?.extra?.chapterBuilderHiddenByExtension) continue;
        message.is_hidden = false;
        delete message.extra.chapterBuilderHiddenByExtension;
    }
    await context.saveChat();
    await setState(createEmptyState());
    renderPanel();
    notify('ChapterBuilder reset: summaries and chapter/scene organization cleared; hidden messages restored.', 'success');
}

function scheduleAnchorSave() {
    if (anchorSaveTimer) clearTimeout(anchorSaveTimer);
    anchorSaveTimer = setTimeout(async () => {
        anchorSaveTimer = null;
        try {
            await getContext().saveChat();
        } catch (error) {
            console.error('[ChapterBuilder] Failed to persist message anchors.', error);
        }
    }, 350);
}

function notify(message, type = 'info') {
    const fn = globalThis.toastr?.[type];
    if (typeof fn === 'function') fn.call(globalThis.toastr, message, 'ChapterBuilder');
    else console[type === 'error' ? 'error' : 'info']('[ChapterBuilder]', message);
}

function currentChatToken() {
    const context = getContext();
    return `${context.getCurrentChatId?.() ?? context.chatId ?? 'unknown'}:${context.chatMetadata?.integrity ?? 'no-integrity'}`;
}

function isCurrentChat(token) {
    try { return currentChatToken() === token; } catch { return false; }
}

function persistAnchorChanges() {
    const context = getContext();
    const result = ensureMessageAnchors(context.chat, context.uuidv4 ?? undefined);
    if (result.changed) scheduleAnchorSave();
    return result;
}

function updateChapterAnchorsFromScenes(state) {
    for (const chapter of state.chapters) {
        const refs = [];
        const seen = new Set();
        for (const sceneId of chapter.sceneIds) {
            const scene = state.scenes.find(item => item.id === sceneId);
            for (const ref of scene?.messageAnchors ?? []) {
                const id = typeof ref === 'string' ? ref : ref?.id;
                if (!id || seen.has(id)) continue;
                seen.add(id);
                refs.push(typeof ref === 'string' ? ref : { ...ref });
            }
        }
        chapter.messageAnchors = refs;
    }
}

function appendUnassignedMessages(state, records, chat) {
    const assigned = new Set(state.scenes.flatMap(scene => scene.messageAnchors.map(ref => typeof ref === 'string' ? ref : ref.id)));
    for (const message of chat) {
        const id = message?.extra?.chapterBuilderAnchor;
        if (!id || assigned.has(id)) continue;
        const record = records.get(id);
        if (record) {
            addMessageToActiveScene(state, record);
            assigned.add(id);
        }
    }
}

async function ensureChatInitialized() {
    const context = getContext();
    if (!Array.isArray(context.chat) || !context.chatMetadata) return;
    const { records, changed } = persistAnchorChanges();
    const reconciled = reconcileState(getState(), context.chat);
    const state = reconciled.state;
    if (!state.chapters.length && context.chat.length) {
        const { chapter, scene } = ensureActiveStructure(state);
        for (const message of context.chat) {
            const id = message?.extra?.chapterBuilderAnchor;
            const record = records.records.get(id);
            if (record) addMessageToActiveScene(state, record);
        }
        chapter.title = 'Chapter 1';
        scene.title = 'Scene 1';
    } else {
        appendUnassignedMessages(state, records.records, context.chat);
    }
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    if (changed) scheduleAnchorSave();
    renderPanel();
}

function getScenarioHints() {
    const context = getContext();
    const characters = Array.isArray(context.characters) ? context.characters : [];
    const cards = [];
    const characterIndex = Number(context.characterId);
    if (Number.isInteger(characterIndex) && characterIndex >= 0 && characters[characterIndex]) {
        cards.push(characters[characterIndex]);
    }
    if (context.character && !cards.includes(context.character)) cards.push(context.character);
    if (context.worldInfo && typeof context.worldInfo === 'object') cards.push(context.worldInfo);

    const group = Array.isArray(context.groups)
        ? context.groups.find(item => String(item.id) === String(context.groupId))
        : null;
    for (const member of group?.members ?? []) {
        const card = characters.find(item => item?.avatar === member || item?.name === member);
        if (card && !cards.includes(card)) cards.push(card);
    }

    const hints = [];
    for (const card of cards) {
        try {
            hints.push(buildNarrativeHints(extractScenarioContext(card), 1800));
        } catch (error) {
            console.debug('[ChapterBuilder] Character scenario metadata could not be normalized.', error);
        }
    }
    const worldNames = context.getWorldInfoNames?.() ?? [];
    if (Array.isArray(worldNames) && worldNames.length) hints.push(`Available World Info books: ${worldNames.filter(name => typeof name === 'string').join(', ')}`);
    return hints.filter(Boolean).join('\n').slice(0, 2400);
}

function shouldRunAssessment(localResult, settings) {
    if (settings.assessmentMode === 'every-message') return true;
    if (settings.assessmentMode === 'adaptive') return Boolean(localResult.needsAssessment);
    return false;
}

function assessmentBudgetAvailable(settings) {
    const cutoff = Date.now() - 60 * 60 * 1000;
    assessmentTimes = assessmentTimes.filter(time => time > cutoff);
    if (settings.maxAssessmentsPerHour > 0 && assessmentTimes.length >= settings.maxAssessmentsPerHour) return false;
    assessmentTimes.push(Date.now());
    return true;
}

async function assessBoundary(message, previousMessage, token, scenarioHints) {
    if (!runtime?.summarizer) return null;
    return runtime.summarizer.assessBoundary(message, previousMessage, token, scenarioHints);
}

async function closeCurrentScene({ summarize = true } = {}) {
    const state = getState();
    const scene = closeScene(state);
    if (!scene) return;
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    if (summarize && scene.messageAnchors.length) {
        runtime.summarizer.summarizeScene(scene.id).catch(error => {
            console.warn('[ChapterBuilder] Scene summary failed; original messages remain available.', error);
            notify('A scene summary could not be generated. You can retry it later.', 'warning');
        });
    }
}

async function closeCurrentChapter() {
    const state = getState();
    const chapter = beginChapterClosing(state);
    if (!chapter) return null;
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    runtime.summarizer.summarizeChapter(chapter.id).catch(error => {
        console.warn('[ChapterBuilder] Chapter remains in closing state; originals remain in context.', error);
        notify(`Chapter summary failed. The chapter remains in context; use Retry archive: ${error.message}`, 'warning');
        renderPanel();
    });
    return chapter.id;
}

async function createNextChapter(title = '') {
    await closeCurrentChapter();
    const state = getState();
    const chapter = createChapter(state, title);
    createScene(state, chapter);
    await setState(state);
    renderPanel();
    return chapter;
}

async function createNextScene(title = '') {
    await closeCurrentScene();
    const state = getState();
    const { chapter } = ensureActiveStructure(state);
    createScene(state, chapter, title);
    await setState(state);
    renderPanel();
}

async function handleNewMessage() {
    const context = getContext();
    if (!Array.isArray(context.chat) || !context.chat.length || !context.chatMetadata) return;
    const token = currentChatToken();
    const anchorResult = persistAnchorChanges();
    const reconciled = reconcileState(getState(), context.chat);
    const state = reconciled.state;
    const currentMessage = context.chat[context.chat.length - 1];
    const previousMessage = context.chat.length > 1 ? context.chat[context.chat.length - 2] : null;
    const currentAnchor = currentMessage?.extra?.chapterBuilderAnchor;
    const alreadyAssigned = state.scenes.some(scene => scene.messageAnchors.some(ref => (typeof ref === 'string' ? ref : ref.id) === currentAnchor));

    // Existing-message edits and swipes update their fingerprint but never
    // create a second scene membership or trigger a new boundary.
    if (alreadyAssigned) {
        updateChapterAnchorsFromScenes(state);
        await setState(state);
        renderPanel();
        return;
    }

    let boundary = detectBoundary(currentMessage, previousMessage);
    const settings = getSettings();
    if (settings.automaticDetection && previousMessage && shouldRunAssessment(boundary, settings) && assessmentBudgetAvailable(settings)) {
        try {
            const recentMessages = context.chat.slice(Math.max(0, context.chat.length - 9), context.chat.length - 1);
            const llmBoundary = await assessBoundary(currentMessage, recentMessages, token, getScenarioHints());
            if (llmBoundary) {
                const explicitLocalBoundary = boundary.confidence >= 0.99;
                boundary = {
                    scene: explicitLocalBoundary ? boundary.scene : Boolean(llmBoundary.scene),
                    chapter: explicitLocalBoundary ? boundary.chapter : Boolean(llmBoundary.chapter),
                    reason: explicitLocalBoundary ? boundary.reason : (llmBoundary.reason || 'LLM boundary assessment'),
                    confidence: explicitLocalBoundary ? boundary.confidence : (Number(llmBoundary.confidence) || 0),
                    subScene: explicitLocalBoundary ? false : Boolean(llmBoundary.subScene),
                    presenceChanges: explicitLocalBoundary ? [] : (Array.isArray(llmBoundary.presenceChanges) ? llmBoundary.presenceChanges : []),
                };
            }
        } catch (error) {
            console.debug('[ChapterBuilder] Optional boundary assessment failed; using local signals.', error);
        }
    }
    if (!isCurrentChat(token)) return;
    if (settings.automaticDetection && settings.confirmBoundaries && boundary.scene && typeof globalThis.confirm === 'function') {
        const kind = boundary.chapter ? 'chapter' : 'scene';
        if (!globalThis.confirm(`ChapterBuilder detected a new ${kind}. Start it here?`)) {
            boundary = { scene: false, chapter: false, reason: 'user declined boundary', confidence: 0 };
        }
    }

    const activeScene = state.scenes.find(x => x.id === state.activeSceneId && x.status === 'active');
    if (settings.automaticDetection && boundary.chapter && activeScene?.messageAnchors.length) {
        const closingChapter = beginChapterClosing(state);
        if (closingChapter) {
            const nextChapter = createChapter(state);
            createScene(state, nextChapter);
            addMessageToActiveScene(state, anchorResult.records.get(currentAnchor));
            updateChapterAnchorsFromScenes(state);
            await setState(state);
            runtime.summarizer.summarizeChapter(closingChapter.id).catch(error => {
                console.warn('[ChapterBuilder] Automatic chapter archive failed; originals remain in context.', error);
                notify('A chapter is still closing. Its original messages remain in AI context until the summary succeeds.', 'warning');
                renderPanel();
            });
            renderPanel();
            return;
        }
    }

    if (settings.automaticDetection && boundary.scene && activeScene?.messageAnchors.length) {
        const closedScene = closeScene(state);
        const { chapter } = ensureActiveStructure(state);
        createScene(state, chapter);
        addMessageToActiveScene(state, anchorResult.records.get(currentAnchor));
        updateChapterAnchorsFromScenes(state);
        await setState(state);
        if (closedScene?.messageAnchors.length) {
            runtime.summarizer.summarizeScene(closedScene.id).catch(error => {
                console.warn('[ChapterBuilder] Scene summary failed; source transcript remains intact.', error);
            });
        }
        renderPanel();
        return;
    }

    if (settings.automaticDetection && boundary.subScene && activeScene) {
        const nextSubScene = createSubScene(activeScene);
        activeScene.subScenes.push(nextSubScene);
        for (const change of boundary.presenceChanges ?? []) {
            if (!change || typeof change.character !== 'string' || !['enters', 'leaves'].includes(change.action)) continue;
            recordCharacterPresenceTransition(state, activeScene.id, nextSubScene.id, change.character, change.action, currentAnchor);
        }
    }
    addMessageToActiveScene(state, anchorResult.records.get(currentAnchor));
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    renderPanel();
}

function enqueueMessageWork() {
    const eventChatToken = currentChatToken();
    messageWork = messageWork.then(() => isCurrentChat(eventChatToken) ? handleNewMessage() : undefined).catch(error => {
        console.error('[ChapterBuilder] Message processing failed.', error);
    });
    return messageWork;
}

async function reconcileCurrentChat() {
    const context = getContext();
    if (!context.chatMetadata || !Array.isArray(context.chat)) return;
    const anchorResult = persistAnchorChanges();
    const reconciled = reconcileState(getState(), context.chat);
    const state = reconciled.state;
    if (!state.chapters.length && context.chat.length) {
        const { chapter, scene } = ensureActiveStructure(state);
        for (const message of context.chat) {
            const id = message?.extra?.chapterBuilderAnchor;
            const record = anchorResult.records.get(id);
            if (record) addMessageToActiveScene(state, record);
        }
        chapter.title = 'Chapter 1';
        scene.title = 'Scene 1';
    } else {
        appendUnassignedMessages(state, anchorResult.records, context.chat);
    }
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    if (anchorResult.changed) scheduleAnchorSave();

    const changedChapters = new Set(reconciled.changedChapterIds ?? []);
    if (changedChapters.size) {
        for (const chapter of state.chapters.filter(x => x.status === ARCHIVED && changedChapters.has(x.id))) {
            runtime.summarizer.summarizeChapter(chapter.id, { archivedRegeneration: true }).catch(error => {
                console.warn('[ChapterBuilder] Archived chapter refresh failed; previous summary retained.', error);
            });
        }
    }
    renderPanel();
}


async function scanCurrentChat() {
    const context = getContext();
    if (!Array.isArray(context.chat) || !context.chat.length) throw new Error('There are no messages to scan in this chat.');
    const token = currentChatToken();

    // Preserve chapter-level anchors before reconciliation. Older builds and
    // interrupted migrations can leave valid chapter anchors while scene
    // membership is incomplete; rebuilding from scenes first would erase them.
    const preScanState = structuredClone(getState());
    const anchors = persistAnchorChanges();
    const reconciled = reconcileState(getState(), context.chat);
    const state = reconciled.state;

    let chapter = state.chapters.find(item => item.id === state.activeChapterId && item.status === 'active');
    if (!chapter) chapter = ensureActiveStructure(state).chapter;
    const previousChapter = preScanState.chapters.find(item => item.id === chapter.id);
    const chapterAnchorRefs = chapter.messageAnchors.map(ref => ref);
    const storedRefs = [
        ...(previousChapter?.messageAnchors ?? []),
        ...chapterAnchorRefs,
        ...chapter.sceneIds.flatMap(sceneId => state.scenes.find(scene => scene.id === sceneId)?.messageAnchors ?? []),
    ];
    const ids = new Set();
    const fingerprints = new Set();
    for (const ref of storedRefs) {
        const id = typeof ref === 'string' ? ref : ref?.id;
        const fingerprint = typeof ref === 'object' ? ref?.fingerprint : null;
        if (id) ids.add(id);
        if (typeof fingerprint === 'string' && fingerprint) fingerprints.add(fingerprint);
    }

    // Recover an anchor only from an exact, unique fingerprint match. Never
    // guess between duplicate messages; leave ambiguous records untouched.
    const resolvedMessages = new Set();
    for (const message of context.chat) {
        if (ids.has(message?.extra?.chapterBuilderAnchor)) resolvedMessages.add(message);
    }
    const byFingerprint = new Map();
    for (const message of context.chat) {
        const fingerprint = fingerprintMessage(message);
        if (!fingerprints.has(fingerprint)) continue;
        const matches = byFingerprint.get(fingerprint) ?? [];
        matches.push(message);
        byFingerprint.set(fingerprint, matches);
    }
    for (const ref of storedRefs) {
        const id = typeof ref === 'string' ? ref : ref?.id;
        const fingerprint = typeof ref === 'object' ? ref?.fingerprint : null;
        if (!id || !fingerprint) continue;
        const matches = byFingerprint.get(fingerprint) ?? [];
        if (matches.length !== 1) continue;
        const message = matches[0];
        message.extra ??= {};
        const generatedId = message.extra.chapterBuilderAnchor;
        const currentRecord = anchors.records.get(generatedId);
        message.extra.chapterBuilderAnchor = id;
        if (generatedId && generatedId !== id) anchors.records.delete(generatedId);
        anchors.records.set(id, {
            id,
            fingerprint: fingerprintMessage(message),
            index: currentRecord?.index ?? context.chat.indexOf(message),
        });
        resolvedMessages.add(message);
    }

    // Include genuinely unassigned transcript messages in the active chapter.
    // This repairs chats whose transcript predates anchor initialization while
    // keeping messages already owned by another chapter in their existing place.
    appendUnassignedMessages(state, anchors.records, context.chat);
    const sceneOwnedIds = new Set(chapter.sceneIds.flatMap(sceneId =>
        state.scenes.find(scene => scene.id === sceneId)?.messageAnchors.map(ref => typeof ref === 'string' ? ref : ref?.id) ?? []
    ));
    const chapterIds = new Set([...ids, ...sceneOwnedIds]);
    const messages = context.chat.filter(message =>
        resolvedMessages.has(message) ||
        chapterIds.has(message?.extra?.chapterBuilderAnchor)
    );
    if (!messages.length) {
        const totalAnchors = storedRefs.length;
        const chatAnchors = context.chat.filter(message => typeof message?.extra?.chapterBuilderAnchor === 'string').length;
        throw new Error(`No source messages could be resolved for "${chapter.title}". Stored chapter/scene anchors: ${totalAnchors}; chat messages: ${context.chat.length}; messages with ChapterBuilder anchors: ${chatAnchors}. Existing summaries and assignments were left unchanged.`);
    }
    updateChapterAnchorsFromScenes(state);

    // Reassess the existing active chapter. Do not change scene membership until
    // every batch has returned a complete, validated decision set.
    const batchSize = 16;
    const decisions = [];
    const settings = getSettings();
    const useLlm = settings.assessmentMode !== 'local-only';
    for (let offset = 0; offset < messages.length; offset += batchSize) {
        if (!isCurrentChat(token)) throw new Error('Chat changed during manual scan.');
        const batch = messages.slice(offset, offset + batchSize);
        const firstIndex = context.chat.indexOf(batch[0]);
        const prior = context.chat.slice(Math.max(0, firstIndex - 8), firstIndex);
        let batchResults;
        if (useLlm) {
            if (!assessmentBudgetAvailable(settings)) {
                throw new Error('Manual scan paused before changing scene assignments: the hourly boundary-assessment limit (' + settings.maxAssessmentsPerHour + ') has been reached. Increase it or set it to 0 for unlimited assessments, then scan again.');
            }
            batchResults = await runtime.summarizer.assessBoundaries(batch, prior, token, getScenarioHints());
        } else {
            batchResults = batch.map((message, index) => detectBoundary(message, index ? batch[index - 1] : prior.at(-1)));
        }
        if (!isCurrentChat(token)) throw new Error('Chat changed during manual scan.');
        const protectedResults = batchResults.map((decision, index) => {
            const local = detectBoundary(batch[index], index ? batch[index - 1] : prior.at(-1));
            return local.confidence >= 0.99 ? local : decision;
        });
        decisions.push(...protectedResults);
        const progress = Math.min(offset + batch.length, messages.length);
        const label = document.querySelector('#chapterbuilder-panel [data-queue-status]');
        if (label) label.textContent = 'assessed ' + progress + '/' + messages.length + ' messages';
    }
    if (decisions.length !== messages.length) throw new Error('Manual scan did not receive a boundary decision for every source message.');
    const messageRecords = messages.map((message, index) => {
        const record = anchors.records.get(message?.extra?.chapterBuilderAnchor);
        if (!record) throw new Error('A source anchor is missing at scanned message ' + (index + 1) + '.');
        return record;
    });

    state.scenes = state.scenes.filter(scene => scene.chapterId !== chapter.id);
    chapter.sceneIds = [];
    chapter.messageAnchors = [];
    chapter.summaryStale = Boolean(chapter.summary);
    state.activeSceneId = null;

    const createdSceneIds = [];
    const chaptersToSummarize = [];
    let currentChapter = chapter;
    let activeScene = createScene(state, currentChapter, 'Scene 1');
    createdSceneIds.push(activeScene.id);
    let sceneNumber = 1;

    for (let index = 0; index < messages.length; index++) {
        const message = messages[index];
        const record = messageRecords[index];
        const decision = decisions[index] ?? { scene: false, chapter: false, subScene: false, presenceChanges: [] };

        if (decision.chapter && activeScene.messageAnchors.length) {
            const closing = beginChapterClosing(state);
            if (closing) chaptersToSummarize.push(closing.id);
            currentChapter = createChapter(state);
            sceneNumber = 1;
            activeScene = createScene(state, currentChapter, 'Scene ' + sceneNumber);
            createdSceneIds.push(activeScene.id);
        } else if (decision.scene && activeScene.messageAnchors.length) {
            closeScene(state);
            sceneNumber++;
            activeScene = createScene(state, currentChapter, 'Scene ' + sceneNumber);
            createdSceneIds.push(activeScene.id);
        } else if (decision.subScene && activeScene.messageAnchors.length) {
            const nextSubScene = createSubScene(activeScene);
            activeScene.subScenes.push(nextSubScene);
            for (const change of decision.presenceChanges ?? []) {
                if (!change || typeof change.character !== 'string' || !['enters', 'leaves'].includes(change.action)) continue;
                recordCharacterPresenceTransition(state, activeScene.id, nextSubScene.id, change.character, change.action, record.id);
            }
        }

        addMessageToActiveScene(state, record);
    }

    updateChapterAnchorsFromScenes(state);
    await setState(state);
    if (anchors.changed) scheduleAnchorSave();

    for (const sceneId of createdSceneIds) {
        try {
            await runtime.summarizer.summarizeScene(sceneId);
        } catch (error) {
            console.warn('[ChapterBuilder] Scene summary refresh failed after full rescan.', error);
        }
    }
    for (const chapterId of chaptersToSummarize) {
        runtime.summarizer.summarizeChapter(chapterId).catch(error => {
            notify('A detected chapter boundary could not be archived yet: ' + error.message, 'warning');
        });
    }

    renderPanel();
    const sceneCount = createdSceneIds.length;
    const subSceneCount = state.scenes.filter(scene => createdSceneIds.includes(scene.id)).reduce((total, scene) => total + scene.subScenes.length, 0);
    notify('Full rescan complete: ' + messages.length + ' existing messages reassessed into ' + sceneCount + ' scenes and ' + subSceneCount + ' sub-scenes. Previous scene assignments were rebuilt from stable anchors.', 'success');
}

async function regenerateArchivedChapter(chapterId) {
    try {
        await runtime.summarizer.summarizeChapter(chapterId, { archivedRegeneration: true });
        notify('Archived chapter summary regenerated.', 'success');
        renderPanel();
    } catch (error) {
        console.error('[ChapterBuilder] Archived summary regeneration failed.', error);
        notify(`Summary regeneration failed: ${error.message}`, 'error');
    }
}

async function persistManualChanges(state, { refreshScenes = [], refreshChapters = [] } = {}) {
    updateChapterAnchorsFromScenes(state);
    await setState(state);
    for (const sceneId of refreshScenes) {
        runtime.summarizer.summarizeScene(sceneId).catch(error => notify(`Scene summary refresh failed: ${error.message}`, 'warning'));
    }
    for (const chapter of state.chapters.filter(item => item.status === ARCHIVED && (refreshChapters.includes(item.id) || item.summaryStale))) {
        runtime.summarizer.summarizeChapter(chapter.id, { archivedRegeneration: true }).catch(error => {
            notify(`Archived summary refresh failed; previous summary retained: ${error.message}`, 'warning');
        });
    }
    renderPanel();
}
function requestSummaryText(title, currentValue) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'cb-summary-dialog';
        const form = document.createElement('form');
        form.method = 'dialog';
        const heading = document.createElement('h3');
        heading.textContent = title;
        const textarea = document.createElement('textarea');
        textarea.rows = 10;
        textarea.value = currentValue || '';
        textarea.setAttribute('aria-label', title);
        const actions = document.createElement('div');
        actions.className = 'cb-actions';
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'menu_button';
        cancel.textContent = 'Cancel';
        const save = document.createElement('button');
        save.type = 'submit';
        save.className = 'menu_button';
        save.textContent = 'Save summary';
        const finish = value => {
            if (dialog.open) dialog.close();
            dialog.remove();
            resolve(value);
        };
        cancel.addEventListener('click', () => finish(null));
        form.addEventListener('submit', event => {
            event.preventDefault();
            finish(textarea.value);
        });
        actions.append(cancel, save);
        form.append(heading, textarea, actions);
        dialog.append(form);
        document.body.append(dialog);
        if (typeof dialog.showModal === 'function') {
            dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); }, { once: true });
            dialog.showModal();
            textarea.focus();
        } else {
            dialog.remove();
            resolve(globalThis.prompt?.(title, currentValue || '') ?? null);
        }
    });
}
function addAction(parent, label, action, disabled = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu_button';
    button.textContent = label;
    button.disabled = disabled;
    button.addEventListener('click', () => Promise.resolve().then(action).catch(error => notify(error.message, 'error')));
    parent.append(button);
    return button;
}
function renderPanel() {
    const root = document.getElementById('chapterbuilder-panel');
    if (!root) return;
    const state = getState();
    const list = root.querySelector('[data-chapter-list]');
    const status = root.querySelector('[data-status]');
    if (!list || !status) return;
    const usage = getSettings().usage;
    const usageLabel = root.querySelector('[data-usage-status]');
    if (usageLabel) usageLabel.textContent = `Today: ${usage.requests} requests · ~${usage.estimatedTokens.toLocaleString()} tokens · ₹${(usage.estimatedCost || 0).toFixed(4)} estimated`;
    const subSceneCount = state.scenes.reduce((total, scene) => total + (scene.subScenes?.length ?? 0), 0);
    status.textContent = `${state.chapters.length} ${state.chapters.length === 1 ? 'chapter' : 'chapters'} · ${state.scenes.length} ${state.scenes.length === 1 ? 'scene' : 'scenes'} · ${subSceneCount} ${subSceneCount === 1 ? 'sub-scene' : 'sub-scenes'}`;
    list.replaceChildren();
    for (const chapter of state.chapters) {
        const item = document.createElement('section');
        item.className = 'cb-chapter';
        const heading = document.createElement('div');
        heading.className = 'cb-chapter-heading';
        const title = document.createElement('strong');
        title.textContent = chapter.title;
        const badge = document.createElement('span');
        badge.className = `cb-state cb-state-${chapter.status}`;
        badge.textContent = chapter.status;
        heading.append(title, badge);
        const summary = document.createElement('p');
        summary.textContent = chapter.summary || 'No chapter summary yet.';
        item.append(heading, summary);
        const chapterActions = document.createElement('div');
        chapterActions.className = 'cb-actions';
        addAction(chapterActions, 'Delete chapter', async () => {
            if (!globalThis.confirm?.('Delete this chapter and all its scene summaries? Original chat messages will be kept and any messages hidden by ChapterBuilder will be restored.')) return;
            await restoreChapterMessages(chapter);
            const latest = getState();
            deleteChapter(latest, chapter.id);
            await setState(latest);
            renderPanel();
        });
        addAction(chapterActions, 'Rename chapter', async () => {
            const value = globalThis.prompt?.('Chapter title', chapter.title);
            if (value === null || value === undefined) return;
            renameChapter(getState(), chapter.id, value);
            await persistManualChanges(getState());
        });
        addAction(chapterActions, 'Edit chapter summary', async () => {
            const value = await requestSummaryText('Edit chapter summary', chapter.summary || '');
            if (value === null || value === undefined) return;
            editChapterSummary(getState(), chapter.id, value);
            await persistManualChanges(getState());
        });
        if (chapter.summary) addAction(chapterActions, 'Delete chapter summary', async () => {
            if (!globalThis.confirm?.('Delete this chapter summary? Source messages and chapter metadata will remain untouched.')) return;
            if (chapter.status === ARCHIVED) throw new Error('Cannot delete the only valid AI-context replacement for an archived chapter. Regenerate or replace it first.');
            const latest = getState();
            deleteChapterSummary(latest, chapter.id);
            await setState(latest);
            renderPanel();
        }, chapter.status === ARCHIVED);
        if (chapter.status === 'active' && chapter.messageAnchors.length) {
            addAction(chapterActions, 'Generate chapter summary', () => runtime.summarizer.summarizeChapter(chapter.id, { allowActive: true }).then(() => { notify('Chapter summary generated.', 'success'); renderPanel(); }));
        }
        if (chapter.status === ARCHIVED) {
            addAction(chapterActions, 'Regenerate summary', () => regenerateArchivedChapter(chapter.id));
            const previous = state.chapters[state.chapters.indexOf(chapter) - 1];
            if (previous?.status === ARCHIVED) addAction(chapterActions, 'Merge with previous chapter', async () => {
                const next = mergeChapters(getState(), chapter.id, previous.id);
                await persistManualChanges(getState(), { refreshChapters: [next.id] });
            });
        }
        item.append(chapterActions);
        for (let sceneIndex = 0; sceneIndex < chapter.sceneIds.length; sceneIndex++) {
            const sceneId = chapter.sceneIds[sceneIndex];
            const scene = state.scenes.find(entry => entry.id === sceneId);
            if (!scene) continue;
            const sceneItem = document.createElement('div');
            sceneItem.className = 'cb-scene';
            const sceneTitle = document.createElement('strong');
            sceneTitle.textContent = scene.title;
            const sceneText = document.createElement('p');
            sceneText.textContent = scene.summary || 'Scene summary pending.';
            const sceneDetails = document.createElement('small');
            const detailParts = [
                scene.location ? `Location: ${scene.location}` : '',
                scene.storyTime ? `Time: ${scene.storyTime}` : '',
                scene.charactersPresent?.length ? `Present: ${scene.charactersPresent.join(', ')}` : '',
                scene.charactersMentioned?.length ? `Mentioned: ${scene.charactersMentioned.join(', ')}` : '',
                scene.presenceChanges?.length ? `Presence: ${scene.presenceChanges.join('; ')}` : '',
                scene.unresolvedThreads?.length ? `Open threads: ${scene.unresolvedThreads.join('; ')}` : '',
            ].filter(Boolean);
            sceneDetails.textContent = detailParts.join(' · ');
            sceneItem.append(sceneTitle, sceneText);
            if (detailParts.length) sceneItem.append(sceneDetails);
            const subSceneList = document.createElement('div');
            subSceneList.className = 'cb-subscene-list';
            for (const [subIndex, subScene] of (scene.subScenes ?? []).entries()) {
                const subItem = document.createElement('div');
                subItem.className = 'cb-subscene';
                const subTitle = document.createElement('strong');
                subTitle.textContent = `${subIndex + 1}. ${subScene.title}`;
                const subSummary = document.createElement('p');
                subSummary.textContent = subScene.summary || 'Sub-scene summary pending.';
                const subDetails = document.createElement('small');
                const subParts = [
                    `${subScene.messageAnchors.length} anchored messages`,
                    subScene.charactersPresent?.length ? `Present: ${subScene.charactersPresent.join(', ')}` : '',
                    subScene.charactersMentioned?.length ? `Mentioned: ${subScene.charactersMentioned.join(', ')}` : '',
                    subScene.presenceTransitions?.length ? `Entrances/exits: ${subScene.presenceTransitions.map(change => `${change.character} ${change.action}`).join('; ')}` : '',
                ].filter(Boolean);
                subDetails.textContent = subParts.join(' · ');
                subItem.append(subTitle, subSummary, subDetails);
                subSceneList.append(subItem);
            }
            if (subSceneList.childElementCount) sceneItem.append(subSceneList);
            const sceneActions = document.createElement('div');
            sceneActions.className = 'cb-actions';
            if (scene.messageAnchors.length) addAction(sceneActions, scene.summary ? 'Regenerate scene summary' : 'Generate scene summary', () => runtime.summarizer.summarizeScene(scene.id).then(() => { notify('Scene summary generated.', 'success'); renderPanel(); }));
            addAction(sceneActions, 'Delete scene', async () => {
                if (!globalThis.confirm?.('Delete this scene and its summary? Original chat messages will remain in the transcript and AI context.')) return;
                const latest = getState();
                deleteScene(latest, scene.id);
                await persistManualChanges(latest);
            }, chapter.status === ARCHIVED || chapter.status === 'closing');
            addAction(sceneActions, 'Rename scene', async () => {
                const value = globalThis.prompt?.('Scene title', scene.title);
                if (value === null || value === undefined) return;
                renameScene(getState(), scene.id, value);
                await persistManualChanges(getState());
            });
            addAction(sceneActions, 'Edit scene summary', async () => {
                const value = await requestSummaryText('Edit scene summary', scene.summary || '');
                if (value === null || value === undefined) return;
                editSceneSummary(getState(), scene.id, value);
                await persistManualChanges(getState());
            });
            if (scene.summary) addAction(sceneActions, 'Delete scene summary', async () => {
                if (!globalThis.confirm?.('Delete this scene summary? Source messages and scene metadata will remain untouched.')) return;
                const latest = getState();
                deleteSceneSummary(latest, scene.id);
                await persistManualChanges(latest);
            });
            if (scene.messageAnchors.length > 1 && chapter.status !== 'closing') addAction(sceneActions, 'Split scene', async () => {
                const answer = globalThis.prompt?.(`Start the new scene at message number 2–${scene.messageAnchors.length} (within this scene)`, '2');
                if (answer === null || answer === undefined) return;
                const position = Number.parseInt(answer, 10);
                if (!Number.isInteger(position) || position < 2 || position > scene.messageAnchors.length) throw new Error('Enter a valid message number within this scene.');
                const firstAnchor = scene.messageAnchors[position - 1];
                const next = splitSceneAtAnchor(getState(), scene.id, typeof firstAnchor === 'string' ? firstAnchor : firstAnchor.id);
                await persistManualChanges(getState(), { refreshScenes: [scene.id, next.id], refreshChapters: [chapter.id] });
            });
            if (sceneIndex > 0 && chapter.status !== 'closing') {
                addAction(sceneActions, 'Merge with previous scene', async () => {
                    const previousSceneId = chapter.sceneIds[sceneIndex - 1];
                    const merged = mergeScenes(getState(), scene.id, previousSceneId);
                    await persistManualChanges(getState(), { refreshScenes: [merged.id], refreshChapters: [chapter.id] });
                });
                if (chapter.status === ARCHIVED) addAction(sceneActions, 'Split chapter before this scene', async () => {
                    const next = splitChapterBeforeScene(getState(), chapter.id, scene.id);
                    await persistManualChanges(getState(), { refreshChapters: [chapter.id, next.id] });
                }, chapter.status === 'closing');
            }
            addAction(sceneActions, 'Reassign scene', async () => {
                const candidates = getState().chapters.filter(target => target.id !== chapter.id && target.status === chapter.status && target.status !== 'closing');
                if (!candidates.length) throw new Error('No compatible destination chapter exists. Reassignment cannot cross active/archived context states.');
                const choices = candidates.map((target, index) => `${index + 1}. ${target.title} [${target.status}]`).join('\n');
                const answer = globalThis.prompt?.(`Move this scene to which chapter? Enter its number:
${choices}`, '1');
                if (answer === null || answer === undefined) return;
                const selected = candidates[Number.parseInt(answer, 10) - 1];
                if (!selected) throw new Error('Choose a valid destination number.');
                reassignScene(getState(), scene.id, selected.id);
                await persistManualChanges(getState(), { refreshChapters: [chapter.id, selected.id] });
            });
            sceneItem.append(sceneActions);
            item.append(sceneItem);
        }
        if (chapter.status === 'closing') {
            addAction(item, 'Retry archive', () => runtime.summarizer.summarizeChapter(chapter.id).then(renderPanel));
        }
        list.append(item);
    }
}
async function mountPanel() {
    const context = getContext();
    const container = document.getElementById('extensions_settings2');
    if (!container || document.getElementById('chapterbuilder-panel')) return;
    try {
        const html = await context.renderExtensionTemplateAsync(EXTENSION_FOLDER, 'settings');
        container.insertAdjacentHTML('beforeend', html);
        const root = document.getElementById('chapterbuilder-panel');
        root?.querySelector('[data-action="scan-now"]')?.addEventListener('click', () => scanCurrentChat().catch(error => notify(error.message, 'error')));
        root?.querySelector('[data-action="reset-chat"]')?.addEventListener('click', () => {
            if (!globalThis.confirm?.('Reset ChapterBuilder for this chat? This removes all chapters, scenes and summaries, and unhides messages hidden by ChapterBuilder. Original chat messages will not be deleted.')) return;
            resetCurrentChat().catch(error => notify(error.message, 'error'));
        });
        root?.querySelector('[data-action="new-scene"]')?.addEventListener('click', () => {
            createNextScene().catch(error => notify(error.message, 'error'));
        });
        root?.querySelector('[data-action="new-chapter"]')?.addEventListener('click', () => {
            createNextChapter().catch(() => {});
        });
        root?.querySelector('[data-action="close-chapter"]')?.addEventListener('click', () => {
            closeCurrentChapter().then(() => renderPanel()).catch(() => {});
        });

        const summaryProfile = root?.querySelector('[data-setting="summaryProfileId"]');
        const boundaryProfile = root?.querySelector('[data-setting="boundaryProfileId"]');
        const profileOptions = getSupportedConnectionProfiles();
        const profileStatus = root?.querySelector('[data-profile-status]');
        if (profileStatus) profileStatus.textContent = profileOptions.length ? `${profileOptions.length} supported SillyTavern connection profile(s) available. Credentials stay in SillyTavern.` : 'Connection Manager profiles unavailable; using the active SillyTavern connection.';
        for (const select of [summaryProfile, boundaryProfile]) {
            if (!select) continue;
            select.replaceChildren(new Option('Use current SillyTavern connection', ''));
            for (const profile of profileOptions) select.add(new Option(`${profile.name} · ${profile.model || profile.api}`, profile.id));
        }
        if (summaryProfile) {
            summaryProfile.value = getSettings().summaryProfileId || '';
            summaryProfile.addEventListener('change', () => { getSettings().summaryProfileId = summaryProfile.value; context.saveSettingsDebounced(); });
        }
        if (boundaryProfile) {
            boundaryProfile.value = getSettings().boundaryProfileId || '';
            boundaryProfile.addEventListener('change', () => { getSettings().boundaryProfileId = boundaryProfile.value; context.saveSettingsDebounced(); });
        }
        root?.querySelector('[data-action="test-summary-connection"]')?.addEventListener('click', () => testConnectionProfile('summary').catch(error => notify(`Summary connection failed: ${error.message}`, 'error')));
        root?.querySelector('[data-action="test-boundary-connection"]')?.addEventListener('click', () => testConnectionProfile('boundary-assessment').catch(error => notify(`Boundary connection failed: ${error.message}`, 'error')));

        for (const [key, field] of [['summarySystemPrompt', 'summarySystemPrompt'], ['boundarySystemPrompt', 'boundarySystemPrompt']]) {
            const area = root?.querySelector(`[data-setting="${field}"]`);
            if (area) { area.value = getSettings()[key] || ''; area.addEventListener('change', () => { getSettings()[key] = area.value; context.saveSettingsDebounced(); }); }
        }
        for (const field of ['dailyCostLimit', 'inputCostPerMillion', 'outputCostPerMillion']) {
            const input = root?.querySelector(`[data-setting="${field}"]`);
            if (input) { input.value = String(getSettings()[field]); input.addEventListener('change', () => { getSettings()[field] = Math.max(0, Number(input.value) || 0); context.saveSettingsDebounced(); }); }
        }
        const requestLimit = root?.querySelector('[data-setting="dailyRequestLimit"]');
        if (requestLimit) { requestLimit.value = String(getSettings().dailyRequestLimit); requestLimit.addEventListener('change', () => { getSettings().dailyRequestLimit = Math.max(0, Number.parseInt(requestLimit.value, 10) || 0); context.saveSettingsDebounced(); }); }
        const tokenLimit = root?.querySelector('[data-setting="dailyTokenLimit"]');
        if (tokenLimit) { tokenLimit.value = String(getSettings().dailyTokenLimit); tokenLimit.addEventListener('change', () => { getSettings().dailyTokenLimit = Math.max(0, Number.parseInt(tokenLimit.value, 10) || 0); context.saveSettingsDebounced(); }); }
        const automatic = root?.querySelector('[data-setting="automaticDetection"]');
        if (automatic) {
            automatic.checked = getSettings().automaticDetection;
            automatic.addEventListener('change', () => {
                getSettings().automaticDetection = automatic.checked;
                context.saveSettingsDebounced();
            });
        }
        const confirmBoundaries = root?.querySelector('[data-setting="confirmBoundaries"]');
        if (confirmBoundaries) {
            confirmBoundaries.checked = getSettings().confirmBoundaries;
            confirmBoundaries.addEventListener('change', () => {
                getSettings().confirmBoundaries = confirmBoundaries.checked;
                context.saveSettingsDebounced();
            });
        }
        const budget = root?.querySelector('[data-setting="maxAssessmentsPerHour"]');
        if (budget) {
            budget.value = String(getSettings().maxAssessmentsPerHour);
            budget.addEventListener('change', () => {
                getSettings().maxAssessmentsPerHour = Math.max(0, Math.min(60, Number.parseInt(budget.value, 10) || 0));
                budget.value = String(getSettings().maxAssessmentsPerHour);
                context.saveSettingsDebounced();
            });
        }
        const scan = root?.querySelector('[data-setting="chapterSummaryScan"]');
        if (scan) {
            scan.checked = getSettings().chapterSummaryScan !== false;
            scan.addEventListener('change', () => {
                getSettings().chapterSummaryScan = scan.checked;
                context.saveSettingsDebounced();
            });
        }
        const mode = root?.querySelector('[data-setting="assessmentMode"]');
        if (mode) {
            mode.value = getSettings().assessmentMode;
            mode.addEventListener('change', () => {
                getSettings().assessmentMode = mode.value;
                context.saveSettingsDebounced();
            });
        }
        renderPanel();
    } catch (error) {
        console.error('[ChapterBuilder] Failed to mount settings panel.', error);
    }
}

async function onChatChanged() {
    await reconcileCurrentChat();
}

function unregisterEvents() {
    if (registeredEventSource?.off) {
        for (const [eventName, handler] of registeredHandlers) registeredEventSource.off(eventName, handler);
    }
    registeredHandlers = [];
    registeredEventSource = null;
}

function registerEvents() {
    const context = getContext();
    const events = context.eventTypes ?? context.event_types;
    if (!context.eventSource || !events || registeredEventSource === context.eventSource) return;
    unregisterEvents();
    registeredEventSource = context.eventSource;
    const listen = (name, handler) => {
        if (!events[name]) return;
        context.eventSource.on(events[name], handler);
        registeredHandlers.push([events[name], handler]);
    };
    listen('APP_READY', async () => {
        await mountPanel();
        await reconcileCurrentChat();
    });
    listen('CHAT_CHANGED', onChatChanged);
    listen('CHAT_CREATED', onChatChanged);
    listen('MESSAGE_SENT', enqueueMessageWork);
    listen('MESSAGE_RECEIVED', enqueueMessageWork);
    listen('MESSAGE_EDITED', onChatChanged);
    listen('MESSAGE_DELETED', onChatChanged);
    listen('MESSAGE_SWIPED', onChatChanged);
}

function installRuntime() {
    if (runtime) return runtime;
    const generation = ++lifecycleGeneration;
    const queue = new SerialQueue();
    runtime = {
        queue,
        summarizer: createSummarizer({
            getContext,
            getState,
            setState,
            queue,
            getChatToken: currentChatToken,
            isCurrentChat: token => generation === lifecycleGeneration && isCurrentChat(token),
            generate: generateWithConfiguredConnection,
            getSystemPrompt: (kind, fallback) => { const s = getSettings(); return kind === 'boundary-assessment' ? (s.boundarySystemPrompt || fallback) : (s.summarySystemPrompt || fallback); },
            onStatus: async status => {
                if (status.type === 'chapter-archived' || status.type === 'chapter-regeneration-complete') {
                    try { await syncArchivedMessageVisibility(status.id); }
                    catch (error) {
                        console.error('[ChapterBuilder] Could not hide summarized chapter messages.', error);
                        notify('Chapter summary is ready, but message hiding failed. Original messages remain available.', 'warning');
                    }
                }
                const root = document.getElementById('chapterbuilder-panel');
                const label = root?.querySelector('[data-queue-status]');
                if (label) label.textContent = status.type.replaceAll('-', ' ');
            },
        }),
    };
    return runtime;
}

globalThis.chapterBuilderGenerateInterceptor = async function(chat, contextSize, abort, type) {
    // Do not use the background-call guard here: generateRaw() uses ST's raw
    // generation pipeline, and a concurrent user generation must still have
    // archived context filtering applied.
    try {
        const context = getContext();
        const reconciled = reconcileState(getState(), context.chat);
        const state = reconciled.state;
        if (reconciled.changed) {
            await setState(state);
            scheduleAnchorSave();
        }
        const archived = state.chapters.filter(chapter => chapter.status === ARCHIVED);
        if (!archived.length) return;

        const lastTranscriptMessage = context.chat?.at(-1);
        const lastAnchor = lastTranscriptMessage?.extra?.chapterBuilderAnchor;
        const lastArchivedChapter = archived.find(chapter =>
            chapter.messageAnchors.some(ref => (typeof ref === 'string' ? ref : ref.id) === lastAnchor)
        );
        if (lastArchivedChapter && ['continue', 'regenerate', 'swipe'].includes(type)) {
            notify('That message belongs to an archived chapter. Start a new chapter before continuing, regenerating, or swiping it.', 'warning');
            abort(true);
            return;
        }

        const replacement = buildContextChat(chat, state, context.name2 || 'Assistant', getSettings().chapterSummaryScan !== false);
        chat.splice(0, chat.length, ...replacement);
    } catch (error) {
        console.error('[ChapterBuilder] Context replacement could not be verified; blocking generation to prevent archived-message leakage.', error);
        notify('Chapter context could not be verified. Generation was stopped to protect archived messages.', 'error');
        abort(true);
    }
};

export async function activate() {
    installRuntime();
    registerEvents();
    const context = getContext();
    const settings = getSettings();
    settings.enabled = true;
    context.saveSettingsDebounced();
    await mountPanel();
    await reconcileCurrentChat();
}

export function onDisable() {
    lifecycleGeneration++;
    unregisterEvents();
    if (anchorSaveTimer) clearTimeout(anchorSaveTimer);
    anchorSaveTimer = null;
    runtime?.queue.close();
    runtime = null;
}

export function onEnable() {
    installRuntime();
    registerEvents();
    reconcileCurrentChat().catch(error => console.error('[ChapterBuilder] Re-enable reconciliation failed.', error));
}

export async function onClean() {
    const context = getContext();
    if (context.chatMetadata) delete context.chatMetadata[STATE_KEY];
    for (const message of context.chat ?? []) {
        if (message?.extra && typeof message.extra === 'object') delete message.extra.chapterBuilderAnchor;
    }
    await context.saveChat();
    await context.saveMetadata();
}
