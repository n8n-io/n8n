import { TextCollector, collectPropertyTexts } from './collect-texts.mjs';

const HITL_TOOL_SUFFIX = 'HitlTool';
const TOOL_SUFFIX = 'Tool';
const MAX_SIMILAR_NODE_TYPES = 3;
const MAX_SIMILAR_DISTANCE = 3;

/**
 * Returns the translation files of the selected node types and of the credential types that they
 * use. Without requested types, every node type that is not a tool variant is selected.
 */
export function extractNodeTranslations({
	nodeDescriptions,
	credentialTypes,
	requestedTypes = [],
}) {
	const descriptionsByType = groupByNodeType(nodeDescriptions);
	const { types, triggerHints } = selectNodeTypes(requestedTypes, descriptionsByType);
	const selectedVersions = types.flatMap((type) => descriptionsByType.get(type));

	const nodeFiles = types.map((type) => ({
		type,
		content: buildNodeTranslationFile(descriptionsByType.get(type)),
	}));

	const credentialsByName = new Map(
		credentialTypes.map((credential) => [credential.name, credential]),
	);
	const { names, missing } = findCredentialTypes(selectedVersions, credentialsByName);
	const credentialFiles = names
		.map((name) => ({
			type: name,
			content: buildCredentialTranslationFile(credentialsByName.get(name)),
		}))
		.filter(({ content }) => Object.keys(content).length > 0);

	return {
		nodeFiles,
		credentialFiles,
		triggerHints,
		missingCredentialTypes: missing,
		keyCount: countKeys(nodeFiles, credentialFiles),
	};
}

export function buildNodeTranslationFile(versions) {
	const header = new TextCollector();
	const nodeView = new TextCollector();

	for (const version of versions) {
		header.add('displayName', version.displayName);
		header.add('description', version.description);
	}
	collectDefaultNameTexts(versions, header);

	for (const version of versions) {
		collectPropertyTexts(version.properties ?? [], nodeView);
	}

	return { header: header.toSortedEntries(), nodeView: nodeView.toSortedEntries() };
}

export function buildCredentialTranslationFile(credential) {
	const collector = new TextCollector();
	collectPropertyTexts(credential.properties ?? [], collector);
	return collector.toSortedEntries();
}

function groupByNodeType(nodeDescriptions) {
	const descriptionsByType = new Map();
	for (const description of nodeDescriptions) {
		if (!descriptionsByType.has(description.name)) descriptionsByType.set(description.name, []);
		descriptionsByType.get(description.name).push(description);
	}
	return descriptionsByType;
}

/**
 * Returns the base type of a tool variant, or undefined. n8n creates these copies at startup.
 * A real node type can end with "Tool" too, so only a base type that allows the copy makes a
 * tool variant.
 */
function findToolBaseType(type, descriptionsByType) {
	if (type.endsWith(HITL_TOOL_SUFFIX)) {
		const baseType = type.slice(0, -HITL_TOOL_SUFFIX.length);
		return descriptionsByType.has(baseType) ? baseType : undefined;
	}

	if (type.endsWith(TOOL_SUFFIX)) {
		const baseType = type.slice(0, -TOOL_SUFFIX.length);
		const baseVersions = descriptionsByType.get(baseType) ?? [];
		return baseVersions.some((version) => version.usableAsTool) ? baseType : undefined;
	}

	return undefined;
}

function selectNodeTypes(requestedTypes, descriptionsByType) {
	if (requestedTypes.length === 0) {
		const types = [...descriptionsByType.keys()]
			.filter((type) => findToolBaseType(type, descriptionsByType) === undefined)
			.sort();
		return { types, triggerHints: [] };
	}

	const uniqueTypes = [...new Set(requestedTypes)];
	for (const type of uniqueTypes) {
		validateRequestedType(type, descriptionsByType);
	}

	const triggerHints = uniqueTypes
		.map((type) => ({ type, triggerType: `${type}Trigger` }))
		.filter(
			({ triggerType }) =>
				descriptionsByType.has(triggerType) && !uniqueTypes.includes(triggerType),
		);

	return { types: uniqueTypes.sort(), triggerHints };
}

function validateRequestedType(type, descriptionsByType) {
	if (!descriptionsByType.has(type)) {
		throw new Error(unknownNodeTypeMessage(type, descriptionsByType.keys()));
	}

	const baseType = findToolBaseType(type, descriptionsByType);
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

// The script has no dependencies, so it cannot import a distance function.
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

/**
 * The key defaultName gives the name of a new node on the canvas. A version without it uses the
 * translated display name. That works only when the default name equals the display name in
 * every version, so the key is needed as soon as one version differs.
 */
function collectDefaultNameTexts(versions, headerCollector) {
	const hasDifferentDefaultName = versions.some(
		(version) =>
			typeof version.defaults?.name === 'string' && version.defaults.name !== version.displayName,
	);
	if (!hasDifferentDefaultName) return;

	for (const version of versions) {
		headerCollector.add('defaultName', version.defaults?.name);
	}
}

/**
 * The credential form shows the fields of parent types. The reader translates each type from its
 * own file, so each parent type needs a file too.
 */
function findCredentialTypes(versions, credentialsByName) {
	const pending = versions.flatMap((version) =>
		(version.credentials ?? []).map((reference) => reference.name),
	);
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

function countKeys(nodeFiles, credentialFiles) {
	const nodeKeyCount = nodeFiles.reduce(
		(count, { content }) =>
			count + Object.keys(content.header).length + Object.keys(content.nodeView).length,
		0,
	);
	const credentialKeyCount = credentialFiles.reduce(
		(count, { content }) => count + Object.keys(content).length,
		0,
	);

	return nodeKeyCount + credentialKeyCount;
}
