import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const settingsTemplate = await readFile(new URL('../../settings.html', import.meta.url), 'utf8');
const extensionStyles = await readFile(new URL('../../style.css', import.meta.url), 'utf8');

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));

try {
    await page.goto('http://127.0.0.1:8000', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.waitForFunction(() => Boolean(window.SillyTavern?.getContext), { timeout: 60_000 });

    const result = await page.evaluate(async ({ settingsHtml, styles }) => {
        const style = document.createElement('style');
        style.textContent = styles;
        document.head.append(style);
        const originalGetContext = window.SillyTavern.getContext;
        let anchorCounter = 0;
        const transcript = [
            { name: 'User', is_user: true, mes: 'The party enters the old city.', extra: { chapterBuilderAnchor: 'old-1' } },
            { name: 'Guard', is_user: false, mes: 'The city gates close.', extra: { chapterBuilderAnchor: 'old-2' } },
            { name: 'User', is_user: true, mes: 'They search for an inn.', extra: { chapterBuilderAnchor: 'active-1' } },
        ];
        const context = {
            chat: transcript,
            chatMetadata: { integrity: 'browser-e2e' },
            extensionSettings: { chapterBuilder: { enabled: true, automaticDetection: true, assessmentMode: 'local-only', maxAssessmentsPerHour: 0 } },
            eventTypes: {},
            eventSource: { on() {}, off() {} },
            uuidv4: () => `browser-anchor-${++anchorCounter}`,
            getCurrentChatId: () => 'browser-e2e',
            saveChat: async () => {},
            saveMetadata: async () => {},
            saveSettingsDebounced: () => {},
            renderExtensionTemplateAsync: async () => settingsHtml,
            generateRaw: async () => JSON.stringify({ title: 'unused', summary: 'unused' }),
            characters: [],
            groups: [],
        };
        window.SillyTavern.getContext = () => context;

        const settingsContainer = document.createElement('div');
        settingsContainer.id = 'extensions_settings2';
        document.body.append(settingsContainer);
        const extensionUrl = new URL('/scripts/extensions/third-party/ST-ChapterBuilder/index.js', location.origin).href;
        const extension = await import(extensionUrl);
        await extension.activate();
        document.querySelector('#chapterbuilder-panel .inline-drawer-toggle')?.click();
        // The extension settings drawer is collapsed by default in SillyTavern.
        // Expand its content for deterministic layout measurements in this mobile E2E.
        const panel = document.querySelector('#chapterbuilder-panel');
        const settingsHost = document.querySelector('#extensions_settings2');
        if (settingsHost) {
            settingsHost.style.display = 'block';
            settingsHost.style.width = '360px';
            settingsHost.style.maxWidth = '100vw';
        }
        if (panel) {
            panel.style.display = 'block';
            panel.style.width = '100%';
        }
        const drawer = panel?.querySelector('.inline-drawer');
        if (drawer) {
            drawer.style.display = 'block';
            drawer.style.width = '100%';
        }
        const drawerContent = panel?.querySelector('.inline-drawer-content');
        if (drawerContent) {
            drawerContent.style.display = 'block';
            drawerContent.style.width = '100%';
        }
        await new Promise(resolve => setTimeout(resolve, 350));

        const summaryEditorButton = [...document.querySelectorAll('[data-chapter-list] button')].find(button => button.textContent === 'Edit chapter summary');
        summaryEditorButton?.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const summaryDialog = document.querySelector('.cb-summary-dialog');
        const summaryTextarea = summaryDialog?.querySelector('textarea');
        if (summaryTextarea) {
            summaryTextarea.value = 'A manually edited summary.\nSecond line remains editable.';
            summaryDialog.querySelector('button[type="submit"]')?.click();
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        const editedSummary = context.chatMetadata.stChapterBuilder.chapters[0]?.summary ?? '';

        context.chatMetadata.stChapterBuilder = {
            version: 1,
            activeChapterId: 'chapter-current',
            activeSceneId: 'scene-current',
            chapters: [
                {
                    id: 'chapter-old',
                    title: 'Chapter One',
                    status: 'archived',
                    sceneIds: ['scene-old'],
                    messageAnchors: [{ id: 'old-1', fingerprint: 'f1' }, { id: 'old-2', fingerprint: 'f2' }],
                    summary: 'The party enters the old city and the gates close.',
                    createdAt: 1,
                    updatedAt: 1,
                },
                {
                    id: 'chapter-current',
                    title: 'Chapter Two',
                    status: 'active',
                    sceneIds: ['scene-current'],
                    messageAnchors: [{ id: 'active-1', fingerprint: 'f3' }],
                    summary: '',
                    createdAt: 2,
                    updatedAt: 2,
                },
            ],
            scenes: [
                { id: 'scene-old', title: 'Old scene', chapterId: 'chapter-old', status: 'closed', messageAnchors: [{ id: 'old-1', fingerprint: 'f1' }, { id: 'old-2', fingerprint: 'f2' }], summary: '' },
                { id: 'scene-current', title: 'Current scene', chapterId: 'chapter-current', status: 'active', messageAnchors: [{ id: 'active-1', fingerprint: 'f3' }], summary: '' },
            ],
        };

        const promptChat = transcript.map(message => ({ ...message, extra: { ...message.extra } }));
        let aborted = false;
        await window.chapterBuilderGenerateInterceptor(promptChat, 4096, () => { aborted = true; }, 'normal');

        const currentChapter = context.chatMetadata.stChapterBuilder.chapters[1];
        currentChapter.status = 'archived';
        currentChapter.summary = 'Chapter two recap.';
        const currentScene = context.chatMetadata.stChapterBuilder.scenes.find(scene => scene.id === 'scene-current');
        currentScene.status = 'closed';
        const continuePrompt = transcript.map(message => ({ ...message, extra: { ...message.extra } }));
        let continueAborted = false;
        await window.chapterBuilderGenerateInterceptor(continuePrompt, 4096, () => { continueAborted = true; }, 'continue');

        const output = {
            continueAborted,
            interceptorLoaded: typeof window.chapterBuilderGenerateInterceptor === 'function',
            aborted,
            promptMessages: promptChat.map(message => message.mes),
            transcriptMessages: context.chat.map(message => message.mes),
            summaryMarker: promptChat[0]?.extra?.chapterBuilderInjectedSummary ?? null,
            extensionPanelMounted: Boolean(document.getElementById('chapterbuilder-panel')),
            lorebookScanToggleDefault: document.querySelector('[data-setting="chapterSummaryScan"]')?.checked ?? null,
            manualControls: [...(document.querySelector('[data-chapter-list]')?.querySelectorAll('button') ?? [])].map(button => button.textContent),
            editedSummary,
            mobileActionButtons: [...(document.querySelector('[data-chapter-list] .cb-actions')?.querySelectorAll('button') ?? [])].map(button => ({
                label: button.textContent,
                width: Math.round(button.getBoundingClientRect().width),
                whiteSpace: getComputedStyle(button).whiteSpace,
                overflowWrap: getComputedStyle(button).overflowWrap,
            })),
            mobileActionLayout: getComputedStyle(document.querySelector('[data-chapter-list] .cb-actions')).display,
            mobileToolbarWidth: Math.round(document.querySelector('#chapterbuilder-panel .cb-toolbar').getBoundingClientRect().width),
            mobileToolbarButtons: [...document.querySelectorAll('#chapterbuilder-panel .cb-toolbar button')].map(button => ({
                label: button.textContent,
                width: Math.round(button.getBoundingClientRect().width),
            })),
            statusText: document.querySelector('[data-status]')?.textContent ?? '',
            panelBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel')).backgroundColor,
            numberInputBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel input[type="number"]')).backgroundColor,
            numberInputColor: getComputedStyle(document.querySelector('#chapterbuilder-panel input[type="number"]')).color,
            primaryButtonBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel [data-action="new-scene"]')).backgroundColor,
        };
        extension.onDisable();
        window.SillyTavern.getContext = originalGetContext;
        return output;
    }, { settingsHtml: settingsTemplate, styles: extensionStyles });

    console.log('MOBILE_TOOLBAR_METRICS', JSON.stringify({ toolbarWidth: result.mobileToolbarWidth, buttons: result.mobileToolbarButtons, statusText: result.statusText }));
    assert.equal(result.interceptorLoaded, true, 'the extension interceptor must load in the SillyTavern browser');
    assert.equal(result.aborted, false, 'valid archived state must not abort generation');
    assert.equal(result.promptMessages.length, 2, 'two archived messages must collapse to one summary plus the active message');
    assert.match(result.promptMessages[0], /party enters the old city/);
    assert.equal(result.promptMessages[1], 'They search for an inn.');
    assert.equal(result.transcriptMessages.length, 3, 'SillyTavern transcript must remain unchanged');
    assert.deepEqual(result.transcriptMessages, [
        'The party enters the old city.',
        'The city gates close.',
        'They search for an inn.',
    ]);
    assert.equal(result.summaryMarker, 'chapter-old');
    assert.equal(result.extensionPanelMounted, true, 'the settings panel must mount in SillyTavern');
    assert.equal(result.lorebookScanToggleDefault, true, 'chapter-summary Lorebook scanning must default on');
    assert.ok(result.manualControls.includes('Rename chapter'), 'chapter rename control must be available');
    assert.ok(result.manualControls.includes('Edit chapter summary'), 'chapter summary editor must be available');
    assert.match(result.editedSummary, /A manually edited summary/);
    assert.match(result.editedSummary, /Second line remains editable/);
    assert.equal(result.mobileActionLayout, 'grid', 'manual actions must use a responsive grid on mobile');
    assert.ok(result.mobileActionButtons.length >= 2);
    assert.equal(result.mobileToolbarButtons.length, 3, 'all three primary chapter controls must be present');
    assert.ok(result.mobileToolbarWidth > 120, 'the primary action toolbar must retain a usable mobile width');
    assert.ok(result.mobileToolbarButtons.every(button => button.width >= 100 && button.width >= result.mobileToolbarWidth * 0.9),
        'New scene, Close & start chapter, and Archive current chapter must each fill the mobile toolbar width');
    assert.equal(result.statusText, '1 chapter · 1 scene', 'singular counts must use singular nouns');
    assert.ok(result.mobileActionButtons.every(button => button.width >= 64), 'mobile action buttons must remain wide enough for readable labels');
    assert.ok(result.mobileActionButtons.every(button => button.whiteSpace === 'normal' && button.overflowWrap === 'normal'), 'button labels must wrap at spaces rather than breaking every character');
    assert.equal(result.panelBackground, 'rgb(0, 0, 0)', 'the extension panel must use a true AMOLED black background');
    assert.equal(result.numberInputBackground, 'rgb(8, 11, 18)', 'number inputs must not render as white browser-default blocks');
    assert.equal(result.numberInputColor, 'rgb(242, 245, 250)', 'number input text must have high contrast');
    assert.equal(result.primaryButtonBackground, 'rgb(7, 26, 45)', 'primary controls must use the blue accent surface');
    assert.equal(result.continueAborted, true, 'continuing an archived final message must be blocked');
    if (errors.length) throw new Error(`Browser page errors: ${errors.join('; ')}`);
    console.log('SillyTavern browser E2E passed:', JSON.stringify(result));
} finally {
    await browser.close();
}
