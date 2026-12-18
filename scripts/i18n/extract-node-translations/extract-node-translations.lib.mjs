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
		addTextToMap(header, 'displayName', version.displayName);
		addTextToMap(header, 'description', version.description);

		if (hasDifferentDefaultName) {
			addTextToMap(header, 'defaultName', version.defaults?.name);
		}

		for (const property of version.properties ?? []) {
			collectProperty(property, nodeView, property.name);
		}
	}

	return { header: toTranslationEntries(header), nodeView: toTranslationEntries(nodeView) };
}

export function buildCredentialTranslationFile(credential) {
	const credentialTexts = new Map();

	for (const property of credential.properties) {
		collectProperty(property, credentialTexts, property.name);
	}

	return toTranslationEntries(credentialTexts);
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
			matchesCredentialFilters(credential, rules, version.name, credentialsByName),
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
function matchesCredentialFilters(
	credential,
	rules,
	nodeType,
	credentialsByName,
	visited = new Set(),
) {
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

		return matchesCredentialFilters(parent, rules, nodeType, credentialsByName, visited);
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
		content: buildNodeTranslationFile(nodeVersionsByType.get(type)),
	}));

	// Build the translation files of the credential types that the selected node types use.
	const credentialsByName = new Map(credentials.map((credential) => [credential.name, credential]));
	const nodeVersionsWithCredentials = includeCredentials ? selectedNodeVersions : [];
	const { names, missing } = findCredentialTypes(nodeVersionsWithCredentials, credentialsByName);
	const credentialFiles = names
		.map((name) => ({
			type: name,
			content: buildCredentialTranslationFile(credentialsByName.get(name)),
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
	};
}

/** Records an English text for a key. One key can have more than one English text. */
function addTextToMap(textsByKey, key, english) {
	if (typeof english !== 'string') {
		return;
	}

	if (!textsByKey.has(key)) {
		textsByKey.set(key, new Set());
	}
	textsByKey.get(key).add(english);
}

function toTranslationEntries(textsByKey) {
	const sortedTextsByKey = [...textsByKey.entries()].sort(([keyA], [keyB]) => {
		if (keyA < keyB) return -1;
		if (keyA > keyB) return 1;
		return 0;
	});

	const entries = sortedTextsByKey
		.map(([key, texts]) => [key, toEntryValue(texts)])
		.filter(([, value]) => value !== undefined);

	return Object.fromEntries(entries);
}

function toEntryValue(texts) {
	// Check for empty strings.
	const nonEmptyTexts = [...texts].filter((text) => text !== '').sort();
	if (nonEmptyTexts.length === 0) {
		return undefined;
	}

	// When there is only one text, use it as the value.
	const hasSingleText = nonEmptyTexts.length === 1 && texts.size === 1;
	if (hasSingleText) {
		return nonEmptyTexts[0];
	}

	// There are multiple texts, so use an object that maps each text to itself.
	return Object.fromEntries(nonEmptyTexts.map((text) => [text, text]));
}

function collectProperty(property, textsByKey, key) {
	addTextToMap(textsByKey, `${key}.displayName`, property.displayName);

	for (const field of PARAMETER_TEXT_FIELDS) {
		addTextToMap(textsByKey, `${key}.${field}`, property[field]);
	}

	for (const field of BUTTON_TEXT_FIELDS) {
		addTextToMap(textsByKey, `${key}.${field}`, property.typeOptions?.[field]);
	}

	for (const option of property.options ?? []) {
		// Option is INodePropertyCollection type
		if ('values' in option) {
			const optionsKey = `${key}.options.${option.name}`;
			addTextToMap(textsByKey, `${optionsKey}.displayName`, option.displayName);

			for (const value of option.values ?? []) {
				collectProperty(value, textsByKey, `${optionsKey}.values.${value.name}`);
			}
		} else if ('value' in option) {
			// Option is INodePropertyOptions type
			const optionsKey = `${key}.options.${option.value}`;
			addTextToMap(textsByKey, `${optionsKey}.displayName`, option.name);

			for (const field of OPTION_TEXT_FIELDS) {
				addTextToMap(textsByKey, `${optionsKey}.${field}`, option[field]);
			}
		} else {
			// Option is INodeProperties type, can be treated as a nested property.
			collectProperty(option, textsByKey, `${key}.options.${option.name}`);
		}
	}
}
