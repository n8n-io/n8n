import { isRecord } from '@n8n/utils/is-record';
import type {
	ICredentialType,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyOptions,
	INodeTypeDescription,
} from 'n8n-workflow';

/** The content of one node file. Each value is a string, or an object with English text as key. */
export type NodeTranslationFile = {
	header: Record<string, unknown>;
	nodeView: Record<string, unknown>;
};

/** The content of one credential file, with the same values as `nodeView`. */
export type CredentialTranslationFile = Record<string, unknown>;

export type LocaleTranslationFiles = {
	nodes: Map<string, NodeTranslationFile>;
	credentials: Map<string, CredentialTranslationFile>;
};

export type TranslationSummary = {
	/** Files that match no node or credential type, relative to the language folder. */
	unmatchedFiles: string[];
	/** Count of keys that match no parameter. */
	unmatchedKeys: number;
	/** Count of object entries whose English text no parameter has. */
	unmatchedEnglishTexts: number;
};

export const toNodeTranslationFile = (content: Record<string, unknown>): NodeTranslationFile => ({
	header: isRecord(content.header) ? content.header : {},
	nodeView: isRecord(content.nodeView) ? content.nodeView : {},
});

/**
 * Reads the translation file of a node package, which holds one entry for each node and each
 * credential type of the package. The keys are names without the package name.
 *
 * @returns The entries, or the reason why the content does not have the expected shape.
 */
export function parsePackageTranslationFile(
	content: Record<string, unknown>,
): LocaleTranslationFiles | string {
	const files: LocaleTranslationFiles = { nodes: new Map(), credentials: new Map() };

	for (const section of ['nodes', 'credentials'] as const) {
		const entries = content[section] ?? {};
		if (!isRecord(entries)) return `"${section}" is not an object`;

		for (const [name, entry] of Object.entries(entries)) {
			if (!isRecord(entry)) return `"${section}.${name}" is not an object`;

			if (section === 'credentials') {
				files.credentials.set(name, entry);
				continue;
			}

			for (const part of ['header', 'nodeView'] as const) {
				if (entry[part] !== undefined && !isRecord(entry[part])) {
					return `"${section}.${name}.${part}" is not an object`;
				}
			}
			files.nodes.set(name, toNodeTranslationFile(entry));
		}
	}

	return files;
}

/**
 * Returns the files of the operator and of the node packages for one language. A file of the
 * operator replaces the entry of a package for the same type as a whole.
 */
export const mergeTranslationFiles = (
	operator: LocaleTranslationFiles,
	packages: LocaleTranslationFiles,
): LocaleTranslationFiles => ({
	nodes: new Map([...packages.nodes, ...operator.nodes]),
	credentials: new Map([...packages.credentials, ...operator.credentials]),
});

/** Looks up the translations of one file section and records which entries a text used. */
class TextTranslations {
	private readonly usedKeys = new Set<string>();

	private readonly usedEnglishTexts = new Map<string, Set<string>>();

	constructor(private readonly entries: Record<string, unknown>) {}

	/** Returns the English text if the section has no translation for it. */
	translate(key: string, english: string): string {
		if (!Object.hasOwn(this.entries, key)) return english;
		const entry = this.entries[key];

		if (typeof entry === 'string') {
			this.usedKeys.add(key);
			return entry === '' ? english : entry;
		}
		if (!isRecord(entry)) return english;

		this.usedKeys.add(key);
		if (!Object.hasOwn(entry, english)) return english;
		const translation = entry[english];
		if (typeof translation !== 'string') return english;

		const used = this.usedEnglishTexts.get(key) ?? new Set<string>();
		this.usedEnglishTexts.set(key, used.add(english));
		return translation === '' ? english : translation;
	}

	countUnmatched(): { keys: number; englishTexts: number } {
		let keys = 0;
		let englishTexts = 0;

		for (const [key, entry] of Object.entries(this.entries)) {
			if (!this.usedKeys.has(key)) {
				keys++;
			} else if (isRecord(entry)) {
				englishTexts += Object.keys(entry).length - (this.usedEnglishTexts.get(key)?.size ?? 0);
			}
		}

		return { keys, englishTexts };
	}
}

type ParameterOption = INodePropertyOptions | INodeProperties | INodePropertyCollection;

const PARAMETER_TEXT_FIELDS = ['description', 'placeholder', 'hint'] as const;
const OPTION_TEXT_FIELDS = ['description', 'action'] as const;
const BUTTON_TEXT_FIELDS = ['multipleValueButtonText', 'addOptionalFieldButtonText'] as const;

function translateOption(
	option: ParameterOption,
	translations: TextTranslations,
	parameterKey: string,
): ParameterOption {
	// A group of a fixed collection
	if ('values' in option) {
		const key = `${parameterKey}.options.${option.name}`;
		return {
			...option,
			displayName: translations.translate(`${key}.displayName`, option.displayName),
			values: translateProperties(option.values, translations, `${key}.values.`),
		};
	}

	// An entry of a dropdown
	if ('value' in option) {
		const key = `${parameterKey}.options.${option.value}`;
		const translated = {
			...option,
			name: translations.translate(`${key}.displayName`, option.name),
		};
		for (const field of OPTION_TEXT_FIELDS) {
			const english = option[field];
			if (english !== undefined)
				translated[field] = translations.translate(`${key}.${field}`, english);
		}
		return translated;
	}

	// A field of a collection
	return translateProperty(option, translations, `${parameterKey}.options.${option.name}`);
}

function translateProperty(
	property: INodeProperties,
	translations: TextTranslations,
	key: string,
): INodeProperties {
	const translated = {
		...property,
		displayName: translations.translate(`${key}.displayName`, property.displayName),
	};

	for (const field of PARAMETER_TEXT_FIELDS) {
		const english = property[field];
		if (english !== undefined)
			translated[field] = translations.translate(`${key}.${field}`, english);
	}

	const { typeOptions } = property;
	if (typeOptions) {
		const translatedTypeOptions = { ...typeOptions };
		for (const field of BUTTON_TEXT_FIELDS) {
			const english = typeOptions[field];
			if (english !== undefined) {
				translatedTypeOptions[field] = translations.translate(`${key}.${field}`, english);
			}
		}
		translated.typeOptions = translatedTypeOptions;
	}

	if (property.options) {
		translated.options = property.options.map((option) =>
			translateOption(option, translations, key),
		);
	}

	return translated;
}

/**
 * Returns copies with translated text. A parameter name or an option value never changes,
 * because workflows store them.
 */
function translateProperties(
	properties: INodeProperties[],
	translations: TextTranslations,
	keyPrefix = '',
): INodeProperties[] {
	return properties.map((property) =>
		translateProperty(property, translations, `${keyPrefix}${property.name}`),
	);
}

/**
 * Applies the translation files of one language to descriptions. It records which files and
 * entries it used, so one instance gives the summary of one pass over all descriptions.
 */
export class DescriptionTranslator {
	private readonly usedNodes = new Map<
		string,
		{ header: TextTranslations; nodeView: TextTranslations }
	>();

	private readonly usedCredentials = new Map<string, TextTranslations>();

	constructor(private readonly files: LocaleTranslationFiles) {}

	/** Returns the description itself if the node type has no file. */
	translateNode(description: INodeTypeDescription): INodeTypeDescription {
		const file = this.files.nodes.get(description.name);
		if (!file) return description;

		// One file applies to all versions of a node, so all versions share the record of use.
		let translations = this.usedNodes.get(description.name);
		if (!translations) {
			translations = {
				header: new TextTranslations(file.header),
				nodeView: new TextTranslations(file.nodeView),
			};
			this.usedNodes.set(description.name, translations);
		}
		const { header, nodeView } = translations;

		return {
			...description,
			displayName: header.translate('displayName', description.displayName),
			description: header.translate('description', description.description),
			properties: translateProperties(description.properties, nodeView),
		};
	}

	/** Returns the credential type itself if it has no file. */
	translateCredential(credential: ICredentialType): ICredentialType {
		const file = this.files.credentials.get(credential.name);
		if (!file) return credential;

		let translations = this.usedCredentials.get(credential.name);
		if (!translations) {
			translations = new TextTranslations(file);
			this.usedCredentials.set(credential.name, translations);
		}

		return { ...credential, properties: translateProperties(credential.properties, translations) };
	}

	getSummary(): TranslationSummary {
		const unmatchedFiles = [
			...[...this.files.nodes.keys()]
				.filter((type) => !this.usedNodes.has(type))
				.map((type) => `nodes/${type}.json`),
			...[...this.files.credentials.keys()]
				.filter((type) => !this.usedCredentials.has(type))
				.map((type) => `credentials/${type}.json`),
		];

		const sections = [
			...[...this.usedNodes.values()].flatMap(({ header, nodeView }) => [header, nodeView]),
			...this.usedCredentials.values(),
		];
		let unmatchedKeys = 0;
		let unmatchedEnglishTexts = 0;
		for (const section of sections) {
			const { keys, englishTexts } = section.countUnmatched();
			unmatchedKeys += keys;
			unmatchedEnglishTexts += englishTexts;
		}

		return { unmatchedFiles, unmatchedKeys, unmatchedEnglishTexts };
	}
}
