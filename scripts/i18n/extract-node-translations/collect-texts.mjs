// This file copies the key rules of packages/cli/src/services/locales/node-translations.ts.
// The script runs from a checkout without a build, so it cannot import the TypeScript reader.
// Keep these rules the same as the reader.

export const PARAMETER_TEXT_FIELDS = ['description', 'placeholder', 'hint'];
export const OPTION_TEXT_FIELDS = ['description', 'action'];
export const BUTTON_TEXT_FIELDS = ['multipleValueButtonText', 'addOptionalFieldButtonText'];

/** Collects the English texts of each key. One key can have more than one English text. */
export class TextCollector {
	#textsByKey = new Map();

	add(key, english) {
		if (typeof english !== 'string') {
			return;
		}

		if (!this.#textsByKey.has(key)) {
			this.#textsByKey.set(key, new Set());
		}
		this.#textsByKey.get(key).add(english);
	}

	toSortedEntries() {
		const keys = [...this.#textsByKey.keys()].sort();
		const entries = keys
			.map((key) => [key, toEntryValue(this.#textsByKey.get(key))])
			.filter(([, value]) => value !== undefined);

		return Object.fromEntries(entries);
	}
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

export function collectPropertyTexts(properties, collector) {
	for (const property of properties) {
		collectProperty(property, collector, property.name);
	}
}

function collectProperty(property, collector, key) {
	collector.add(`${key}.displayName`, property.displayName);
	for (const field of PARAMETER_TEXT_FIELDS) {
		collector.add(`${key}.${field}`, property[field]);
	}
	for (const field of BUTTON_TEXT_FIELDS) {
		collector.add(`${key}.${field}`, property.typeOptions?.[field]);
	}

	for (const option of property.options ?? []) {
		collectOption(option, collector, key);
	}
}

function collectOption(option, collector, parameterKey) {
	if ('values' in option) {
		const key = `${parameterKey}.options.${option.name}`;
		collector.add(`${key}.displayName`, option.displayName);
		for (const value of option.values ?? []) {
			collectProperty(value, collector, `${key}.values.${value.name}`);
		}
		return;
	}

	if ('value' in option) {
		const key = `${parameterKey}.options.${option.value}`;
		collector.add(`${key}.displayName`, option.name);
		for (const field of OPTION_TEXT_FIELDS) {
			collector.add(`${key}.${field}`, option[field]);
		}
		return;
	}

	collectProperty(option, collector, `${parameterKey}.options.${option.name}`);
}
