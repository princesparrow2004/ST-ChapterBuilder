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
        const scanErrors = [];
        window.toastr = { ...(window.toastr ?? {}), error: message => scanErrors.push(String(message)) };
        let anchorCounter = 0;
        const transcript = [
            { name: 'User', is_user: true, mes: 'The party enters the old city.', extra: { chapterBuilderAnchor: 'old-1' } },
            { name: 'Guard', is_user: false, mes: '---\nThe city gates close.', extra: { chapterBuilderAnchor: 'old-2' } },
            { name: 'User', is_user: true, mes: 'They search for an inn.', extra: { chapterBuilderAnchor: 'active-1' } },
        ];
        const profileCalls = [];
        const mockProfiles = [{ id: 'profile-summary', name: 'Mock Summary Profile', api: 'openai', model: 'mock-model' }];
        const context = {
            chat: transcript,
            chatMetadata: { integrity: 'browser-e2e' },
            extensionSettings: { disabledExtensions: [], connectionManager: { profiles: mockProfiles, selectedProfile: 'profile-summary' }, chapterBuilder: { enabled: true, automaticDetection: true, assessmentMode: 'local-only', maxAssessmentsPerHour: 0 } },
            ConnectionManagerRequestService: {
                getSupportedProfiles: () => mockProfiles,
                getProfile: id => mockProfiles.find(profile => profile.id === id),
                validateProfile: profile => ({ selected: 'openai', source: 'openai' }),
                sendRequest: async (id, messages, maxTokens, options) => { profileCalls.push({ id, maxTokens, stream: options.stream }); return { content: 'CONNECTION_OK' }; },
            },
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

        let settingsContainer = document.getElementById('extensions_settings2');
        if (!settingsContainer) {
            settingsContainer = document.createElement('div');
            settingsContainer.id = 'extensions_settings2';
            document.body.append(settingsContainer);
        }
        settingsContainer.style.display = 'block';
        settingsContainer.style.position = 'fixed';
        settingsContainer.style.left = '0';
        settingsContainer.style.top = '0';
        settingsContainer.style.width = '360px';
        settingsContainer.style.maxWidth = '100vw';
        settingsContainer.style.zIndex = '10000';
        const extensionUrl = new URL('/scripts/extensions/third-party/ST-ChapterBuilder/index.js', location.origin).href;
        const extension = await import(extensionUrl);
        await extension.activate();
        const mountedPanel = document.querySelector('#chapterbuilder-panel');
        const layoutFixture = document.createElement('div');
        layoutFixture.style.position = 'fixed';
        layoutFixture.style.left = '0';
        layoutFixture.style.top = '0';
        layoutFixture.style.width = '360px';
        layoutFixture.style.maxWidth = '100vw';
        layoutFixture.style.boxSizing = 'border-box';
        layoutFixture.style.display = 'block';
        layoutFixture.style.zIndex = '10000';
        document.body.append(layoutFixture);
        if (mountedPanel) {
            layoutFixture.append(mountedPanel);
            mountedPanel.style.display = 'block';
            mountedPanel.style.width = '100%';
            mountedPanel.style.maxWidth = '100vw';
        }
        const drawerContent = mountedPanel?.querySelector('.inline-drawer-content');
        if (drawerContent) {
            drawerContent.style.display = 'block';
            drawerContent.style.width = '100%';
        }

        const sceneStyleFixture = document.createElement('div');
        sceneStyleFixture.className = 'cb-scene';
        sceneStyleFixture.textContent = 'Scene divider style fixture';
        mountedPanel?.querySelector('[data-chapter-list]')?.append(sceneStyleFixture);
        const sceneDividerStyle = sceneStyleFixture.isConnected ? {
            borderLeftWidth: getComputedStyle(sceneStyleFixture).borderLeftWidth,
            marginLeft: getComputedStyle(sceneStyleFixture).marginLeft,
        } : null;

        document.querySelector('[data-action="scan-now"]')?.click();
        // A full scan validates batches, persists rebuilt assignments, and then
        // refreshes scene summaries. Wait for the rebuilt state instead of a
        // fixed 25ms that can observe the pre-scan panel on slower CI runners.
        const scanStartedAt = Date.now();
        while (Date.now() - scanStartedAt < 10000) {
            const scannedState = context.chatMetadata.stChapterBuilder;
            if (scannedState?.scenes?.filter(scene => scene.chapterId === scannedState.activeChapterId).length >= 2) break;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        const summaryProfileSelect = document.querySelector('[data-setting="summaryProfileId"]');
        if (summaryProfileSelect) { summaryProfileSelect.value = 'profile-summary'; summaryProfileSelect.dispatchEvent(new Event('change', { bubbles: true })); }
        document.querySelector('[data-action="test-summary-connection"]')?.click();
        const boundaryProfileSelect = document.querySelector('[data-setting="boundaryProfileId"]');
        if (boundaryProfileSelect) { boundaryProfileSelect.value = 'profile-summary'; boundaryProfileSelect.dispatchEvent(new Event('change', { bubbles: true })); }
        document.querySelector('[data-action="test-boundary-connection"]')?.click();
        await new Promise(resolve => setTimeout(resolve, 35));

        const summaryEditorButton = [...document.querySelectorAll('[data-chapter-list] button')].find(button => button.textContent === 'Edit chapter summary');
        summaryEditorButton?.click();
        await new Promise(resolve => setTimeout(resolve, 0));
        const summaryDialog = document.querySelector('dialog.cb-summary-dialog');
        const summaryTextarea = summaryDialog?.querySelector('textarea');
        const summaryDialogStyles = summaryDialog ? {
            background: getComputedStyle(summaryDialog).backgroundColor,
            borderColor: getComputedStyle(summaryDialog).borderTopColor,
            textareaBackground: summaryTextarea ? getComputedStyle(summaryTextarea).backgroundColor : '',
            buttonBackground: summaryDialog.querySelector('button[type="submit"]')
                ? getComputedStyle(summaryDialog.querySelector('button[type="submit"]')).backgroundColor : '',
        } : null;
        if (summaryTextarea) {
            summaryTextarea.value = 'A manually edited summary.\nSecond line remains editable.'
            summaryDialog.querySelector('button[type="submit"]')?.click();
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        const editedSummary = context.chatMetadata.stChapterBuilder.chapters[0]?.summary ?? '';
        const manualControlsBeforeDelete = [...(document.querySelector('[data-chapter-list]')?.querySelectorAll('button') ?? [])].map(button => button.textContent);
        window.confirm = () => true;
        const deleteSummaryButton = [...document.querySelectorAll('[data-chapter-list] button')].find(button => button.textContent === 'Delete chapter summary');
        deleteSummaryButton?.click();
        await new Promise(resolve => setTimeout(resolve, 25));
        const summaryDeleted = context.chatMetadata.stChapterBuilder.chapters[0]?.summary === '';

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

        const toolbar = document.querySelector('#chapterbuilder-panel .cb-toolbar');
        const toolbarButtons = [...(toolbar?.querySelectorAll('button[data-action]') ?? [])].map(button => ({
            action: button.dataset.action,
            width: Math.round(button.getBoundingClientRect().width),
            gridColumn: getComputedStyle(button).gridColumn,
            whiteSpace: getComputedStyle(button).whiteSpace,
        }));
        const output = {
            initialStatusText: document.querySelector('#chapterbuilder-panel [data-status]')?.textContent ?? '',
            scanErrors,
            toolbarWidth: Math.round(toolbar?.getBoundingClientRect().width ?? 0),
            toolbarColumns: getComputedStyle(toolbar).gridTemplateColumns,
            toolbarButtons,
            connectionProfileControls: [...document.querySelectorAll('[data-setting=\"summaryProfileId\"], [data-setting=\"boundaryProfileId\"]')].length,
            budgetControls: [...document.querySelectorAll('[data-setting=\"dailyRequestLimit\"], [data-setting=\"dailyTokenLimit\"], [data-setting=\"dailyCostLimit\"], [data-setting=\"inputCostPerMillion\"], [data-setting=\"outputCostPerMillion\"]')].length,
            promptControls: [...document.querySelectorAll('[data-setting=\"summarySystemPrompt\"], [data-setting=\"boundarySystemPrompt\"]')].length,
            profileCalls,
            usageRequests: context.extensionSettings.chapterBuilder.usage?.requests ?? 0,
            usageTokens: context.extensionSettings.chapterBuilder.usage?.estimatedTokens ?? 0,
            scanButton: Boolean(document.querySelector('[data-action=\"scan-now\"]')),
            summaryDialogStyles,
            sceneDividerStyle,
            continueAborted,
            interceptorLoaded: typeof window.chapterBuilderGenerateInterceptor === 'function',
            aborted,
            promptMessages: promptChat.map(message => message.mes),
            transcriptMessages: context.chat.map(message => message.mes),
            summaryMarker: promptChat[0]?.extra?.chapterBuilderInjectedSummary ?? null,
            extensionPanelMounted: Boolean(document.getElementById('chapterbuilder-panel')),
            lorebookScanToggleDefault: document.querySelector('[data-setting="chapterSummaryScan"]')?.checked ?? null,
            manualControls: manualControlsBeforeDelete,
            summaryDeleted,
            editedSummary,
            mobileActionButtons: [...(document.querySelector('[data-chapter-list] .cb-actions')?.querySelectorAll('button') ?? [])].map(button => ({
                label: button.textContent,
                width: Math.round(button.getBoundingClientRect().width),
                whiteSpace: getComputedStyle(button).whiteSpace,
                overflowWrap: getComputedStyle(button).overflowWrap,
            })),
            mobileActionLayout: getComputedStyle(document.querySelector('[data-chapter-list] .cb-actions')).display,
            panelBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel')).backgroundColor,
            numberInputBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel input[type="number"]')).backgroundColor,
            numberInputColor: getComputedStyle(document.querySelector('#chapterbuilder-panel input[type="number"]')).color,
            primaryButtonBackground: getComputedStyle(document.querySelector('#chapterbuilder-panel [data-action="new-scene"]')).backgroundColor,
        };
        context.chat[0].is_hidden = true;
        context.chat[0].extra.chapterBuilderHiddenByExtension = true;
        document.querySelector('[data-action="reset-chat"]')?.click();
        await new Promise(resolve => setTimeout(resolve, 30));
        output.resetClearedState = context.chatMetadata.stChapterBuilder.chapters.length === 0 && context.chatMetadata.stChapterBuilder.scenes.length === 0;
        output.resetRestoredMessage = context.chat[0].is_hidden === false && !context.chat[0].extra.chapterBuilderHiddenByExtension;

        extension.onDisable();
        window.SillyTavern.getContext = originalGetContext;
        return output;
    }, { settingsHtml: settingsTemplate, styles: extensionStyles });

    await page.setViewportSize({ width: 320, height: 852 });
    const narrowToolbarColumns = await page.locator('#chapterbuilder-panel .cb-toolbar')
        .evaluate(toolbar => getComputedStyle(toolbar).gridTemplateColumns);
    assert.equal(narrowToolbarColumns.split(' ').length, 1, 'the toolbar must fall back to one column at 340px and below');

    console.log('ChapterBuilder scan diagnostics:', JSON.stringify(result.scanErrors));
    assert.equal(result.interceptorLoaded, true, 'the extension interceptor must load in the SillyTavern browser');
    assert.equal(result.aborted, false, 'valid archived state must not abort generation');
    assert.equal(result.promptMessages.length, 2, 'two archived messages must collapse to one summary plus the active message');
    assert.match(result.promptMessages[0], /party enters the old city/);
    assert.equal(result.promptMessages[1], 'They search for an inn.');
    assert.equal(result.transcriptMessages.length, 3, 'SillyTavern transcript must remain unchanged');
    assert.deepEqual(result.transcriptMessages, [
        'The party enters the old city.',
        '---\nThe city gates close.',
        'They search for an inn.',
    ]);
    assert.equal(result.summaryMarker, 'chapter-old');
    assert.equal(result.extensionPanelMounted, true, 'the settings panel must mount in SillyTavern');
    assert.equal(result.initialStatusText, '1 chapter · 2 scenes · 2 sub-scenes', 'Scan now must rebuild existing assignments around an explicit scene boundary');
    assert.equal(result.toolbarButtons.length, 5, 'manual scan, reset, and three chapter toolbar actions must be present');
    assert.equal(result.scanButton, true, 'manual Scan now action must be mounted');
    assert.ok(result.manualControls.includes('Delete chapter'), 'chapter deletion control must be available');
    assert.ok(result.manualControls.includes('Delete scene'), 'scene deletion control must be available');
    assert.equal(result.resetClearedState, true, 'Reset chat must clear ChapterBuilder organization data');
    assert.equal(result.resetRestoredMessage, true, 'Reset chat must unhide messages hidden by ChapterBuilder');
    assert.equal(result.summaryDeleted, true, 'active chapter summary deletion must clear only the summary after confirmation');
    assert.equal(result.connectionProfileControls, 2, 'summary and boundary profile selectors must be mounted');
    assert.equal(result.budgetControls, 5, 'daily request, token, cost cap, and input/output price controls must be mounted');
    assert.equal(result.promptControls, 2, 'summary and boundary prompt editors must be mounted');
    assert.equal(result.profileCalls.length, 2, 'summary and boundary connection tests must use their selected native Connection Manager profiles');
    assert.equal(result.profileCalls[0].id, 'profile-summary');
    assert.equal(result.usageRequests, 6, 'both scene rollups from the full scan and both connection tests must be counted against the daily budget');
    assert.ok(result.usageTokens > 0, 'estimated token usage must be recorded');
    assert.ok(result.toolbarWidth > 200, 'the primary toolbar must occupy the available mobile panel width');
    assert.equal(result.toolbarColumns.split(' ').length, 2, 'the mobile toolbar must use two equal grid columns');
    const toolbarWidths = Object.fromEntries(result.toolbarButtons.map(button => [button.action, button.width]));
    assert.ok(toolbarWidths['new-scene'] >= result.toolbarWidth * 0.4, 'New scene must occupy a full grid column');
    assert.ok(toolbarWidths['new-chapter'] >= result.toolbarWidth * 0.4, 'Close & start chapter must occupy a full grid column');
    assert.ok(toolbarWidths['close-chapter'] >= result.toolbarWidth * 0.9, 'Archive current chapter must span the full toolbar width');
    assert.match(result.toolbarButtons.find(button => button.action === 'close-chapter').gridColumn, /1 \/ -1/, 'archive action must span both grid columns');
    assert.ok(result.toolbarButtons.every(button => button.whiteSpace === 'normal'), 'primary toolbar labels must wrap normally');
    assert.deepEqual(result.sceneDividerStyle, { borderLeftWidth: '0px', marginLeft: '0px' }, 'scene cards must not draw a vertical divider between chapter cards');
    assert.deepEqual(result.summaryDialogStyles, {
        background: 'rgb(0, 0, 0)',
        borderColor: 'rgb(22, 140, 255)',
        textareaBackground: 'rgb(8, 11, 18)',
        buttonBackground: 'rgb(7, 26, 45)',
    }, 'the body-level summary dialog must retain the AMOLED theme');
    assert.equal(result.lorebookScanToggleDefault, true, 'chapter-summary Lorebook scanning must default on');
    assert.ok(result.manualControls.includes('Rename chapter'), 'chapter rename control must be available');
    assert.ok(result.manualControls.includes('Edit chapter summary'), 'chapter summary editor must be available');
    assert.ok(result.manualControls.includes('Generate chapter summary'), 'active chapter summary generation must be available');
    assert.ok(result.manualControls.includes('Delete chapter summary'), 'chapter summary deletion control must be available for non-archived chapters with summaries');
    assert.match(result.editedSummary, /A manually edited summary/);
    assert.match(result.editedSummary, /Second line remains editable/);
    assert.equal(result.mobileActionLayout, 'grid', 'manual actions must use a responsive grid on mobile');
    assert.ok(result.mobileActionButtons.length >= 2);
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
