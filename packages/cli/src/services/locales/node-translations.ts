import { isRecord } from '@n8n/utils/is-record';
import type {
	ICredentialType,
	INodeProperties,
	INodePropertyCollection,
	INodePropertyOptions,
	INodeTypeDescription,
} from 'n8n-workflow';

/**
 * The content of one node file. Each value is a string.
 *
 * A key of `nodeView` starts with the name of a parameter. A node can have more than one
 * parameter with the same name, each for a different resource or operation. A key can name the
 * resource, the operation, or the two, directly after the name of the parameter:
 *
 *   messageId.displayName
 *   messageId.resource.draft.displayName
 *   messageId.operation.get.displayName
 *   messageId.resource.draft.operation.get.displayName
 *
 * The words `resource` and `operation` have this meaning only in the second position of a key.
 * So a parameter with the name of a resource, or with the name `resource`, gives no conflict.
 */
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
};

export const toNodeTranslationFile = (content: Record<string, unknown>): NodeTranslationFile => ({
	header: isRecord(content.header) ? content.header : {},
	nodeView: isRecord(content.nodeView) ? content.nodeView : {},
});

/** Looks up the translations of one file section and records which keys a text used. */
class TextTranslations {
	private readonly usedKeys = new Set<string>();

	/**
	 * Each parameter name with a resource or an operation that the section has a key for, for
	 * example `messageId.resource.draft`. Most sections have none, so a lookup tries one key.
	 */
	private readonly contexts = new Set<string>();

	constructor(private readonly entries: Record<string, unknown>) {
		for (const key of Object.keys(entries)) {
			const [parameter, word, value, secondWord, secondValue] = key.split('.');
			if (word === 'resource') {
				this.contexts.add(`${parameter}.resource.${value}`);
				if (secondWord === 'operation') {
					this.contexts.add(`${parameter}.resource.${value}.operation.${secondValue}`);
				}
			} else if (word === 'operation') {
				this.contexts.add(`${parameter}.operation.${value}`);
			}
		}
	}

	has(key: string): boolean {
		return Object.hasOwn(this.entries, key);
	}

	hasContext(context: string): boolean {
		return this.contexts.has(context);
	}

	/**
	 * Returns the translation of the first key that has one. Returns the English text if no key
	 * has a translation.
	 *
	 * @param keys The keys for the text, with the most specific key first.
	 */
	translate(keys: string[], english: string): string {
		let translation: string | undefined;

		for (const key of keys) {
			if (!Object.hasOwn(this.entries, key)) continue;
			const entry = this.entries[key];
			if (typeof entry !== 'string') continue;

			// A key that a more specific key hides still matches a parameter.
			this.usedKeys.add(key);
			translation ??= entry;
		}

		return translation === undefined || translation === '' ? english : translation;
	}

	countUnmatchedKeys(): number {
		return Object.keys(this.entries).filter((key) => !this.usedKeys.has(key)).length;
	}
}

type ParameterOption = INodePropertyOptions | INodeProperties | INodePropertyCollection;

const PARAMETER_TEXT_FIELDS = ['description', 'placeholder', 'hint'] as const;
const OPTION_TEXT_FIELDS = ['description', 'action'] as const;
const BUTTON_TEXT_FIELDS = ['multipleValueButtonText', 'addOptionalFieldButtonText'] as const;

const append = (keys: string[], suffix: string) => keys.map((key) => `${key}${suffix}`);

/** A parameter in the translated copy of a description. */
type TranslatedProperty = INodeProperties & {
	/**
	 * The English text of `displayName`, when `displayName` holds a translation. This field is
	 * internal and temporary. It is not part of the types of `n8n-workflow`, and a node must not
	 * set it. It exists only when the instance runs with `N8N_CANVAS_ONLY=true` and with
	 * translation files in the folder of `N8N_LOCALES_DIR`.
	 *
	 * Why it exists: the node creator of the editor finds the events of a trigger node by the
	 * English label of a parameter ("Event", "Events" or "Trigger On"). A translated label made the
	 * event shortcuts of the trigger disappear from the nodes panel. So the translated copy keeps
	 * the English label here, and the node creator reads it.
	 *
	 * How to remove it (ticket API-782): find the events parameter by its `name`, which is never
	 * translated. The names in the built-in trigger nodes are `event`, `events`, `triggerOn`,
	 * `updates`, `eventsUi`, `topic` and `trigger`. Then delete this field and
	 * `getEnglishDisplayName` in the editor.
	 *
	 * Why this is not done now: a match by name also finds parameters that the label match does not
	 * find, for example in the Form.io Trigger and the Nextcloud Trigger. Thus it changes the nodes
	 * panel for all users, and not only in canvas-only mode. That change needs its own review.
	 */
	englishDisplayName?: string;
};

/**
 * Returns a copy with the translated label. The copy keeps the English label of a parameter.
 *
 * n8n can translate one description two times: first with the file of the node package, then
 * with the file of the operator. In the second pass, `displayName` holds the text of the
 * package, so the English label of the first pass must stay.
 */
function withTranslatedDisplayName(
	property: TranslatedProperty,
	displayName: string,
): TranslatedProperty {
	if (displayName === property.displayName) return { ...property };

	return {
		...property,
		displayName,
		englishDisplayName: property.englishDisplayName ?? property.displayName,
	};
}

/**
 * Returns the keys of a parameter of a node, with the most specific key first: the keys with a
 * resource and an operation, the keys with a resource, the keys with an operation, and the name
 * of the parameter. A parameter that shows for more than one resource or operation uses the
 * first of them that has a key.
 */
function keysOfParameter(property: INodeProperties, translations: TextTranslations): string[] {
	const { name } = property;
	const show = property.displayOptions?.show;
	const valuesOf = (field: 'resource' | 'operation') =>
		(show?.[field] ?? []).filter((value): value is string => typeof value === 'string');
	const resources = valuesOf('resource');
	const operations = valuesOf('operation');

	const contexts = [
		...resources.flatMap((resource) =>
			operations.map((operation) => `${name}.resource.${resource}.operation.${operation}`),
		),
		...resources.map((resource) => `${name}.resource.${resource}`),
		...operations.map((operation) => `${name}.operation.${operation}`),
	];

	return [...contexts.filter((context) => translations.hasContext(context)), name];
}

function translateOption(
	option: ParameterOption,
	translations: TextTranslations,
	parameterKeys: string[],
): ParameterOption {
	// A group of a fixed collection
	if ('values' in option) {
		const keys = append(parameterKeys, `.options.${option.name}`);
		return {
			...option,
			displayName: translations.translate(append(keys, '.displayName'), option.displayName),
			values: option.values.map((property) =>
				translateProperty(property, translations, append(keys, `.values.${property.name}`)),
			),
		};
	}

	// An entry of a dropdown
	if ('value' in option) {
		const keys = append(parameterKeys, `.options.${option.value}`);
		const translated = {
			...option,
			name: translations.translate(append(keys, '.displayName'), option.name),
		};
		for (const field of OPTION_TEXT_FIELDS) {
			const english = option[field];
			if (english !== undefined) {
				translated[field] = translations.translate(append(keys, `.${field}`), english);
			}
		}
		return translated;
	}

	// A field of a collection
	return translateProperty(option, translations, append(parameterKeys, `.options.${option.name}`));
}

/** @param keys The keys of the parameter, with the most specific key first. */
function translateProperty(
	property: INodeProperties,
	translations: TextTranslations,
	keys: string[],
): INodeProperties {
	const translated = withTranslatedDisplayName(
		property,
		translations.translate(append(keys, '.displayName'), property.displayName),
	);

	for (const field of PARAMETER_TEXT_FIELDS) {
		const english = property[field];
		if (english !== undefined) {
			translated[field] = translations.translate(append(keys, `.${field}`), english);
		}
	}

	const { typeOptions } = property;
	if (typeOptions) {
		const translatedTypeOptions = { ...typeOptions };
		for (const field of BUTTON_TEXT_FIELDS) {
			const english = typeOptions[field];
			if (english !== undefined) {
				translatedTypeOptions[field] = translations.translate(append(keys, `.${field}`), english);
			}
		}
		translated.typeOptions = translatedTypeOptions;
	}

	if (property.options) {
		translated.options = property.options.map((option) =>
			translateOption(option, translations, keys),
		);
	}

	return translated;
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

		const displayName = header.translate(['displayName'], description.displayName);

		return {
			...description,
			displayName,
			description: header.translate(['description'], description.description),
			defaults: this.translateDefaults(description, header, displayName),
			// A parameter name or an option value never changes, because workflows store them.
			properties: description.properties.map((property) =>
				translateProperty(property, nodeView, keysOfParameter(property, nodeView)),
			),
		};
	}

	/**
	 * Translates the name that a new node gets on the canvas. The key `defaultName` supplies it.
	 * Without the key, a default name that is the same text as the node name uses the translation
	 * of the node name, so that most files need only one entry.
	 */
	private translateDefaults(
		description: INodeTypeDescription,
		header: TextTranslations,
		displayName: string,
	): INodeTypeDescription['defaults'] {
		const { defaults } = description;
		const englishName = defaults?.name;
		if (typeof englishName !== 'string') return defaults;

		if (header.has('defaultName')) {
			return { ...defaults, name: header.translate(['defaultName'], englishName) };
		}

		return englishName === description.displayName ? { ...defaults, name: displayName } : defaults;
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

		// A credential type has no resource and no operation, so a parameter has one key.
		//
		// The file of a credential type also holds the keys of the two domain restriction
		// parameters (`DOMAIN_RESTRICTION_FIELDS`), which n8n adds to almost every credential type.
		// So an operator repeats the same keys in each credential file. The ticket API-784 moves
		// these keys to one shared file for each language.
		return {
			...credential,
			properties: credential.properties.map((property) =>
				translateProperty(property, translations, [property.name]),
			),
		};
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
		const unmatchedKeys = sections.reduce(
			(count, section) => count + section.countUnmatchedKeys(),
			0,
		);

		return { unmatchedFiles, unmatchedKeys };
	}
}

export type NodeTranslationSummary = TranslationSummary & {
	/** Count of keys in files of node packages that match no parameter. */
	unmatchedPackageKeys: number;
};

/**
 * Applies the files of the node packages, and then the files of the operator to the result. So
 * the text of the operator has priority, and the text of a package shows only where the file of
 * the operator gives no translation. A key of the operator without a resource also applies
 * before a key of a package with a resource.
 */
export class NodeTranslator {
	constructor(
		private readonly packageTranslator: DescriptionTranslator,
		private readonly operatorTranslator: DescriptionTranslator,
	) {}

	translateNode(description: INodeTypeDescription): INodeTypeDescription {
		return this.operatorTranslator.translateNode(this.packageTranslator.translateNode(description));
	}

	translateCredential(credential: ICredentialType): ICredentialType {
		return this.operatorTranslator.translateCredential(
			this.packageTranslator.translateCredential(credential),
		);
	}

	/** The files of a package always match a type, so only the files of the operator are listed. */
	getSummary(): NodeTranslationSummary {
		return {
			...this.operatorTranslator.getSummary(),
			unmatchedPackageKeys: this.packageTranslator.getSummary().unmatchedKeys,
		};
	}
}
