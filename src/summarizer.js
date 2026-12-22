import { ARCHIVED, CLOSING, parseSummaryOutput, resolveStoredAnchor } from './core.js';

const SYSTEM_PROMPT = 'You are a precise continuity editor for interactive fiction. Summarize only facts supported by the supplied transcript. Preserve chronology, character identity and presence, relationships, decisions, important events, location/time, and unresolved threads. Never invent missing details. Return a JSON object with string fields title and summary.';

export function createSummarizer({ getContext, getState, setState, queue, isCurrentChat, onStatus = () => {} }) {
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

    async function summarizeAnchors(anchorRefs, label) {
        return withInternalCallGuard(async () => {
            const context = getContext();
            const chat = context.chat;
            const messagesById = new Map();
            for (const message of chat) {
                const id = message?.extra?.chapterBuilderAnchor;
                if (typeof id === 'string') messagesById.set(id, message);
            }
            const source = [];
            for (const item of anchorRefs) {
                const ref = resolveStoredAnchor(item);
                const message = ref ? messagesById.get(ref.id) : null;
                if (message) {
                    source.push({
                        role: message.is_user ? 'User' : message.is_system ? 'System' : (message.name || 'Character'),
                        text: String(message.mes ?? ''),
                    });
                }
            }
            if (!source.length) throw new Error('No source messages could be resolved from the current SillyTavern transcript.');
            const transcript = source.map((message, index) => `[${index + 1}] ${message.role}: ${message.text}`).join('\n\n');
            const prompt = `Create a continuity summary for ${label}.\n\nSOURCE TRANSCRIPT (chronological):\n${transcript}\n\nReturn JSON only: {"title":"...","summary":"..."}`;
            const result = await context.generateRaw({ systemPrompt: SYSTEM_PROMPT, prompt });
            const text = typeof result === 'string' ? result : (result?.text ?? result?.content ?? '');
            return parseSummaryOutput(text);
        });
    }

    async function summarizeScene(sceneId) {
        return queue.enqueue(async () => {
            const state = getState();
            const scene = state.scenes.find(x => x.id === sceneId);
            if (!scene || !scene.messageAnchors.length) return null;
            onStatus({ type: 'scene-summary-start', id: sceneId });
            const result = await summarizeAnchors(scene.messageAnchors, `scene "${scene.title}"`);
            if (!isCurrentChat()) return null;
            const latest = getState();
            const target = latest.scenes.find(x => x.id === sceneId);
            if (!target) return null;
            target.summary = result.summary;
            if (result.title) target.title = result.title;
            target.updatedAt = Date.now();
            await setState(latest);
            onStatus({ type: 'scene-summary-complete', id: sceneId });
            return result;
        }, { key: `scene:${sceneId}` });
    }

    async function summarizeChapter(chapterId, { archivedRegeneration = false } = {}) {
        return queue.enqueue(async () => {
            const initial = getState();
            const chapter = initial.chapters.find(x => x.id === chapterId);
            if (!chapter) throw new Error('Chapter not found.');
            if (archivedRegeneration && chapter.status !== ARCHIVED) throw new Error('Only archived chapters can be regenerated.');
            if (!archivedRegeneration && chapter.status !== CLOSING) throw new Error('Chapter must be closing before its first archive.');
            const anchors = [...chapter.messageAnchors];
            if (!anchors.length) throw new Error('The chapter has no source message anchors.');
            onStatus({ type: archivedRegeneration ? 'chapter-regeneration-start' : 'chapter-summary-start', id: chapterId });
            const result = await summarizeAnchors(anchors, `chapter "${chapter.title}"`);
            if (!isCurrentChat()) return null;
            const latest = getState();
            const target = latest.chapters.find(x => x.id === chapterId);
            if (!target) return null;
            if (archivedRegeneration && target.status !== ARCHIVED) throw new Error('Chapter state changed during regeneration.');
            if (!archivedRegeneration && target.status !== CLOSING) throw new Error('Chapter state changed before archive commit.');
            target.summary = result.summary;
            if (result.title) target.title = result.title;
            target.updatedAt = Date.now();
            if (!archivedRegeneration) target.status = ARCHIVED;
            await setState(latest);
            onStatus({ type: archivedRegeneration ? 'chapter-regeneration-complete' : 'chapter-archived', id: chapterId });
            return result;
        }, { key: `chapter:${chapterId}` });
    }

    return { summarizeScene, summarizeChapter, isInternalCall };
}
