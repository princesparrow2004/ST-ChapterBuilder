export const STATE_KEY = 'stChapterBuilder';
export const STATE_VERSION = 1;
export const ACTIVE = 'active';
export const CLOSING = 'closing';
export const ARCHIVED = 'archived';

export function createId(prefix = 'cb') {
    const uuid = globalThis.crypto?.randomUUID?.();
    return `${prefix}_${uuid ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`}`;
}

export function fingerprintMessage(message = {}) {
    const text = String(message.mes ?? '');
    const identity = [
        message.is_user ? 'user' : message.is_system ? 'system' : 'assistant',
        String(message.name ?? ''),
        String(message.send_date ?? ''),
        String(text.length),
        text,
    ].join('\u241f');
    let hash = 2166136261;
    for (let i = 0; i < identity.length; i++) {
        hash ^= identity.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createEmptyState() {
    return {
        version: STATE_VERSION,
        activeChapterId: null,
        activeSceneId: null,
        chapters: [],
        scenes: [],
        updatedAt: Date.now(),
    };
}

export function normalizeState(input) {
    const state = input && typeof input === 'object' ? input : createEmptyState();
    if (!Array.isArray(state.chapters)) state.chapters = [];
    if (!Array.isArray(state.scenes)) state.scenes = [];
    state.version = STATE_VERSION;
    state.chapters = state.chapters.filter(x => x && typeof x.id === 'string' && Array.isArray(x.sceneIds) && Array.isArray(x.messageAnchors));
    state.scenes = state.scenes.filter(x => x && typeof x.id === 'string' && Array.isArray(x.messageAnchors));
    for (const chapter of state.chapters) {
        if (!['active', 'closing', 'archived'].includes(chapter.status)) chapter.status = 'active';
        if (typeof chapter.summary !== 'string') chapter.summary = '';
        if (typeof chapter.title !== 'string') chapter.title = 'Untitled chapter';
        if (!Array.isArray(chapter.charactersPresent)) chapter.charactersPresent = [];
        if (!Array.isArray(chapter.charactersMentioned)) chapter.charactersMentioned = [];
        if (!Array.isArray(chapter.presenceChanges)) chapter.presenceChanges = [];
        if (!Array.isArray(chapter.events)) chapter.events = [];
        if (!Array.isArray(chapter.unresolvedThreads)) chapter.unresolvedThreads = [];
        if (typeof chapter.location !== 'string') chapter.location = '';
        if (typeof chapter.storyTime !== 'string') chapter.storyTime = '';
    }
    for (const scene of state.scenes) {
        if (!['active', 'closed'].includes(scene.status)) scene.status = 'closed';
        if (typeof scene.summary !== 'string') scene.summary = '';
        if (typeof scene.title !== 'string') scene.title = 'Untitled scene';
        if (!Array.isArray(scene.charactersPresent)) scene.charactersPresent = [];
        if (!Array.isArray(scene.charactersMentioned)) scene.charactersMentioned = [];
        if (!Array.isArray(scene.presenceChanges)) scene.presenceChanges = [];
        if (!Array.isArray(scene.events)) scene.events = [];
        if (!Array.isArray(scene.unresolvedThreads)) scene.unresolvedThreads = [];
        if (typeof scene.location !== 'string') scene.location = '';
        if (typeof scene.storyTime !== 'string') scene.storyTime = '';
    }
    if (!state.chapters.some(x => x.id === state.activeChapterId && x.status === ACTIVE)) state.activeChapterId = null;
    if (!state.scenes.some(x => x.id === state.activeSceneId && x.status === ACTIVE)) state.activeSceneId = null;
    return state;
}

export function ensureMessageAnchors(chat, uuid = createId) {
    const seen = new Set();
    const records = new Map();
    let changed = false;
    for (let index = 0; index < (Array.isArray(chat) ? chat.length : 0); index++) {
        const message = chat[index];
        if (!message || typeof message !== 'object') continue;
        if (!message.extra || typeof message.extra !== 'object' || Array.isArray(message.extra)) {
            message.extra = {};
            changed = true;
        }
        let id = message.extra.chapterBuilderAnchor;
        if (typeof id !== 'string' || !id || seen.has(id)) {
            id = uuid('msg');
            message.extra.chapterBuilderAnchor = id;
            changed = true;
        }
        seen.add(id);
        records.set(id, { id, fingerprint: fingerprintMessage(message), index });
    }
    return { records, changed };
}

export function resolveAnchorRecords(chat) {
    const byId = new Map();
    const byFingerprint = new Map();
    for (let index = 0; index < (Array.isArray(chat) ? chat.length : 0); index++) {
        const message = chat[index];
        const id = message?.extra?.chapterBuilderAnchor;
        if (typeof id !== 'string' || !id) continue;
        const record = { id, fingerprint: fingerprintMessage(message), index, message };
        byId.set(id, record);
        const list = byFingerprint.get(record.fingerprint) ?? [];
        list.push(record);
        byFingerprint.set(record.fingerprint, list);
    }
    return { byId, byFingerprint };
}

export function resolveStoredAnchor(stored, index) {
    if (typeof stored === 'string') return { id: stored, fingerprint: null };
    if (!stored || typeof stored !== 'object' || typeof stored.id !== 'string') return null;
    return { id: stored.id, fingerprint: typeof stored.fingerprint === 'string' ? stored.fingerprint : null };
}

export function reconcileState(stateInput, chat) {
    const state = normalizeState(stateInput);
    let resolved = resolveAnchorRecords(chat);
    let changed = false;
    const changedAnchorIds = new Set();
    const changedSceneIds = new Set();
    const claimedFallbackMessages = new Set();

    // Recover a missing message.extra anchor only when its stored fingerprint
    // identifies exactly one transcript message. Ambiguous identical messages
    // are deliberately left unlinked rather than guessed.
    const storedRefs = state.scenes.flatMap(scene => scene.messageAnchors.map(item => resolveStoredAnchor(item)).filter(Boolean));
    for (const ref of storedRefs) {
        if (resolved.byId.has(ref.id) || !ref.fingerprint) continue;
        const candidates = (resolved.byFingerprint.get(ref.fingerprint) ?? [])
            .filter(record => !claimedFallbackMessages.has(record.index));
        if (candidates.length !== 1) continue;
        const candidate = candidates[0];
        candidate.message.extra ??= {};
        candidate.message.extra.chapterBuilderAnchor = ref.id;
        claimedFallbackMessages.add(candidate.index);
        changed = true;
        changedAnchorIds.add(ref.id);
        resolved = resolveAnchorRecords(chat);
    }

    const present = new Set(resolved.byId.keys());
    for (const scene of state.scenes) {
        const next = [];
        for (const item of scene.messageAnchors) {
            const ref = resolveStoredAnchor(item);
            if (!ref || !present.has(ref.id)) {
                if (ref?.id) changedAnchorIds.add(ref.id);
                changedSceneIds.add(scene.id);
                changed = true;
                continue;
            }
            const current = resolved.byId.get(ref.id);
            if (typeof item === 'object' && item.fingerprint !== current.fingerprint) {
                item.fingerprint = current.fingerprint;
                changedAnchorIds.add(ref.id);
                changedSceneIds.add(scene.id);
                changed = true;
            }
            next.push(typeof item === 'string' ? { id: ref.id, fingerprint: current.fingerprint } : item);
        }
        if (next.length !== scene.messageAnchors.length) changed = true;
        scene.messageAnchors = next;
    }

    const changedChapterIds = new Set();
    for (const chapter of state.chapters) {
        const next = [];
        const seen = new Set();
        for (const sceneId of chapter.sceneIds) {
            const scene = state.scenes.find(x => x.id === sceneId);
            if (!scene) continue;
            if (changedSceneIds.has(sceneId)) changedChapterIds.add(chapter.id);
            for (const item of scene.messageAnchors) {
                const ref = resolveStoredAnchor(item);
                if (!ref || seen.has(ref.id)) continue;
                seen.add(ref.id);
                next.push({ id: ref.id, fingerprint: resolved.byId.get(ref.id)?.fingerprint ?? ref.fingerprint });
            }
        }
        if (JSON.stringify(next) !== JSON.stringify(chapter.messageAnchors)) {
            chapter.messageAnchors = next;
            changed = true;
            changedChapterIds.add(chapter.id);
        }
    }
    if (state.activeSceneId && !state.scenes.some(x => x.id === state.activeSceneId && x.status === ACTIVE)) {
        state.activeSceneId = null;
        changed = true;
    }
    if (state.activeChapterId && !state.chapters.some(x => x.id === state.activeChapterId && x.status === ACTIVE)) {
        state.activeChapterId = null;
        changed = true;
    }
    return { state, changed, resolved, changedAnchorIds, changedChapterIds };
}

export function createChapter(state, title = '') {
    const chapter = {
        id: createId('chapter'),
        title: String(title || `Chapter ${state.chapters.length + 1}`),
        status: ACTIVE,
        sceneIds: [],
        messageAnchors: [],
        summary: '',
        charactersPresent: [],
        charactersMentioned: [],
        presenceChanges: [],
        location: '',
        storyTime: '',
        events: [],
        unresolvedThreads: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    state.chapters.push(chapter);
    state.activeChapterId = chapter.id;
    return chapter;
}

export function createScene(state, chapter, title = '') {
    if (!chapter || chapter.status !== ACTIVE) throw new Error('A scene must belong to an active chapter.');
    const scene = {
        id: createId('scene'),
        title: String(title || `Scene ${state.scenes.length + 1}`),
        chapterId: chapter.id,
        status: ACTIVE,
        messageAnchors: [],
        summary: '',
        charactersPresent: [],
        charactersMentioned: [],
        presenceChanges: [],
        location: '',
        storyTime: '',
        events: [],
        unresolvedThreads: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    state.scenes.push(scene);
    chapter.sceneIds.push(scene.id);
    state.activeSceneId = scene.id;
    return scene;
}

export function ensureActiveStructure(state) {
    let chapter = state.chapters.find(x => x.id === state.activeChapterId && x.status === ACTIVE);
    if (!chapter) chapter = createChapter(state);
    let scene = state.scenes.find(x => x.id === state.activeSceneId && x.status === ACTIVE && x.chapterId === chapter.id);
    if (!scene) scene = createScene(state, chapter);
    return { chapter, scene };
}

export function addMessageToActiveScene(state, anchorRecord) {
    if (!anchorRecord || typeof anchorRecord.id !== 'string') return false;
    const { chapter, scene } = ensureActiveStructure(state);
    const alreadyAssigned = state.scenes.some(item => item.messageAnchors.some(ref => resolveStoredAnchor(ref)?.id === anchorRecord.id));
    if (alreadyAssigned) {
        const existing = scene.messageAnchors.find(ref => resolveStoredAnchor(ref)?.id === anchorRecord.id);
        if (existing && typeof existing === 'object') existing.fingerprint = anchorRecord.fingerprint;
        return false;
    }
    const ref = { id: anchorRecord.id, fingerprint: anchorRecord.fingerprint };
    scene.messageAnchors.push(ref);
    chapter.messageAnchors.push({ ...ref });
    scene.updatedAt = chapter.updatedAt = Date.now();
    state.updatedAt = Date.now();
    return true;
}

export function detectBoundary(message, previousMessage) {
    const text = String(message?.mes ?? '').trim();
    if (!text || !previousMessage) return { scene: false, chapter: false, reason: '', confidence: 0 };
    const explicitScene = /(?:^|\n)\s*(?:[-*_]{3,}|\[\s*(?:new\s+)?scene\s*\]|#{1,3}\s*scene\s*break)\s*(?:\n|$)/i.test(text);
    const explicitChapter = /(?:^|\n)\s*(?:\[\s*(?:new\s+)?chapter\s*\]|#{1,3}\s*chapter\b)/i.test(text);
    if (explicitChapter) return { scene: true, chapter: true, reason: 'explicit chapter marker', confidence: 1 };
    if (explicitScene) return { scene: true, chapter: false, reason: 'explicit scene marker', confidence: 1 };
    const strongChapter = /\b(?:several\s+(?:days|weeks|months)\s+later|months?\s+passed|years?\s+later|the\s+following\s+(?:week|month|year))\b/i.test(text);
    if (strongChapter) return { scene: true, chapter: true, reason: 'major time transition', confidence: 0.9 };
    const transition = /\b(?:meanwhile|elsewhere|at\s+the\s+same\s+time|later\s+that\s+day|hours?\s+later|the\s+next\s+morning|the\s+following\s+day|back\s+at\s+the|across\s+town|in\s+another\s+part\s+of)\b/i;
    if (transition.test(text)) return { scene: true, chapter: false, reason: 'narrative transition cue', confidence: 0.72 };
    const weak = /\b(?:later|meanwhile|afterwards|some\s+time\s+passed)\b/i.test(text);
    if (weak) return { scene: false, chapter: false, reason: 'ambiguous transition cue', confidence: 0.35, needsAssessment: true };
    return { scene: false, chapter: false, reason: '', confidence: 0 };
}

export function closeScene(state, summary = '') {
    const scene = state.scenes.find(x => x.id === state.activeSceneId);
    if (!scene) return null;
    scene.status = 'closed';
    if (summary) scene.summary = summary;
    scene.updatedAt = Date.now();
    state.activeSceneId = null;
    return scene;
}

export function beginChapterClosing(state) {
    const chapter = state.chapters.find(x => x.id === state.activeChapterId);
    if (!chapter || chapter.status !== ACTIVE) return null;
    chapter.status = CLOSING;
    chapter.updatedAt = Date.now();
    state.activeChapterId = null;
    const activeScene = state.scenes.find(x => x.id === state.activeSceneId);
    if (activeScene) {
        activeScene.status = 'closed';
        state.activeSceneId = null;
    }
    return chapter;
}

export function archiveChapter(state, chapterId, summary) {
    const chapter = state.chapters.find(x => x.id === chapterId);
    if (!chapter || chapter.status !== CLOSING) throw new Error('Only a closing chapter can be archived.');
    const clean = String(summary ?? '').trim();
    if (!clean) throw new Error('A valid non-empty chapter summary is required before archiving.');
    chapter.summary = clean;
    chapter.status = ARCHIVED;
    chapter.updatedAt = Date.now();
    state.updatedAt = Date.now();
    return chapter;
}

export function failChapterClosing(state, chapterId) {
    const chapter = state.chapters.find(x => x.id === chapterId);
    if (!chapter || chapter.status !== CLOSING) return false;
    chapter.status = ACTIVE;
    state.activeChapterId = chapter.id;
    const lastScene = [...state.scenes].reverse().find(x => x.chapterId === chapter.id);
    if (lastScene) {
        lastScene.status = ACTIVE;
        state.activeSceneId = lastScene.id;
    }
    return true;
}

export function replaceArchivedSummary(state, chapterId, summary) {
    const chapter = state.chapters.find(x => x.id === chapterId);
    if (!chapter || chapter.status !== ARCHIVED) throw new Error('Only archived chapters can regenerate summaries.');
    const clean = String(summary ?? '').trim();
    if (!clean) throw new Error('A valid non-empty summary is required.');
    chapter.summary = clean;
    chapter.updatedAt = Date.now();
    state.updatedAt = Date.now();
    return chapter;
}

export function parseSummaryOutput(output) {
    const clean = String(output ?? '')
        .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
        .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, '')
        .trim();
    if (!clean) throw new Error('The summary response was empty.');
    let parsed;
    try {
        parsed = JSON.parse(clean);
    } catch {
        const match = clean.match(/\{[\s\S]*\}/);
        if (match) {
            try { parsed = JSON.parse(match[0]); } catch { /* validated below */ }
        }
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
        const title = parsed.title === undefined ? '' : parsed.title;
        if (typeof title !== 'string') throw new Error('Summary title must be a string.');
        if (!summary) throw new Error('Summary JSON is missing a non-empty summary field.');
        const arrayFields = ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'events', 'unresolvedThreads'];
        const result = { title: title.trim(), summary };
        for (const field of arrayFields) {
            if (parsed[field] !== undefined && (!Array.isArray(parsed[field]) || parsed[field].some(value => typeof value !== 'string'))) {
                throw new Error('Summary field "' + field + '" must be an array of strings.');
            }
            result[field] = (parsed[field] ?? []).map(value => value.trim()).filter(Boolean);
        }
        for (const field of ['location', 'storyTime']) {
            if (parsed[field] !== undefined && typeof parsed[field] !== 'string') {
                throw new Error('Summary field "' + field + '" must be a string.');
            }
            result[field] = (parsed[field] ?? '').trim();
        }
        return result;
    }
    if (/^\s*[\[{]/.test(clean)) throw new Error('The summary response was not valid JSON.');
    return {
        title: '',
        summary: clean,
        charactersPresent: [],
        charactersMentioned: [],
        presenceChanges: [],
        location: '',
        storyTime: '',
        events: [],
        unresolvedThreads: [],
    };
}

export function buildContextChat(chat, state, assistantName = 'Assistant') {
    const archived = state.chapters
        .filter(x => x.status === ARCHIVED)
        .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    if (!archived.length) return chat.slice();

    const byAnchor = new Map();
    for (const chapter of archived) {
        if (typeof chapter.summary !== 'string' || !chapter.summary.trim()) {
            throw new Error(`Archived chapter "${chapter.title}" has no valid replacement summary.`);
        }
        for (const item of chapter.messageAnchors) {
            const ref = resolveStoredAnchor(item);
            if (!ref) continue;
            const previous = byAnchor.get(ref.id);
            if (previous && previous.id !== chapter.id) {
                throw new Error(`Message anchor "${ref.id}" belongs to multiple archived chapters.`);
            }
            byAnchor.set(ref.id, chapter);
        }
    }

    const firstIndex = new Map();
    for (let i = 0; i < chat.length; i++) {
        const id = chat[i]?.extra?.chapterBuilderAnchor;
        const chapter = byAnchor.get(id);
        if (chapter && !firstIndex.has(chapter.id)) firstIndex.set(chapter.id, i);
    }

    // A prompt path can omit a transcript item (for example, the last item
    // during a swipe). Keep every archived summary represented regardless.
    const insertAt = new Map();
    for (const chapter of archived) {
        const index = firstIndex.get(chapter.id) ?? 0;
        const list = insertAt.get(index) ?? [];
        list.push(chapter);
        insertAt.set(index, list);
    }

    const result = [];
    for (let i = 0; i <= chat.length; i++) {
        for (const chapter of insertAt.get(i) ?? []) {
            const summaryText = `[Archived Chapter: ${chapter.title}]\n${chapter.summary}`;
            result.push({
                name: assistantName || 'Assistant',
                is_user: false,
                is_system: false,
                mes: summaryText,
                original_mes: summaryText,
                index: chat[i]?.index ?? i,
                extra: { chapterBuilderInjectedSummary: chapter.id, scan: true },
            });
        }
        if (i === chat.length) break;
        const message = chat[i];
        if (!byAnchor.has(message?.extra?.chapterBuilderAnchor)) result.push(message);
    }
    return result;
}
