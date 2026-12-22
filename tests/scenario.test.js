import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNarrativeHints, extractScenarioContext, inspectIcaManifest } from '../src/scenario.js';

test('Master Character Card V2 lorebook informs entity and rule awareness', () => {
    const result = extractScenarioContext({
        spec: 'chara_card_v2',
        name: 'Mira',
        data: {
            name: 'Mira',
            description: 'Keeper of the northern archive.',
            character_book: {
                entries: [
                    { comment: 'Mira', category: 'character', keys: ['Mira'], content: 'The archive keeper.' },
                    { comment: 'North Gate', category: 'location', keys: ['North Gate'], content: 'The city entrance.' },
                    { comment: 'World Rules', category: 'rule', keys: ['magic'], content: 'Magic requires a spoken phrase.', constant: true },
                ],
            },
        },
    });
    assert.equal(result.scenarioName, 'Mira');
    assert.equal(result.entities.length, 2);
    assert.equal(result.rules.length, 1);
    assert.match(buildNarrativeHints(result), /North Gate/);
    assert.match(buildNarrativeHints(result), /Magic requires a spoken phrase/);
    assert.equal(result.createsConversationHistory, false);
});

test('Standard V2 card and separately imported World Info remain separate inputs', () => {
    const standardCard = extractScenarioContext({
        spec: 'chara_card_v2',
        name: 'Standard card',
        data: { name: 'Standard card', description: 'No embedded lorebook.' },
    });
    assert.equal(standardCard.characterName, 'Standard card');
    assert.equal(standardCard.loreEntries.length, 0);
    const worldInfo = extractScenarioContext({
        entries: {
            '1': { comment: 'Harbor District', category: 'location', content: 'The docks and warehouses.' },
            '2': { comment: 'Guild Rule', category: 'rule', content: 'Guild members keep their oaths.' },
        },
    });
    assert.equal(worldInfo.entities[0].name, 'Harbor District');
    assert.equal(worldInfo.rules[0].name, 'Guild Rule');
    assert.equal(worldInfo.createsConversationHistory, false);
});

test('Scenario Importer normalized source fields are read without fabricating chat history', () => {
    const result = extractScenarioContext({
        exportMeta: { title: 'Lunmere Academy', site: 'FixtureSite' },
        scenarioRoot: { title: 'Lunmere Academy', description: 'A school of magic.' },
        fullLoreAndCharacters: [
            { name: 'Headmistress', category: 'character', keys: ['Headmistress'], content: 'Leads the academy.' },
            { name: 'Academy Law', category: 'rule', keys: ['law'], content: 'Students must follow the academy code.' },
        ],
        openedModalLore: [{ name: 'Moon Tower', category: 'location', content: 'A tall tower.' }],
    });
    assert.equal(result.scenarioName, 'Lunmere Academy');
    assert.equal(result.sourceSite, 'FixtureSite');
    assert.equal(result.entities.length, 2);
    assert.equal(result.rules.length, 1);
    assert.equal(result.createsConversationHistory, false);
});

test('NIF compatibility reads World Info/card lore only and ignores records/checkpoints/settings', () => {
    const result = extractScenarioContext({
        format: 'nexus-interchange',
        document: {
            metadata: { scenarioName: 'NIF scenario' },
            extensions: {
                scenarioImporter: {
                    characterCard: {
                        name: 'NIF character',
                        data: { character_book: { entries: [{ comment: 'Archive', category: 'location', content: 'A place.' }] } },
                    },
                },
            },
            lorebook: { entries: [{ comment: 'Rule entry', category: 'rule', content: 'No invented history.' }] },
        },
        records: [{ type: 'event', content: 'This must not be imported as a chat event.' }],
        checkpoints: [{ messages: ['not conversation history'] }],
        settings: { arbitrary: true },
    });
    assert.equal(result.scenarioName, 'NIF scenario');
    assert.equal(result.entities.length, 1);
    assert.equal(result.rules.length, 1);
    assert.equal(result.createsConversationHistory, false);
    assert.equal(JSON.stringify(result).includes('not conversation history'), false);
});

test('RisuAI CCv3 character book is recognized without executing or modifying custom scripts', () => {
    const scripts = [{ name: 'display', out: 'script stays package metadata' }];
    const card = {
        spec: 'chara_card_v3',
        data: {
            name: 'Risu character',
            character_book: { entries: [{ comment: 'Harbor', category: 'location', content: 'A harbor.' }] },
            extensions: { risuai: { customScripts: scripts } },
        },
    };
    const result = extractScenarioContext(card);
    assert.equal(result.entities[0].name, 'Harbor');
    assert.deepEqual(card.data.extensions.risuai.customScripts, scripts);
});

test('ICA v2 package manifest accepts safe inventories and preserves asset references', () => {
    const result = inspectIcaManifest({
        format: 'nexus-memory-ica-package',
        formatVersion: 2,
        scenario: { name: 'Package scenario' },
        files: {
            standardCard: 'scenario/standard.json',
            masterCard: 'scenario/master.json',
            worldInfo: 'scenario/world-info.json',
        },
        assets: [{
            id: 'asset-1',
            path: 'ica/assets/characters/mira.webp',
            category: 'character',
            assetType: 'character_avatar',
            mimeType: 'image/webp',
            byteLength: 123,
            checksum: { algorithm: 'CRC-32/ISO-HDLC', value: 'a1b2c3d4' },
        }],
    });
    assert.equal(result.formatVersion, 2);
    assert.equal(result.files.length, 3);
    assert.equal(result.assets[0].path, 'ica/assets/characters/mira.webp');
    assert.equal(result.assets[0].byteLength, 123);
});

test('ICA-only portrait manifest v1 is accepted but unsafe and duplicate paths are rejected', () => {
    const valid = inspectIcaManifest({
        format: 'nexus-memory-ica-assets',
        formatVersion: 1,
        files: [{ path: 'ica/manifest.json' }, { path: 'ica/assets/characters/portrait.webp' }],
        assets: [{ path: 'ica/assets/characters/portrait.webp', assetType: 'character_avatar' }],
    });
    assert.equal(valid.assets.length, 1);
    assert.throws(() => inspectIcaManifest({
        format: 'nexus-memory-ica-package',
        formatVersion: 2,
        files: ['../escape.json'],
    }), /Unsafe/);
    assert.throws(() => inspectIcaManifest({
        format: 'nexus-memory-ica-package',
        formatVersion: 2,
        files: ['same.json', 'same.json'],
    }), /Duplicate/);
});


test('lorebook trigger keywords are retained without an extension-imposed count limit', () => {
    const keys = Array.from({ length: 500 }, (_, index) => `trigger-${index}`);
    const result = extractScenarioContext({
        character_book: {
            entries: [{ comment: 'Large keyword entry', category: 'lore', keys, content: 'Keyword coverage fixture.' }],
        },
    });
    assert.equal(result.loreEntries[0].keys.length, 500);
    assert.equal(result.loreEntries[0].keys[499], 'trigger-499');
});
