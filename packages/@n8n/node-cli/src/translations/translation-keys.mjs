// These rules copy the key rules of packages/cli/src/services/locales/node-translations.ts.
// The file has no imports, so scripts/i18n/extract-node-translations runs it without a build.
// Keep these rules the same as the reader.

const PARAMETER_TEXT_FIELDS = ['description', 'placeholder', 'hint'];
const OPTION_TEXT_FIELDS = ['description', 'action'];
const BUTTON_TEXT_FIELDS = ['multipleValueButtonText', 'addOptionalFieldButtonText'];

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
