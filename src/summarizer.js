import { ARCHIVED, CLOSING, fingerprintMessage, parseSummaryOutput, resolveStoredAnchor } from './core.js';

const SYSTEM_PROMPT = 'You are a strict continuity editor for interactive fiction. Summarize only facts directly supported by the supplied source. The requested unit is one sub-scene, not the entire chapter or story. charactersPresent means characters physically co-located and participating in this specific sub-scene at some point; it does NOT mean every character named in the transcript. Never list someone who is deceased in the current timeline, only remembered, discussed, written about, heard remotely, referenced in backstory, or present only in a different scene. Such people belong in charactersMentioned, not charactersPresent. Do not infer presence from a name appearing in dialogue. If uncertain, omit the person from charactersPresent. Preserve chronology, location/time, decisions, events, and unresolved threads. Never invent missing details. Return JSON with string fields title, summary, location, and storyTime; and string-array fields charactersPresent, charactersMentioned, presenceChanges, events, and unresolvedThreads. Use empty strings/arrays when unknown.';

export function createSummarizer({
    getContext,
    getState,
    setState,
    queue,
    getChatToken = () => null,
    isCurrentChat = () => true,
    onStatus = () => {},
    onBeforeRequest = () => null,
    onAfterRequest = () => {},
    generate = (kind, prompt, systemPrompt) => getContext().generateRaw({ systemPrompt, prompt }),
    getSystemPrompt = (kind, fallback) => fallback,
}) {
    let internalCallDepth = 0;

    async function withInternalCallGuard(task) {
        internalCallDepth++;
        try {
            return await task();
        } finally {
            internalCallDepth = Math.max(0, internalCallDepth - 1);
        }
    }

    function isInternalCall() {
        return internalCallDepth > 0;
    }


    async function runGeneration(kind, prompt, systemPrompt) {
        systemPrompt = getSystemPrompt(kind, systemPrompt);
        const ticket = onBeforeRequest({ kind, prompt, systemPrompt });
        try {
            const result = await generate(kind, prompt, systemPrompt);
            onAfterRequest(ticket, result);
            return result;
        } catch (error) {
            onAfterRequest(ticket, null);
            throw error;
        }
    }
    async function generateSummary(prompt, chatToken, systemPrompt = SYSTEM_PROMPT) {
        return withInternalCallGuard(async () => {
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed before the internal summary call.');
            const result = await runGeneration('summary', prompt, systemPrompt);
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed while the internal summary call was running.');
            const text = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
            return parseSummaryOutput(text);
        });
    }

    async function summarizeAnchors(anchorRefs, label, chatToken) {
        return withInternalCallGuard(async () => {
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed before summary source retrieval.');
            const context = getContext();
            const messagesById = new Map();
            for (const message of context.chat) {
                const id = message?.extra?.chapterBuilderAnchor;
                if (typeof id === 'string') messagesById.set(id, message);
            }

            // Source text is read from the live SillyTavern transcript by stable
            // anchors. It is never copied into extension metadata.
            const source = [];
            const snapshots = [];
            for (const item of anchorRefs) {
                const ref = resolveStoredAnchor(item);
                const message = ref ? messagesById.get(ref.id) : null;
                if (!message) throw new Error(`A source message anchor could not be resolved: ${ref?.id ?? 'invalid anchor'}`);
                snapshots.push({ id: ref.id, fingerprint: fingerprintMessage(message) });
                source.push({
                    role: message.is_user ? 'User' : message.is_system ? 'System' : (message.name || 'Character'),
                    text: String(message.mes ?? ''),
                });
            }
            if (!source.length) throw new Error('No source messages could be resolved from the current SillyTavern transcript.');
            const transcript = source.map((message, index) => `[${index + 1}] ${message.role}: ${message.text}`).join('\n\n');
            const prompt = `Create a continuity summary for ${label}. This is a narrowly scoped sub-scene summary, not a whole-story character roster.\n\nPRESENCE RULES: charactersPresent must contain only people physically present at this specific location during these source messages. A name appearing in dialogue, narration, memories, letters, reports, dreams, or backstory is not evidence of physical presence. Anyone identified as dead/deceased/killed in the current timeline must not be listed as present. Put absent, deceased, historical, or remotely communicating people in charactersMentioned. Never promote a mentioned character into charactersPresent. When evidence is ambiguous, omit them. Preserve actual entrances and exits in chronological order.\n\nSOURCE TRANSCRIPT (chronological):\n${transcript}\n\nReturn JSON only with keys title, summary, charactersPresent, charactersMentioned, presenceChanges, location, storyTime, events, and unresolvedThreads.`;
            const result = await runGeneration('summary', prompt, SYSTEM_PROMPT);
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed while summary generation was running.');
            const latestMessages = new Map(getContext().chat.map(message => [message?.extra?.chapterBuilderAnchor, message]));
            for (const snapshot of snapshots) {
                const latestMessage = latestMessages.get(snapshot.id);
                if (!latestMessage || fingerprintMessage(latestMessage) !== snapshot.fingerprint) {
                    throw new Error('A source message changed during summary generation; the previous summary was retained.');
                }
            }
            const text = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
            return parseSummaryOutput(text);
        });
    }

    async function summarizeScene(sceneId) {
        const chatToken = getChatToken();
        return queue.enqueue(async () => {
            if (!isCurrentChat(chatToken)) return null;
            const state = getState();
            const scene = state.scenes.find(x => x.id === sceneId);
            if (!scene || !scene.messageAnchors.length) return null;
            onStatus({ type: 'scene-summary-start', id: sceneId });
            const sceneAnchors = [...scene.messageAnchors];
            const subSceneSnapshots = (scene.subScenes ?? []).map(item => ({
                id: item.id,
                title: item.title,
                anchors: [...item.messageAnchors],
                presenceTransitions: structuredClone(item.presenceTransitions ?? []),
            }));
            const subSceneResults = [];
            for (const sub of subSceneSnapshots) {
                if (!sub.anchors.length) continue;
                const result = await summarizeAnchors(sub.anchors, `sub-scene "${sub.title}" within scene "${scene.title}"`, chatToken);
                subSceneResults.push({ ...sub, result });
            }
            const latest = getState();
            const target = latest.scenes.find(x => x.id === sceneId);
            if (!target) return null;
            const currentSceneAnchors = target.messageAnchors.map(ref => resolveStoredAnchor(ref)?.id);
            const expectedSceneAnchors = sceneAnchors.map(ref => resolveStoredAnchor(ref)?.id);
            if (JSON.stringify(currentSceneAnchors) !== JSON.stringify(expectedSceneAnchors)) throw new Error('Scene membership changed during summary generation; the result was discarded.');
            for (const snapshot of subSceneSnapshots) {
                const current = target.subScenes?.find(item => item.id === snapshot.id);
                const currentIds = current?.messageAnchors.map(ref => resolveStoredAnchor(ref)?.id) ?? [];
                const expectedIds = snapshot.anchors.map(ref => resolveStoredAnchor(ref)?.id);
                if (!current || JSON.stringify(currentIds) !== JSON.stringify(expectedIds)) throw new Error('Sub-scene membership changed during summary generation; the result was discarded.');
            }
            for (const item of subSceneResults) {
                const sub = target.subScenes.find(value => value.id === item.id);
                sub.summary = item.result.summary;
                if (item.result.title) sub.title = item.result.title;
                for (const field of ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'events', 'location', 'storyTime']) {
                    if (field === 'charactersPresent' && (sub.presenceTransitions?.length ?? 0) > 0) continue;
                    sub[field] = item.result[field] ?? (Array.isArray(sub[field]) ? [] : '');
                }
                sub.updatedAt = Date.now();
            }
            const rollup = subSceneResults.map((item, index) => [
                `## ${index + 1}. ${item.title}`,
                `Summary: ${item.result.summary}`,
                `Present characters: ${(target.subScenes.find(sub => sub.id === item.id)?.charactersPresent ?? item.result.charactersPresent).join(', ') || 'unknown'}`,
                `Anchored presence transitions: ${item.presenceTransitions.map(change => `${change.character} ${change.action} at ${change.anchorId ?? 'unknown anchor'}`).join('; ') || 'none recorded'}`,
                `Mentioned characters: ${item.result.charactersMentioned.join(', ') || 'unknown'}`,
                `Presence changes: ${item.result.presenceChanges.join('; ') || 'none recorded'}`,
                `Location: ${item.result.location || 'unknown'}`,
                `Story time: ${item.result.storyTime || 'unknown'}`,
                `Events: ${item.result.events.join('; ') || 'none recorded'}`,
                `Unresolved threads: ${item.result.unresolvedThreads.join('; ') || 'none recorded'}`,
            ].join('\\n')).join('\\n\\n');
            const result = subSceneResults.length
                ? await generateSummary(`Create a concise parent scene rollup from these ordered sub-scene summaries. Preserve the sequence of entrances/exits and who was present in each sub-scene. Do not flatten away presence changes or attribute events to absent characters.\\n\\n${rollup}\\n\\nReturn JSON only with keys title, summary, charactersPresent, charactersMentioned, presenceChanges, location, storyTime, events, and unresolvedThreads.`, chatToken)
                : await summarizeAnchors(sceneAnchors, `scene "${scene.title}"`, chatToken);
            if (!isCurrentChat(chatToken)) return null;
            target.summary = result.summary;
            if (result.title) target.title = result.title;
            for (const field of ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'events', 'unresolvedThreads', 'location', 'storyTime']) target[field] = result[field] ?? (Array.isArray(target[field]) ? [] : '');
            target.updatedAt = Date.now();
            await setState(latest);
            onStatus({ type: 'scene-summary-complete', id: sceneId });
            return result;
        }, { key: `scene:${sceneId}` });
    }

    async function summarizeChapter(chapterId, { archivedRegeneration = false, allowActive = false } = {}) {
        const chatToken = getChatToken();
        return queue.enqueue(async () => {
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed before chapter summary work began.');
            let state = getState();
            let chapter = state.chapters.find(x => x.id === chapterId);
            if (!chapter) throw new Error('Chapter not found.');
            if (archivedRegeneration && chapter.status !== ARCHIVED) throw new Error('Only archived chapters can be regenerated.');
            if (!archivedRegeneration && !allowActive && chapter.status !== CLOSING) throw new Error('Chapter must be closing before its first archive.');
            if (allowActive && chapter.status !== 'active') throw new Error('Manual summary generation without archiving is only available for the active chapter.');
            const anchors = [...chapter.messageAnchors];
            if (!anchors.length) throw new Error('The chapter has no source message anchors.');
            onStatus({ type: archivedRegeneration ? 'chapter-regeneration-start' : 'chapter-summary-start', id: chapterId });

            let result;
            if (archivedRegeneration) {
                // Regeneration deliberately re-reads the original transcript
                // by stable anchors; it never reopens the archived chapter.
                result = await summarizeAnchors(anchors, `chapter "${chapter.title}"`, chatToken);
            } else {
                // Initial chapter rollups are composed from scene summaries.
                const sceneSummaries = [];
                for (const sceneId of chapter.sceneIds) {
                    if (!isCurrentChat(chatToken)) throw new Error('Chat changed during chapter rollup.');
                    state = getState();
                    chapter = state.chapters.find(x => x.id === chapterId);
                    const scene = state.scenes.find(x => x.id === sceneId);
                    if (!scene) continue;
                    let summary = scene.summary;
                    if (!summary) {
                        if (!scene.messageAnchors.length) continue;
                        const sceneResult = await summarizeAnchors(scene.messageAnchors, `scene "${scene.title}"`, chatToken);
                        const latest = getState();
                        const latestScene = latest.scenes.find(x => x.id === sceneId);
                        if (latestScene) {
                            latestScene.summary = sceneResult.summary;
                            if (sceneResult.title) latestScene.title = sceneResult.title;
                            for (const field of ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'events', 'unresolvedThreads', 'location', 'storyTime']) latestScene[field] = sceneResult[field] ?? (Array.isArray(latestScene[field]) ? [] : '');
                            latestScene.updatedAt = Date.now();
                            await setState(latest);
                        }
                        summary = sceneResult.summary;
                    }
                    sceneSummaries.push([
                        `## ${scene.title}`,
                        `Summary: ${summary}`,
                        `Present characters: ${(scene.charactersPresent ?? []).join(', ') || 'unknown'}`,
                        `Mentioned characters: ${(scene.charactersMentioned ?? []).join(', ') || 'unknown'}`,
                        `Presence changes: ${(scene.presenceChanges ?? []).join('; ') || 'unknown'}`,
                        `Location: ${scene.location || 'unknown'}`,
                        `Story time: ${scene.storyTime || 'unknown'}`,
                        `Events: ${(scene.events ?? []).join('; ') || 'none recorded'}`,
                        `Unresolved threads: ${(scene.unresolvedThreads ?? []).join('; ') || 'none recorded'}`,
                    ].join('\n'));
                }
                if (!sceneSummaries.length) throw new Error('The chapter has no usable scene summaries.');
                const prompt = `Create a compact chapter rollup from these scene summaries. Preserve essential continuity, character relationships and current presence, major events and decisions, unresolved threads, and the latest known state. Do not invent details. Keep it concise but sufficient for future roleplay.\n\n${sceneSummaries.join('\n\n')}\n\nReturn JSON only with keys title, summary, charactersPresent, charactersMentioned, presenceChanges, location, storyTime, events, and unresolvedThreads.`;
                result = await generateSummary(prompt, chatToken);
            }

            if (!isCurrentChat(chatToken)) return null;
            const latest = getState();
            const target = latest.chapters.find(x => x.id === chapterId);
            if (!target) return null;
            if (archivedRegeneration && target.status !== ARCHIVED) throw new Error('Chapter state changed during regeneration.');
            if (!archivedRegeneration && !allowActive && target.status !== CLOSING) throw new Error('Chapter state changed before archive commit.');
            if (allowActive && target.status !== 'active') throw new Error('Active chapter state changed before summary commit.');
            const currentChapterAnchors = target.messageAnchors.map(ref => resolveStoredAnchor(ref)?.id);
            const expectedChapterAnchors = anchors.map(ref => resolveStoredAnchor(ref)?.id);
            if (JSON.stringify(currentChapterAnchors) !== JSON.stringify(expectedChapterAnchors)) throw new Error('Chapter source membership changed during summary generation; the previous summary was retained.');
            target.summary = result.summary;
            target.summaryStale = false;
            if (result.title) target.title = result.title;
            for (const field of ['charactersPresent', 'charactersMentioned', 'presenceChanges', 'events', 'unresolvedThreads', 'location', 'storyTime']) target[field] = result[field] ?? (Array.isArray(target[field]) ? [] : '');
            target.updatedAt = Date.now();
            if (!archivedRegeneration && !allowActive) target.status = ARCHIVED;
            await setState(latest);
            onStatus({ type: archivedRegeneration ? 'chapter-regeneration-complete' : 'chapter-archived', id: chapterId });
            return result;
        }, { key: `chapter:${chapterId}` });
    }

    async function assessBoundary(message, previousMessage, chatToken = getChatToken(), scenarioHints = '') {
        return withInternalCallGuard(async () => {
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed before boundary assessment.');
            const prompt = [
                'Classify the current message against the recent prior context in an ongoing fictional chat. Assess every message independently; do not require a keyword cue.',
                'Return JSON only: {"scene": boolean, "chapter": boolean, "subScene": boolean, "presenceChanges": [{"character": string, "action": "enters"|"leaves"}], "reason": string, "confidence": number}.',
                'A chapter boundary must also be a scene boundary. Create a top-level scene boundary when the physical location changes, the current task/objective is completed, or a clearly separate task/sequence begins. Ordinary movement within one location or steps within the same objective are not automatically new scenes. A subScene boundary is required when a character physically enters or leaves the current shared location, even if the task remains the same. Return one presenceChanges item for each actual entrance/departure. A character merely mentioned, remembered, discussed, named in a letter, heard remotely, described in backstory, or stated to be deceased is NOT physically present and is NOT entering/leaving. Track the current story timeline, not flashbacks or historical references. Do not omit a clear location/task change merely because the message lacks words like arrives or later. Be precise and use the recent context to resolve pronouns and continuity.'
                'SCENARIO AWARENESS (lorebook/entity hints only; this is not conversation history):',
                String(scenarioHints ?? '').slice(0, 2400),
                'RECENT PRIOR CONTEXT (oldest to newest; use it only to understand continuity):',
                (Array.isArray(previousMessage) ? previousMessage : previousMessage ? [previousMessage] : []).map((item, index) => `[prior ${index + 1}] ${item?.name || (item?.is_user ? 'User' : 'Character')}: ${String(item?.mes ?? '').slice(-1400)}`).join('\\n\\n'),
                'CURRENT MESSAGE:',
                String(message?.mes ?? '').slice(0, 4000),
            ].join('\n\n');
            const systemPrompt = 'You are a conservative narrative continuity classifier.';
            const result = await runGeneration('boundary-assessment', prompt, systemPrompt);
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed during boundary assessment.');
            const raw = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
            const clean = String(raw)
                .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
                .replace(/<reasoning\b[^>]*>[\s\S]*?<\/reasoning>/gi, '')
                .trim();
            const match = clean.match(/\{[\s\S]*\}/);
            if (!match) throw new Error('Boundary assessment returned no JSON object.');
            const parsed = JSON.parse(match[0]);
            if (typeof parsed.scene !== 'boolean' || typeof parsed.chapter !== 'boolean' || (parsed.subScene !== undefined && typeof parsed.subScene !== 'boolean')) {
                throw new Error('Boundary assessment schema is invalid.');
            }
            return {
                scene: parsed.scene || parsed.chapter,
                chapter: parsed.chapter,
                subScene: Boolean(parsed.subScene) && !parsed.scene && !parsed.chapter,
                presenceChanges: Array.isArray(parsed.presenceChanges)
                    ? parsed.presenceChanges.filter(item => item && typeof item.character === 'string' && ['enters', 'leaves'].includes(item.action)).map(item => ({ character: item.character.trim(), action: item.action })).filter(item => item.character)
                    : [],
                reason: typeof parsed.reason === 'string' ? parsed.reason : '',
                confidence: Number.isFinite(Number(parsed.confidence))
                    ? Math.max(0, Math.min(1, Number(parsed.confidence)))
                    : 0,
            };
        });
    }


    async function assessBoundaries(messages, previousMessages = [], chatToken = getChatToken(), scenarioHints = '') {
        return withInternalCallGuard(async () => {
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed before batch boundary assessment.');
            if (!Array.isArray(messages) || !messages.length) return [];
            const prior = (Array.isArray(previousMessages) ? previousMessages : [previousMessages]).slice(-8);
            const prompt = [
                'Classify each CURRENT message in chronological order against the prior context and earlier current messages. This is a batch assessment; return one result for every current message.',
                'Return JSON only: {"results":[{"index": number, "scene": boolean, "chapter": boolean, "subScene": boolean, "presenceChanges": [{"character": string, "action": "enters"|"leaves"}], "reason": string, "confidence": number}]}',
                'A chapter boundary must also be a scene boundary. Create a top-level scene boundary when the physical location changes, the current task/objective is completed, or a clearly separate task/sequence begins. A subScene boundary is required when a character physically enters or leaves the current shared location while the same scene/task continues. Mere mentions, memories, letters, reports, remote communication, backstory, and deceased characters are never physical presence or entrances/exits. Use chronology and recent context; do not rely on keyword cues. Preserve the distinction between a top-level scene and a sub-scene.',
                'SCENARIO HINTS (not conversation history):',
                String(scenarioHints ?? '').slice(0, 1800),
                'PRIOR CONTEXT:',
                prior.map((item, index) => `[prior ${index + 1}] ${item?.name || (item?.is_user ? 'User' : 'Character')}: ${String(item?.mes ?? '').slice(-900)}`).join('\\n\\n'),
                'CURRENT MESSAGES (indexes are zero-based within this batch):',
                messages.map((item, index) => `[current ${index}] ${item?.name || (item?.is_user ? 'User' : 'Character')}: ${String(item?.mes ?? '').slice(0, 1800)}`).join('\\n\\n'),
            ].join('\\n\\n');
            const result = await runGeneration('boundary-assessment', prompt, 'You are a precise narrative continuity classifier. Follow the JSON schema exactly.');
            if (!isCurrentChat(chatToken)) throw new Error('Chat changed during batch boundary assessment.');
            const raw = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
            const clean = String(raw).replace(/<think\\b[^>]*>[\\s\\S]*?<\\/think>/gi, '').replace(/<reasoning\\b[^>]*>[\\s\\S]*?<\\/reasoning>/gi, '').trim();
            const match = clean.match(/\\{[\\s\\S]*\\}/);
            if (!match) throw new Error('Batch boundary assessment returned no JSON object.');
            const parsed = JSON.parse(match[0]);
            if (!Array.isArray(parsed.results)) throw new Error('Batch boundary assessment omitted its results array.');
            const byIndex = new Map();
            for (const item of parsed.results) {
                if (!Number.isInteger(item?.index) || item.index < 0 || item.index >= messages.length) continue;
                if (typeof item.scene !== 'boolean' || typeof item.chapter !== 'boolean' || typeof item.subScene !== 'boolean') continue;
                byIndex.set(item.index, {
                    scene: item.scene || item.chapter,
                    chapter: item.chapter,
                    subScene: item.subScene && !item.scene && !item.chapter,
                    presenceChanges: Array.isArray(item.presenceChanges)
                        ? item.presenceChanges.filter(change => change && typeof change.character === 'string' && ['enters', 'leaves'].includes(change.action)).map(change => ({ character: change.character.trim(), action: change.action })).filter(change => change.character)
                        : [],
                    reason: typeof item.reason === 'string' ? item.reason : '',
                    confidence: Number.isFinite(Number(item.confidence)) ? Math.max(0, Math.min(1, Number(item.confidence))) : 0,
                });
            }
            if (byIndex.size !== messages.length) throw new Error(`Batch boundary assessment returned ${byIndex.size} of ${messages.length} required message decisions.`);
            return messages.map((_, index) => byIndex.get(index));
        });
    }

    return { summarizeScene, summarizeChapter, assessBoundary, assessBoundaries, isInternalCall, withInternalCallGuard };
}
