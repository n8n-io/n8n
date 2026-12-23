export const USAGE =
	'Usage: node scripts/i18n/extract-node-translations/extract-node-translations.mjs --nodes <nodes.json> [--includeCredentials --credentials <credentials.json>] [--node <node type> ...] --output <folder>\n';

const HITL_TOOL_SUFFIX = 'HitlTool';
const TOOL_SUFFIX = 'Tool';
const MAX_SIMILAR_NODE_TYPES = 3;
const MAX_SIMILAR_DISTANCE = 3;

// The constants below copy the key rules of packages/cli/src/services/locales/node-translations.ts.
// The script runs from a checkout without a build, so it cannot import the TypeScript reader.
// Keep these rules the same as the reader.

const PARAMETER_TEXT_FIELDS = ['description', 'placeholder', 'hint'];
const OPTION_TEXT_FIELDS = ['description', 'action'];
const BUTTON_TEXT_FIELDS = ['multipleValueButtonText', 'addOptionalFieldButtonText'];

function groupByNodeType(nodes) {
	const nodeVersionsByType = new Map();

	for (const version of nodes) {
		if (!nodeVersionsByType.has(version.name)) {
			nodeVersionsByType.set(version.name, []);
		}
		nodeVersionsByType.get(version.name).push(version);
	}

	return nodeVersionsByType;
}

function selectNodeTypes(requestedNodes, nodeVersionsByType) {
	if (requestedNodes.length === 0) {
		const types = findSelectableNodeTypes(nodeVersionsByType).sort();
		return { types, triggerHints: [] };
	}

	const uniqueTypes = [...new Set(requestedNodes)];
	for (const type of uniqueTypes) {
		validateRequestedType(type, nodeVersionsByType);
	}

	const triggerHints = uniqueTypes
		.map((type) => ({ type, triggerType: `${type}Trigger` }))
		.filter(
			({ triggerType }) =>
				nodeVersionsByType.has(triggerType) && !uniqueTypes.includes(triggerType),
		);

	return { types: uniqueTypes.sort(), triggerHints };
}

/** The node types that the operator can select. Tool variants are not selectable. */
function findSelectableNodeTypes(nodeVersionsByType) {
	return [...nodeVersionsByType.keys()].filter(
		(type) => findToolBaseType(type, nodeVersionsByType) === undefined,
	);
}

function validateRequestedType(type, nodeVersionsByType) {
	if (!nodeVersionsByType.has(type)) {
		throw new Error(unknownNodeTypeMessage(type, findSelectableNodeTypes(nodeVersionsByType)));
	}

	const baseType = findToolBaseType(type, nodeVersionsByType);
	if (baseType !== undefined) {
		throw new Error(
			`"${type}" is the tool variant of "${baseType}". Tool variants stay in English. Select "${baseType}" instead.`,
		);
	}
}

function unknownNodeTypeMessage(type, knownTypes) {
	const similarTypes = findSimilarNodeTypes(type, knownTypes);
	if (similarTypes.length === 0) {
		return `Unknown node type "${type}". Check the node types in nodes.json.`;
	}
	return `Unknown node type "${type}". Similar node types: ${similarTypes.join(', ')}.`;
}

/** Compares the local names, so a typing error in the package prefix does not hide a match. */
function findSimilarNodeTypes(requestedType, knownTypes) {
	const requestedName = toLocalName(requestedType);

	return [...knownTypes]
		.sort()
		.map((type) => {
			const knownName = toLocalName(type);
			return {
				type,
				distance: levenshteinDistance(requestedName, knownName),
				containsRequested: knownName.includes(requestedName),
			};
		})
		.filter(
			({ distance, containsRequested }) => distance <= MAX_SIMILAR_DISTANCE || containsRequested,
		)
		.sort((a, b) => a.distance - b.distance)
		.slice(0, MAX_SIMILAR_NODE_TYPES)
		.map(({ type }) => type);
}

function toLocalName(type) {
	return type.slice(type.lastIndexOf('.') + 1).toLowerCase();
}

function levenshteinDistance(a, b) {
	let previousRow = Array.from({ length: b.length + 1 }, (_, index) => index);

	for (let i = 1; i <= a.length; i++) {
		const currentRow = [i];
		for (let j = 1; j <= b.length; j++) {
			const substitutionCost = a[i - 1] === b[j - 1] ? 0 : 1;
			currentRow[j] = Math.min(
				previousRow[j] + 1,
				currentRow[j - 1] + 1,
				previousRow[j - 1] + substitutionCost,
			);
		}
		previousRow = currentRow;
	}

	return previousRow[b.length];
}

export function buildNodeTranslationFile(versions) {
	const header = new Map();
	const nodeView = new Map();

	// Differing default names will be added to the header for translation.
	const hasDifferentDefaultName = versions.some(
		(version) =>
			typeof version.defaults?.name === 'string' && version.defaults.name !== version.displayName,
	);

	// Gather the header and parameter texts from each version.
	for (const version of versions) {
		// A version can be a number or a list of numbers.
		let versionRank = 0;
		if (Array.isArray(version.version)) {
			versionRank = Math.max(...version.version);
		} else if (typeof version.version === 'number') {
			versionRank = version.version;
		}

		const headerSource = { contexts: [], versionRank };
		addTextToMap({
			textsByKey: header,
			key: 'displayName',
			english: version.displayName,
			source: headerSource,
		});
		addTextToMap({
			textsByKey: header,
			key: 'description',
			english: version.description,
			source: headerSource,
		});

		if (hasDifferentDefaultName) {
			addTextToMap({
				textsByKey: header,
				key: 'defaultName',
				english: version.defaults?.name,
				source: headerSource,
			});
		}

		for (const property of version.properties ?? []) {
			const source = { name: property.name, contexts: toContextPrefixes(property), versionRank };
			collectProperty({ property, textsByKey: nodeView, key: property.name, source });
		}
	}

	const headerEntries = toTranslationEntries(header);
	const nodeViewEntries = toTranslationEntries(nodeView);

	return {
		content: { header: headerEntries.entries, nodeView: nodeViewEntries.entries },
		conflicts: [
			...headerEntries.conflicts.map((conflict) => ({
				...conflict,
				key: `header.${conflict.key}`,
			})),
			...nodeViewEntries.conflicts,
		],
	};
}

export function buildCredentialTranslationFile(credential) {
	const credentialTexts = new Map();

	// A credential type has no versions, and its parameters have no resource or operation.
	const source = { contexts: [], versionRank: 0 };
	for (const property of credential.properties) {
		collectProperty({ property, textsByKey: credentialTexts, key: property.name, source });
	}

	const { entries, conflicts } = toTranslationEntries(credentialTexts);

	return { content: entries, conflicts };
}

/**
 * Returns the base type of a tool variant, or undefined. n8n creates these copies at startup.
 * A real node type can end with "Tool" too, so only a base type that allows the copy makes a
 * tool variant.
 */
function findToolBaseType(type, nodeVersionsByType) {
	if (type.endsWith(HITL_TOOL_SUFFIX)) {
		const baseType = type.slice(0, -HITL_TOOL_SUFFIX.length);
		return nodeVersionsByType.has(baseType) ? baseType : undefined;
	}

	if (type.endsWith(TOOL_SUFFIX)) {
		const baseType = type.slice(0, -TOOL_SUFFIX.length);
		const baseVersions = nodeVersionsByType.get(baseType) ?? [];
		return baseVersions.some((version) => version.usableAsTool) ? baseType : undefined;
	}

	return undefined;
}

/**
 * The credential form shows the fields of parent types. The reader translates each type from its
 * own file, so each parent type needs a file too.
 */
function findCredentialTypes(versions, credentialsByName) {
	const pending = versions.flatMap((version) => [
		...(version.credentials ?? []).map((reference) => reference.name),
		...findSelectableCredentialTypes(version, credentialsByName),
	]);
	const visited = new Set();
	const names = [];
	const missing = [];

	while (pending.length > 0) {
		const name = pending.pop();
		if (visited.has(name)) continue;
		visited.add(name);

		const credential = credentialsByName.get(name);
		if (!credential) {
			missing.push(name);
			continue;
		}

		names.push(name);
		pending.push(...(credential.extends ?? []));
	}

	return { names: names.sort(), missing: missing.sort() };
}

/**
 * A credentialsSelect parameter, such as the credential type of the HTTP Request node, does not
 * list credential types. It has filters, and the user can pick each credential type that matches.
 * Each of these types can open its credential form, so each needs a file.
 */
function findSelectableCredentialTypes(version, credentialsByName) {
	const filters = collectCredentialFilters(version.properties ?? []);
	if (filters.length === 0) return [];

	const rules = parseCredentialFilters(filters);

	return [...credentialsByName.values()]
		.filter((credential) =>
			matchesCredentialFilters({ credential, rules, nodeType: version.name, credentialsByName }),
		)
		.map(({ name }) => name);
}

function collectCredentialFilters(properties) {
	return properties.flatMap((property) => [
		...(property.type === 'credentialsSelect' ? (property.credentialTypes ?? []) : []),
		...collectNestedCredentialFilters(property.options ?? []),
	]);
}

function collectNestedCredentialFilters(options) {
	return options.flatMap((option) => {
		if ('values' in option) return collectCredentialFilters(option.values ?? []);
		if ('value' in option) return [];
		return collectCredentialFilters([option]);
	});
}

function parseCredentialFilters(filters) {
	const namesWithPrefix = (prefix) =>
		filters
			.filter((filter) => filter.startsWith(prefix))
			.map((filter) => filter.slice(prefix.length));

	return { fields: namesWithPrefix('has:'), parentTypes: namesWithPrefix('extends:') };
}

/**
 * This copies the rules of `isCredentialTypeSupported` in the editor. Keep these rules the same
 * as the editor, so that the script finds each credential type that the editor lists.
 */
function matchesCredentialFilters({
	credential,
	rules,
	nodeType,
	credentialsByName,
	visited = new Set(),
}) {
	if (credential.hidden) return false;

	const isRestrictedToOtherNodes =
		credential.restrictToSupportedNodes && !credential.supportedNodes?.includes(nodeType);
	if (isRestrictedToOtherNodes) return false;

	const hasMatchingField = rules.fields.some((field) => {
		if (credential[field] === undefined) return false;

		// A generic credential belongs in the generic list, not in the list of predefined types.
		return !(field === 'authenticate' && credential.genericAuth === true);
	});
	if (hasMatchingField) return true;

	const parentNames = credential.extends ?? [];
	if (parentNames.some((parentName) => rules.parentTypes.includes(parentName))) return true;
	if (rules.parentTypes.length === 0) return false;

	visited.add(credential.name);

	return parentNames.some((parentName) => {
		const parent = credentialsByName.get(parentName);
		if (!parent || visited.has(parentName)) return false;

		return matchesCredentialFilters({
			credential: parent,
			rules,
			nodeType,
			credentialsByName,
			visited,
		});
	});
}

/**
 * Returns the translation files of the selected node types. With `includeCredentials`, it also
 * returns the files of the credential types that these nodes use. Without requested nodes, every
 * node type that is not a tool variant is selected.
 */
export function extractNodeTranslations({
	nodes,
	credentials = [],
	requestedNodes = [],
	includeCredentials = false,
}) {
	// Group the versions of each node type together, keyed on the node name.
	const nodeVersionsByType = groupByNodeType(nodes);

	// Build the translation files of the selected node types.
	const { types, triggerHints } = selectNodeTypes(requestedNodes, nodeVersionsByType);
	const selectedNodeVersions = types.flatMap((type) => nodeVersionsByType.get(type));

	const nodeFiles = types.map((type) => ({
		type,
		...buildNodeTranslationFile(nodeVersionsByType.get(type)),
	}));

	// Build the translation files of the credential types that the selected node types use.
	const credentialsByName = new Map(credentials.map((credential) => [credential.name, credential]));
	const nodeVersionsWithCredentials = includeCredentials ? selectedNodeVersions : [];
	const { names, missing } = findCredentialTypes(nodeVersionsWithCredentials, credentialsByName);
	const credentialFiles = names
		.map((name) => ({
			type: name,
			...buildCredentialTranslationFile(credentialsByName.get(name)),
		}))
		.filter(({ content }) => Object.keys(content).length > 0);

	// Count the keys in the node and credential files to report back to the user.
	const nodeKeyCount = nodeFiles.reduce(
		(count, { content }) =>
			count + Object.keys(content.header).length + Object.keys(content.nodeView).length,
		0,
	);
	const credentialKeyCount = credentialFiles.reduce(
		(count, { content }) => count + Object.keys(content).length,
		0,
	);

	return {
		nodeFiles,
		credentialFiles,
		triggerHints,
		missingCredentialTypes: missing,
		keyCount: nodeKeyCount + credentialKeyCount,
		conflicts: [
			...nodeFiles.flatMap(toFileConflicts('nodes')),
			...credentialFiles.flatMap(toFileConflicts('credentials')),
		],
	};
}

function toFileConflicts(folder) {
	return ({ type, conflicts }) =>
		conflicts.map((conflict) => ({ file: `${folder}/${type}.json`, ...conflict }));
}

/**
 * Records an English text for a key. One key can have more than one English text, for example
 * from different versions of a node.
 *
 * @param source The name and the contexts of the parameter, and the version rank of the node.
 */
function addTextToMap({ textsByKey, key, english, source }) {
	if (typeof english !== 'string') {
		return;
	}

	if (!textsByKey.has(key)) {
		textsByKey.set(key, []);
	}
	textsByKey.get(key).push({ english, source });
}

/**
 * Returns the keys of a parameter for its resources and operations. This copies `keysOfParameter`
 * of the reader. A value with a dot gives no key, because the reader cannot read it.
 */
function toContextPrefixes(property) {
	const { name } = property;
	const show = property.displayOptions?.show;
	const valuesOf = (field) =>
		(show?.[field] ?? []).filter((value) => typeof value === 'string' && !value.includes('.'));
	const resources = valuesOf('resource');
	const operations = valuesOf('operation');

	return [
		...resources.flatMap((resource) =>
			operations.map((operation) => `${name}.resource.${resource}.operation.${operation}`),
		),
		...resources.map((resource) => `${name}.resource.${resource}`),
		...operations.map((operation) => `${name}.operation.${operation}`),
	];
}

function toTranslationEntries(textsByKey) {
	const entries = new Map();
	const conflicts = [];

	for (const [key, occurrences] of textsByKey) {
		const { texts, englishTexts } = resolveTexts(key, occurrences);
		for (const [textKey, text] of texts) {
			entries.set(textKey, text);
		}
		if (englishTexts.length > 0) conflicts.push({ key, englishTexts });
	}

	const sortedKeys = [...entries.keys()].sort();

	return {
		entries: Object.fromEntries(sortedKeys.map((key) => [key, entries.get(key)])),
		conflicts,
	};
}

/**
 * Chooses the entries of one key. An entry is a string, because the reader ignores any other
 * value. The reader gives a text the first of its keys that has an entry: the keys with a
 * resource or an operation, then the key without one.
 *
 * The key without a context gets the most common text of the newest version. A text that differs
 * gets a key with the resource or the operation of its parameter. The script uses the broadest
 * such key that fixes the text and changes no other text.
 *
 * Some texts no key can reach. This is a conflict. The key without a context would then show a
 * text in a place that has a different English text. So a conflict has no key without a context,
 * and `englishTexts` lists the English texts of the key.
 */
function resolveTexts(key, occurrences) {
	const differentTexts = new Set(occurrences.map(({ english }) => english));
	if (differentTexts.size === 1) {
		const [english] = differentTexts;
		return { texts: new Map(english === '' ? [] : [[key, english]]), englishTexts: [] };
	}

	const newestFirst = [...occurrences].sort((a, b) => {
		if (a.source.versionRank !== b.source.versionRank)
			return b.source.versionRank - a.source.versionRank;
		return a.english < b.english ? -1 : Number(a.english > b.english);
	});
	const texts = new Map([[key, findBaseText(newestFirst)]]);

	const toReaderKeys = ({ source }) =>
		source.contexts.map((context) => `${context}${key.slice(source.name.length)}`);
	const textOfReader = (occurrence) => {
		const readerKey = [...toReaderKeys(occurrence), key].find((candidate) => texts.has(candidate));
		return texts.get(readerKey);
	};
	const findWrongOccurrences = () =>
		new Set(occurrences.filter((occurrence) => textOfReader(occurrence) !== occurrence.english));

	for (const occurrence of newestFirst) {
		// An empty text never gets a key, because an empty entry means no translation.
		if (occurrence.english === '' || textOfReader(occurrence) === occurrence.english) continue;

		// The broadest key has the fewest parts. The reader tries the keys with more parts first.
		const broadestFirst = toReaderKeys(occurrence).sort(
			(a, b) => a.split('.').length - b.split('.').length,
		);
		for (const contextKey of broadestFirst) {
			if (texts.has(contextKey)) continue;

			const wrongBefore = findWrongOccurrences();
			texts.set(contextKey, occurrence.english);
			const wrongAfter = findWrongOccurrences();
			const fixesOccurrence = !wrongAfter.has(occurrence);
			const changesOthers = [...wrongAfter].some((wrong) => !wrongBefore.has(wrong));
			if (fixesOccurrence && !changesOthers) break;
			texts.delete(contextKey);
		}
	}

	if (findWrongOccurrences().size === 0) return { texts, englishTexts: [] };

	// Without this key, each text that has no key of its own shows its English text. A key with a
	// context that gives a wrong text to an occurrence is removed too, until no occurrence is wrong.
	texts.delete(key);
	const findContextKeyOfWrongText = () =>
		occurrences
			.map((occurrence) => ({
				occurrence,
				readerKey: toReaderKeys(occurrence).find((candidate) => texts.has(candidate)),
			}))
			.find(
				({ occurrence, readerKey }) => readerKey && texts.get(readerKey) !== occurrence.english,
			);
	for (let found = findContextKeyOfWrongText(); found; found = findContextKeyOfWrongText()) {
		texts.delete(found.readerKey);
	}

	const englishTexts = [...differentTexts].filter((english) => english !== '').sort();

	return { texts, englishTexts };
}

/** Returns the most common text of the newest version that has a text. */
function findBaseText(newestFirst) {
	const newestVersionRankWithText = newestFirst.find(({ english }) => english !== '').source
		.versionRank;
	const counts = new Map();
	for (const { english, source } of newestFirst) {
		if (source.versionRank !== newestVersionRankWithText || english === '') continue;
		counts.set(english, (counts.get(english) ?? 0) + 1);
	}

	// A tie goes to the text that is first in sorted order.
	return [...counts.entries()].sort(([textA, countA], [textB, countB]) => {
		if (countA !== countB) return countB - countA;
		return textA < textB ? -1 : Number(textA > textB);
	})[0][0];
}

function collectProperty({ property, textsByKey, key, source }) {
	addTextToMap({ textsByKey, key: `${key}.displayName`, english: property.displayName, source });

	for (const field of PARAMETER_TEXT_FIELDS) {
		addTextToMap({ textsByKey, key: `${key}.${field}`, english: property[field], source });
	}

	for (const field of BUTTON_TEXT_FIELDS) {
		addTextToMap({
			textsByKey,
			key: `${key}.${field}`,
			english: property.typeOptions?.[field],
			source,
		});
	}

	for (const option of property.options ?? []) {
		// Option is INodePropertyCollection type
		if ('values' in option) {
			const optionsKey = `${key}.options.${option.name}`;
			addTextToMap({
				textsByKey,
				key: `${optionsKey}.displayName`,
				english: option.displayName,
				source,
			});

			for (const value of option.values ?? []) {
				collectProperty({
					property: value,
					textsByKey,
					key: `${optionsKey}.values.${value.name}`,
					source,
				});
			}
		} else if ('value' in option) {
			// Option is INodePropertyOptions type
			const optionsKey = `${key}.options.${option.value}`;
			addTextToMap({ textsByKey, key: `${optionsKey}.displayName`, english: option.name, source });

			for (const field of OPTION_TEXT_FIELDS) {
				addTextToMap({ textsByKey, key: `${optionsKey}.${field}`, english: option[field], source });
			}
		} else {
			// Option is INodeProperties type, can be treated as a nested property.
			collectProperty({
				property: option,
				textsByKey,
				key: `${key}.options.${option.name}`,
				source,
			});
		}
	}
}
