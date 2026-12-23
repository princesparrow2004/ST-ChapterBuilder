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
        if (typeof chapter.summaryStale !== 'boolean') chapter.summaryStale = false;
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
        if (!Array.isArray(scene.subScenes)) {
            scene.subScenes = [{
                id: createId('subscene'),
                title: 'Sub-scene 1',
                messageAnchors: scene.messageAnchors.map(ref => typeof ref === 'string' ? { id: ref, fingerprint: null } : { ...ref }),
                summary: '',
                charactersPresent: [...scene.charactersPresent],
                charactersMentioned: [...scene.charactersMentioned],
                presenceChanges: [...scene.presenceChanges],
                presenceTransitions: [],
                events: [...scene.events],
                location: scene.location,
                storyTime: scene.storyTime,
                createdAt: scene.createdAt ?? Date.now(),
                updatedAt: scene.updatedAt ?? Date.now(),
            }];
        }
        scene.subScenes = scene.subScenes.filter(item => item && typeof item.id === 'string' && Array.isArray(item.messageAnchors));
        for (const subScene of scene.subScenes) {
            if (typeof subScene.title !== 'string') subScene.title = 'Untitled sub-scene';
            if (typeof subScene.summary !== 'string') subScene.summary = '';
            for (const field of ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'presenceTransitions', 'events']) {
                if (!Array.isArray(subScene[field])) subScene[field] = [];
            }
            for (const field of ['location', 'storyTime']) if (typeof subScene[field] !== 'string') subScene[field] = '';
        }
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

        const assignedSubSceneAnchors = new Set();
        for (const subScene of scene.subScenes ?? []) {
            const valid = [];
            for (const item of subScene.messageAnchors) {
                const ref = resolveStoredAnchor(item);
                if (!ref || !present.has(ref.id)) {
                    changed = true;
                    changedSceneIds.add(scene.id);
                    continue;
                }
                const current = resolved.byId.get(ref.id);
                if (typeof item === 'object' && item.fingerprint !== current.fingerprint) {
                    item.fingerprint = current.fingerprint;
                    changed = true;
                    changedSceneIds.add(scene.id);
                }
                if (assignedSubSceneAnchors.has(ref.id)) {
                    changed = true;
                    changedSceneIds.add(scene.id);
                    continue;
                }
                assignedSubSceneAnchors.add(ref.id);
                valid.push(typeof item === 'string' ? { id: ref.id, fingerprint: current.fingerprint } : item);
            }
            subScene.messageAnchors = valid;
        }
        const unassigned = scene.messageAnchors.filter(item => {
            const id = resolveStoredAnchor(item)?.id;
            return id && !assignedSubSceneAnchors.has(id);
        });
        if (unassigned.length) {
            if (!Array.isArray(scene.subScenes)) scene.subScenes = [];
            if (!scene.subScenes.length) scene.subScenes.push(createSubScene(scene, 'Sub-scene 1'));
            scene.subScenes[scene.subScenes.length - 1].messageAnchors.push(...unassigned.map(item => ({ ...item })));
            changed = true;
            changedSceneIds.add(scene.id);
        }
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
        subScenes: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    scene.subScenes.push(createSubScene(scene));
    state.scenes.push(scene);
    chapter.sceneIds.push(scene.id);
    state.activeSceneId = scene.id;
    return scene;
}

export function createSubScene(scene, title = '') {
    if (!scene || !Array.isArray(scene.subScenes)) throw new Error('A sub-scene must belong to a scene.');
    return {
        id: createId('subscene'),
        title: String(title || `Sub-scene ${scene.subScenes.length + 1}`),
        messageAnchors: [],
        summary: '',
        charactersPresent: scene.subScenes.length
            ? [...scene.subScenes[scene.subScenes.length - 1].charactersPresent]
            : [...(scene.charactersPresent ?? [])],
        charactersMentioned: [],
        presenceChanges: [],
        presenceTransitions: [],
        events: [],
        location: scene.location || '',
        storyTime: '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

export function splitSubSceneAtAnchor(state, sceneId, anchorId, title = '') {
    const scene = state.scenes.find(item => item.id === sceneId);
    if (!scene) throw new Error('Scene not found.');
    if (!Array.isArray(scene.subScenes) || !scene.subScenes.length) {
        scene.subScenes = [createSubScene(scene, 'Sub-scene 1')];
    }
    const sourceIndex = scene.subScenes.findIndex(item =>
        item.messageAnchors.some(ref => resolveStoredAnchor(ref)?.id === anchorId));
    if (sourceIndex < 0) throw new Error('The split anchor does not belong to this scene.');
    const source = scene.subScenes[sourceIndex];
    const anchorIndex = source.messageAnchors.findIndex(ref => resolveStoredAnchor(ref)?.id === anchorId);
    if (anchorIndex <= 0) throw new Error('A sub-scene split needs at least one earlier message.');
    const moved = source.messageAnchors.splice(anchorIndex);
    const movedIds = new Set(moved.map(ref => resolveStoredAnchor(ref)?.id));
    const movedTransitions = (source.presenceTransitions ?? []).filter(item => movedIds.has(item.anchorId));
    source.presenceTransitions = (source.presenceTransitions ?? []).filter(item => !movedIds.has(item.anchorId));
    const next = createSubScene(scene, title);
    next.messageAnchors = moved;
    next.presenceTransitions = movedTransitions;
    const previousPresence = new Set(source.charactersPresent);
    for (const item of [...movedTransitions].reverse()) {
        if (item.action === 'enters') previousPresence.delete(item.character);
        else if (item.action === 'leaves') previousPresence.add(item.character);
    }
    source.charactersPresent = [...previousPresence];
    const nextPresence = new Set(previousPresence);
    for (const item of movedTransitions) {
        if (item.action === 'enters') nextPresence.add(item.character);
        else if (item.action === 'leaves') nextPresence.delete(item.character);
    }
    next.charactersPresent = [...nextPresence];
    next.location = source.location;
    next.storyTime = source.storyTime;
    source.updatedAt = next.updatedAt = Date.now();
    scene.subScenes.splice(sourceIndex + 1, 0, next);
    scene.summary = '';
    scene.updatedAt = state.updatedAt = Date.now();
    const chapter = state.chapters.find(item => item.id === scene.chapterId);
    if (chapter?.status === ARCHIVED) touchChapterSummary(chapter);
    return next;
}

export function recordCharacterPresenceTransition(state, sceneId, subSceneId, character, action, anchorId) {
    const scene = state.scenes.find(item => item.id === sceneId);
    const subScene = scene?.subScenes?.find(item => item.id === subSceneId);
    const name = String(character ?? '').trim();
    if (!subScene || !name) throw new Error('A valid sub-scene and character are required.');
    if (!['enters', 'leaves'].includes(action)) throw new Error('Presence action must be enters or leaves.');
    const present = new Set(subScene.charactersPresent);
    if (action === 'enters') present.add(name);
    else present.delete(name);
    subScene.charactersPresent = [...present];
    const event = { character: name, action, anchorId: String(anchorId ?? '') || null, at: Date.now() };
    subScene.presenceTransitions ??= [];
    subScene.presenceTransitions.push(event);
    subScene.updatedAt = scene.updatedAt = state.updatedAt = Date.now();
    return event;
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
    if (!Array.isArray(scene.subScenes)) scene.subScenes = [createSubScene(scene, 'Sub-scene 1')];
    if (!scene.subScenes.length) scene.subScenes.push(createSubScene(scene, 'Sub-scene 1'));
    scene.subScenes[scene.subScenes.length - 1].messageAnchors.push({ ...ref });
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
    if (transition.test(text)) return { scene: true, chapter: false, subScene: false, reason: 'narrative transition cue', confidence: 0.72 };
    const weak = /\b(?:later|meanwhile|afterwards|some\s+time\s+passed)\b/i.test(text);
    const presenceOrTaskCue = /\b(?:enters?|arrives?|joins?|leaves?|exits?|departs?|returns?|comes\s+back|moves?\s+to|travels?\s+to|heads?\s+to|reaches?|finishes?|completes?|accomplishes?|begins?|starts?|sets\s+out|new\s+objective|next\s+task|turns\s+to)\b/i.test(text);
    if (weak || presenceOrTaskCue) return { scene: false, chapter: false, subScene: false, reason: weak ? 'ambiguous transition cue' : 'possible task or character-presence transition', confidence: weak ? 0.35 : 0.25, needsAssessment: true };
    return { scene: false, chapter: false, subScene: false, reason: '', confidence: 0 };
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

export function buildContextChat(chat, state, assistantName = 'Assistant', chapterSummaryScan = true) {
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
                extra: { chapterBuilderInjectedSummary: chapter.id, scan: chapterSummaryScan !== false },
            });
        }
        if (i === chat.length) break;
        const message = chat[i];
        if (!byAnchor.has(message?.extra?.chapterBuilderAnchor)) result.push(message);
    }
    return result;
}


// Manual organization operations. They change anchor membership only; source
// transcript text remains in SillyTavern and is never copied into metadata.
function requireChapter(state, id) {
    const chapter = state.chapters.find(item => item.id === id);
    if (!chapter) throw new Error('Chapter not found.');
    return chapter;
}
function requireScene(state, id) {
    const scene = state.scenes.find(item => item.id === id);
    if (!scene) throw new Error('Scene not found.');
    return scene;
}
function rebuildChapterAnchors(state, chapter) {
    const refs = [];
    const seen = new Set();
    for (const sceneId of chapter.sceneIds) {
        const scene = state.scenes.find(item => item.id === sceneId);
        for (const item of scene?.messageAnchors ?? []) {
            const ref = resolveStoredAnchor(item);
            if (ref && !seen.has(ref.id)) { seen.add(ref.id); refs.push({ ...ref }); }
        }
    }
    chapter.messageAnchors = refs;
    chapter.updatedAt = Date.now();
    state.updatedAt = Date.now();
}
function touchChapterSummary(chapter) {
    // Keep a previous valid archived summary in place until background
    // regeneration commits a replacement.
    chapter.summaryStale = true;
    chapter.updatedAt = Date.now();
}
export function renameChapter(state, chapterId, title) {
    const chapter = requireChapter(state, chapterId);
    const clean = String(title ?? '').trim();
    if (!clean) throw new Error('A chapter title is required.');
    chapter.title = clean;
    chapter.updatedAt = state.updatedAt = Date.now();
    return chapter;
}
export function renameScene(state, sceneId, title) {
    const scene = requireScene(state, sceneId);
    const clean = String(title ?? '').trim();
    if (!clean) throw new Error('A scene title is required.');
    scene.title = clean;
    scene.updatedAt = state.updatedAt = Date.now();
    return scene;
}
export function editChapterSummary(state, chapterId, summary) {
    const chapter = requireChapter(state, chapterId);
    const clean = String(summary ?? '').trim();
    if (!clean) throw new Error('A chapter summary cannot be empty.');
    chapter.summary = clean;
    chapter.summaryStale = false;
    chapter.updatedAt = state.updatedAt = Date.now();
    return chapter;
}
export function editSceneSummary(state, sceneId, summary) {
    const scene = requireScene(state, sceneId);
    const clean = String(summary ?? '').trim();
    if (!clean) throw new Error('A scene summary cannot be empty.');
    scene.summary = clean;
    const chapter = state.chapters.find(item => item.id === scene.chapterId);
    if (chapter?.status === ARCHIVED) touchChapterSummary(chapter);
    scene.updatedAt = state.updatedAt = Date.now();
    return scene;
}
export function reassignScene(state, sceneId, targetChapterId) {
    const scene = requireScene(state, sceneId);
    const source = requireChapter(state, scene.chapterId);
    const target = requireChapter(state, targetChapterId);
    if (source.id === target.id) return scene;
    if (source.status === CLOSING || target.status === CLOSING) throw new Error('Scenes cannot be reassigned while a chapter is closing.');
    if (source.status !== target.status) throw new Error('Reassignment must stay within the same context lifecycle state (active or archived).');
    if (source.sceneIds.length <= 1) throw new Error('A chapter must retain at least one scene; merge chapters instead of moving its only scene.');
    if (scene.status === ACTIVE && state.scenes.some(item => item.id !== scene.id && item.chapterId === target.id && item.status === ACTIVE)) throw new Error('The destination chapter already has an active scene.');
    if (target.sceneIds.includes(scene.id)) throw new Error('The target chapter already contains this scene.');
    source.sceneIds = source.sceneIds.filter(id => id !== scene.id);
    target.sceneIds.push(scene.id);
    scene.chapterId = target.id;
    rebuildChapterAnchors(state, source);
    rebuildChapterAnchors(state, target);
    if (source.status === ARCHIVED) { touchChapterSummary(source); touchChapterSummary(target); }
    if (state.activeSceneId === scene.id) state.activeChapterId = target.id;
    return scene;
}
export function splitSceneAtAnchor(state, sceneId, firstAnchorOfNewScene, title = '') {
    const scene = requireScene(state, sceneId);
    const chapter = requireChapter(state, scene.chapterId);
    if (chapter.status === CLOSING) throw new Error('A scene cannot be split while its chapter is closing.');
    const index = scene.messageAnchors.findIndex(item => resolveStoredAnchor(item)?.id === firstAnchorOfNewScene);
    if (index <= 0) throw new Error('Choose a message after the first message to start the new scene.');
    const moved = scene.messageAnchors.splice(index);
    const movedIds = new Set(moved.map(item => resolveStoredAnchor(item)?.id));
    const movedSubScenes = [];
    for (const subScene of scene.subScenes ?? []) {
        const remaining = [];
        const transferred = [];
        for (const ref of subScene.messageAnchors) {
            (movedIds.has(resolveStoredAnchor(ref)?.id) ? transferred : remaining).push(ref);
        }
        subScene.messageAnchors = remaining;
        if (transferred.length) {
            const transferredTransitions = (subScene.presenceTransitions ?? []).filter(item => movedIds.has(item.anchorId));
            subScene.presenceTransitions = (subScene.presenceTransitions ?? []).filter(item => !movedIds.has(item.anchorId));
            movedSubScenes.push({ ...subScene, id: createId('subscene'), messageAnchors: transferred, presenceTransitions: transferredTransitions });
        }
    }
    const next = {
        ...scene,
        id: createId('scene'),
        title: String(title || `Scene ${state.scenes.length + 1}`),
        status: scene.status,
        messageAnchors: moved,
        subScenes: movedSubScenes.length ? movedSubScenes : [createSubScene({ subScenes: [] }, 'Sub-scene 1')],
        summary: '',
        charactersPresent: [], charactersMentioned: [], presenceChanges: [],
        location: '', storyTime: '', events: [], unresolvedThreads: [],
        createdAt: Date.now(), updatedAt: Date.now(),
    };
    scene.summary = '';
    scene.updatedAt = Date.now();
    const position = chapter.sceneIds.indexOf(scene.id);
    chapter.sceneIds.splice(position + 1, 0, next.id);
    state.scenes.push(next);
    rebuildChapterAnchors(state, chapter);
    if (state.activeSceneId === scene.id) { scene.status = 'closed'; next.status = ACTIVE; state.activeSceneId = next.id; }
    if (chapter.status === ARCHIVED) touchChapterSummary(chapter);
    return next;
}
export function mergeScenes(state, sourceSceneId, targetSceneId) {
    if (sourceSceneId === targetSceneId) throw new Error('Choose two different scenes.');
    const source = requireScene(state, sourceSceneId);
    const target = requireScene(state, targetSceneId);
    if (source.chapterId !== target.chapterId) throw new Error('Scenes can only be merged within the same chapter.');
    const chapter = requireChapter(state, target.chapterId);
    if (chapter.status === CLOSING) throw new Error('Scenes cannot be merged while the chapter is closing.');
    const order = chapter.sceneIds;
    const targetIndex = order.indexOf(target.id);
    const sourceIndex = order.indexOf(source.id);
    const earlier = targetIndex <= sourceIndex ? target : source;
    const later = earlier === target ? source : target;
    earlier.messageAnchors.push(...later.messageAnchors);
    earlier.subScenes = [...(earlier.subScenes ?? []), ...(later.subScenes ?? [])];
    if (source.status === ACTIVE || target.status === ACTIVE) earlier.status = ACTIVE;
    else earlier.status = 'closed';
    earlier.summary = '';
    earlier.updatedAt = Date.now();
    chapter.sceneIds = order.filter(id => id !== later.id);
    state.scenes = state.scenes.filter(item => item.id !== later.id);
    if (state.activeSceneId === later.id || state.activeSceneId === earlier.id) state.activeSceneId = earlier.status === ACTIVE ? earlier.id : null;
    rebuildChapterAnchors(state, chapter);
    if (chapter.status === ARCHIVED) touchChapterSummary(chapter);
    return earlier;
}
export function splitChapterBeforeScene(state, chapterId, firstSceneOfNewChapter, title = '') {
    const chapter = requireChapter(state, chapterId);
    if (chapter.status !== ARCHIVED) throw new Error('Only archived chapters can be split safely. Archive the chapter first.');
    const index = chapter.sceneIds.indexOf(firstSceneOfNewChapter);
    if (index <= 0) throw new Error('Choose a scene after the first scene to start the new chapter.');
    const movedIds = chapter.sceneIds.splice(index);
    const next = {
        ...chapter,
        id: createId('chapter'),
        title: String(title || `Chapter ${state.chapters.length + 1}`),
        sceneIds: movedIds,
        messageAnchors: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    for (const sceneId of movedIds) {
        const scene = requireScene(state, sceneId);
        scene.chapterId = next.id;
    }
    state.chapters.splice(state.chapters.indexOf(chapter) + 1, 0, next);
    rebuildChapterAnchors(state, chapter);
    rebuildChapterAnchors(state, next);
    if (chapter.status === ARCHIVED) {
        // Retain the old valid summary as a temporary fallback in both
        // archived replacements until each chapter is regenerated.
        touchChapterSummary(chapter);
        touchChapterSummary(next);
    }
    if (movedIds.includes(state.activeSceneId)) state.activeChapterId = next.id;
    return next;
}
export function mergeChapters(state, sourceChapterId, targetChapterId) {
    if (sourceChapterId === targetChapterId) throw new Error('Choose two different chapters.');
    const source = requireChapter(state, sourceChapterId);
    const target = requireChapter(state, targetChapterId);
    if (source.status !== ARCHIVED || target.status !== ARCHIVED) {
        throw new Error('Only archived chapters can be merged safely.');
    }
    const targetIndex = state.chapters.indexOf(target);
    const sourceIndex = state.chapters.indexOf(source);
    const earlier = targetIndex <= sourceIndex ? target : source;
    const later = earlier === target ? source : target;
    for (const sceneId of later.sceneIds) {
        const scene = requireScene(state, sceneId);
        scene.chapterId = earlier.id;
    }
    earlier.sceneIds.push(...later.sceneIds);
    earlier.messageAnchors.push(...later.messageAnchors);
    earlier.summary = [earlier.summary, later.summary].filter(Boolean).join('\n\n');
    touchChapterSummary(earlier);
    state.chapters = state.chapters.filter(item => item.id !== later.id);
    state.updatedAt = Date.now();
    return earlier;
}


export function deleteSceneSummary(state, sceneId) {
    const scene = requireScene(state, sceneId);
    scene.summary = '';
    scene.updatedAt = state.updatedAt = Date.now();
    const chapter = state.chapters.find(item => item.id === scene.chapterId);
    if (chapter?.status === ARCHIVED) touchChapterSummary(chapter);
    return scene;
}

export function deleteChapterSummary(state, chapterId) {
    const chapter = requireChapter(state, chapterId);
    if (chapter.status === ARCHIVED) {
        throw new Error('Cannot delete the only valid AI-context replacement for an archived chapter. Regenerate or replace it first.');
    }
    chapter.summary = '';
    chapter.summaryStale = false;
    chapter.updatedAt = state.updatedAt = Date.now();
    return chapter;
}

export function deleteScene(state, sceneId) {
    const scene = requireScene(state, sceneId);
    const chapter = state.chapters.find(item => item.id === scene.chapterId);
    if (chapter?.status === ARCHIVED) {
        throw new Error('Cannot delete a scene from an archived chapter. Delete the chapter to restore its messages, or regenerate the chapter summary after reorganizing it.');
    }
    state.scenes = state.scenes.filter(item => item.id !== sceneId);
    if (chapter) {
        chapter.sceneIds = chapter.sceneIds.filter(id => id !== sceneId);
        chapter.messageAnchors = chapter.sceneIds.flatMap(id => state.scenes.find(item => item.id === id)?.messageAnchors ?? []);
        chapter.summary = '';
        chapter.summaryStale = false;
        chapter.updatedAt = Date.now();
    }
    if (state.activeSceneId === sceneId) {
        const next = chapter?.sceneIds.map(id => state.scenes.find(item => item.id === id)).find(item => item?.status === ACTIVE);
        state.activeSceneId = next?.id ?? null;
    }
    state.updatedAt = Date.now();
    return scene;
}

export function deleteChapter(state, chapterId) {
    const chapter = requireChapter(state, chapterId);
    const removedSceneIds = new Set(chapter.sceneIds);
    state.scenes = state.scenes.filter(scene => !removedSceneIds.has(scene.id));
    state.chapters = state.chapters.filter(item => item.id !== chapterId);
    if (state.activeChapterId === chapterId) state.activeChapterId = null;
    if (state.activeSceneId && removedSceneIds.has(state.activeSceneId)) state.activeSceneId = null;
    state.updatedAt = Date.now();
    return chapter;
}
