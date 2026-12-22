const ENTITY_CATEGORIES = new Set(['character', 'npc', 'person', 'location', 'place', 'faction', 'organization', 'monster', 'creature']);
const RULE_CATEGORIES = new Set(['rule', 'rules', 'system', 'mechanic', 'mechanics', 'guideline', 'guidelines', 'world rule', 'format', 'formatting']);

function asEntries(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') return Object.values(value);
    return [];
}

function textValue(...values) {
    for (const value of values) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
}

function stringList(value) {
    if (Array.isArray(value)) return value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
    if (typeof value === 'string' && value.trim()) return [value.trim()];
    return [];
}

function safePackagePath(path) {
    if (typeof path !== 'string' || !path.trim()) return false;
    const normalized = path.replaceAll('\\', '/');
    return !normalized.startsWith('/') && !/^[a-z]:/i.test(normalized)
        && normalized.split('/').every(part => part && part !== '.' && part !== '..');
}

export function inspectIcaManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        throw new Error('ICA manifest must be a JSON object.');
    }
    const supported = new Set(['nexus-memory-ica-package', 'nexus-memory-ica-assets']);
    if (!supported.has(manifest.format)) throw new Error('Unsupported ICA package manifest format.');
    if (manifest.formatVersion !== 2 && !(manifest.format === 'nexus-memory-ica-assets' && manifest.formatVersion === 1)) {
        throw new Error('Unsupported ICA manifest version.');
    }
    const files = Array.isArray(manifest.files)
        ? manifest.files
        : (manifest.files && typeof manifest.files === 'object'
            ? Object.entries(manifest.files).map(([key, value]) => typeof value === 'string' ? value : (value?.path ?? key))
            : []);
    const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
    const paths = new Set();
    for (const file of files) {
        const path = typeof file === 'string' ? file : file?.path;
        if (!safePackagePath(path)) throw new Error(`Unsafe ICA package path: ${String(path)}`);
        if (paths.has(path)) throw new Error(`Duplicate ICA package path: ${path}`);
        paths.add(path);
    }
    const cleanAssets = assets.map(asset => {
        if (!asset || typeof asset !== 'object' || !safePackagePath(asset.path)) {
            throw new Error('ICA asset entry has an invalid package-relative path.');
        }
        return {
            id: textValue(asset.id),
            path: asset.path,
            category: textValue(asset.category),
            assetType: textValue(asset.assetType),
            mimeType: textValue(asset.mimeType),
            label: textValue(asset.label),
            byteLength: Number.isFinite(Number(asset.byteLength)) ? Number(asset.byteLength) : null,
            checksum: asset.checksum && typeof asset.checksum === 'object'
                ? { algorithm: textValue(asset.checksum.algorithm), value: textValue(asset.checksum.value) }
                : null,
        };
    });
    return {
        format: manifest.format,
        formatVersion: manifest.formatVersion,
        scenarioName: textValue(manifest.scenario?.name),
        files: files.map(file => typeof file === 'string' ? file : file.path),
        assets: cleanAssets,
    };
}

function normalizeLoreEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const name = textValue(entry.comment, entry.name, entry.title, entry.entryName, entry.displayName, entry.id);
    const content = textValue(entry.content, entry.text, entry.description, entry.value, entry.body);
    const category = textValue(entry.category, entry.type, entry.role, entry.group, 'lore').toLowerCase();
    const keys = stringList(entry.keys ?? entry.key);
    const secondaryKeys = stringList(entry.secondary_keys ?? entry.secondaryKeys);
    if (!name && !content && !keys.length) return null;
    return {
        name: name || keys[0] || 'Untitled lore entry',
        category,
        content,
        keys,
        secondaryKeys,
        enabled: entry.enabled !== false,
        constant: entry.constant === true || entry.isConstant === true,
        selective: entry.selective === true,
        extensions: entry.extensions && typeof entry.extensions === 'object' ? entry.extensions : null,
    };
}

function collectLoreSources(input) {
    const data = input?.data && typeof input.data === 'object' ? input.data : input;
    const importerExtension = input?.extensions?.scenarioImporter
        ?? input?.document?.extensions?.scenarioImporter
        ?? data?.extensions?.scenarioImporter
        ?? {};
    const sourcePayload = importerExtension.sourcePayload ?? {};
    const chatPayload = importerExtension.chatPayload ?? {};
    const apiMain = input?.apiMain ?? sourcePayload?.apiMain ?? sourcePayload?.data ?? {};
    const candidates = [
        data?.character_book?.entries,
        input?.character_book?.entries,
        input?.characterCard?.data?.character_book?.entries,
        input?.card?.data?.character_book?.entries,
        input?.extensions?.scenarioImporter?.characterCard?.data?.character_book?.entries,
        input?.document?.extensions?.scenarioImporter?.characterCard?.data?.character_book?.entries,
        data?.worldInfo?.entries,
        input?.worldInfo?.entries,
        input?.entries,
        input?.fullLoreAndCharacters,
        input?.openedModalLore,
        input?.lorebook?.entries,
        input?.lorebook?.entries,
        input?.document?.lorebook?.entries,
        sourcePayload?.fullLoreAndCharacters,
        sourcePayload?.openedModalLore,
        chatPayload?.fullLoreAndCharacters,
        chatPayload?.openedModalLore,
        apiMain?.lore_pieces,
        apiMain?.lorePieces,
        apiMain?.story_cards,
        apiMain?.storyCards,
        apiMain?.lore,
        apiMain?.loreEntries,
        apiMain?.worldInfo,
        apiMain?.world_info,
        apiMain?.characters,
        apiMain?.locations,
        apiMain?.factions,
        apiMain?.rules,
        apiMain?.monsters,
    ];
    return candidates.flatMap(asEntries);
}

export function extractScenarioContext(input) {
    let source = input;
    if (typeof source === 'string') {
        try { source = JSON.parse(source); } catch { throw new Error('Scenario data is not valid JSON.'); }
    }
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
        throw new Error('Scenario data must be a JSON object.');
    }

    const importerExtension = source?.extensions?.scenarioImporter
        ?? source?.document?.extensions?.scenarioImporter
        ?? source?.data?.extensions?.scenarioImporter
        ?? {};
    const card = importerExtension.characterCard ?? source.characterCard ?? source.card ?? source;
    const cardData = card?.data ?? card;
    const root = source.scenarioRoot ?? importerExtension.sourcePayload?.scenarioRoot ?? {};
    const scenarioName = textValue(
        source.exportMeta?.title,
        source.exportMeta?.name,
        source.metadata?.scenarioName,
        source.document?.metadata?.scenarioName,
        root.title,
        card?.name,
        cardData?.name,
        source.scenarioName,
    );

    const seen = new Set();
    const loreEntries = [];
    for (const raw of collectLoreSources(source)) {
        const entry = normalizeLoreEntry(raw);
        if (!entry) continue;
        const key = [entry.category, entry.name.toLowerCase(), entry.content].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        loreEntries.push(entry);
    }

    const entities = [];
    const rules = [];
    for (const entry of loreEntries) {
        if (ENTITY_CATEGORIES.has(entry.category)) entities.push(entry);
        if (RULE_CATEGORIES.has(entry.category)) rules.push(entry);
    }

    let packageInfo = null;
    const manifest = source.manifest ?? source.icaManifest ?? (
        ['nexus-memory-ica-package', 'nexus-memory-ica-assets'].includes(source.format) ? source : null
    );
    if (manifest) packageInfo = inspectIcaManifest(manifest);

    // NIF records/checkpoints/settings are intentionally not imported into
    // ChapterBuilder. Only the character card and World Info/lorebook are
    // inspected for narrative awareness; scenario data never creates history.
    return {
        scenarioName,
        sourceSite: textValue(source.exportMeta?.site, source.source?.platform, source.document?.metadata?.sourceSite),
        characterName: textValue(card?.name, cardData?.name, source.characterName),
        description: textValue(cardData?.description, root.description),
        firstMessage: textValue(cardData?.first_mes, root.customGreeting, root.greeting, root.first_message),
        loreEntries,
        entities,
        rules,
        packageInfo,
        createsConversationHistory: false,
    };
}

export function buildNarrativeHints(scenarioContext, maxChars = 2400) {
    if (!scenarioContext || typeof scenarioContext !== 'object') return '';
    const lines = [];
    if (scenarioContext.scenarioName) lines.push(`Scenario: ${scenarioContext.scenarioName}`);
    if (scenarioContext.characterName) lines.push(`Primary character: ${scenarioContext.characterName}`);
    if (scenarioContext.description) lines.push(`Scenario background: ${scenarioContext.description.slice(0, 500)}`);
    const entityNames = [...new Set((scenarioContext.entities ?? []).flatMap(entry => [entry.name, ...entry.keys]).filter(Boolean))];
    if (entityNames.length) lines.push(`Known entities/places (awareness only): ${entityNames.join(', ')}`);
    const ruleNames = [...new Set((scenarioContext.rules ?? []).map(entry => entry.name).filter(Boolean))];
    if (ruleNames.length) lines.push(`Relevant world/rule references: ${ruleNames.join(', ')}`);
    const ruleDetails = (scenarioContext.rules ?? []).map(entry => entry.content ? `${entry.name}: ${entry.content.slice(0, 220)}` : '').filter(Boolean);
    if (ruleDetails.length) lines.push(`Rule context: ${ruleDetails.join(' | ')}`);
    return lines.join('\n').slice(0, Math.max(0, maxChars));
}
