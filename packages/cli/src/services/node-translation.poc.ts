// PoC. Applies node translation files to node descriptions before the backend writes the
// type files for the frontend. Not production code.
import { readdirSync, readFileSync } from 'fs';
import type { INodeProperties, INodeTypeDescription } from 'n8n-workflow';
import path from 'path';

type TranslationValue = string | Record<string, string>;

export interface NodeTranslationFile {
	header?: Record<string, TranslationValue>;
	nodeView?: Record<string, TranslationValue>;
}

export interface TranslationReport {
	nodeType: string;
	texts: number;
	applied: number;
	unapplied: string[];
}

const TOOL_SUFFIX = 'Tool';

/** PoC: the folder comes directly from the environment. */
export const getLocalesDir = () => process.env.N8N_LOCALES_DIR;

export function listLocaleCodes(): string[] {
	const dir = getLocalesDir();
	if (!dir) return [];
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && entry.name !== 'en')
			.map((entry) => entry.name);
	} catch {
		return [];
	}
}

/** Reads `<locales dir>/<locale>/nodes/**.json`. The key is the full node type. */
export function readNodeTranslationFiles(locale: string): Map<string, NodeTranslationFile> {
	const files = new Map<string, NodeTranslationFile>();
	const dir = getLocalesDir();
	if (!dir) return files;
	const nodesDir = path.join(dir, locale, 'nodes');
	let entries: string[];
	try {
		entries = readdirSync(nodesDir, { recursive: true, encoding: 'utf8' });
	} catch {
		return files;
	}
	for (const entry of entries) {
		if (!entry.endsWith('.json')) continue;
		const nodeType = entry.slice(0, -'.json'.length).split(path.sep).join('/');
		try {
			const parsed: NodeTranslationFile = JSON.parse(
				readFileSync(path.join(nodesDir, entry), 'utf8'),
			);
			files.set(nodeType, parsed);
		} catch {
			// An invalid file is skipped. The node shows English.
		}
	}
	return files;
}

// Same as insertOptionsAndValues() in @n8n/i18n: ['a', 'b', 'c'] → 'a.options.b.values.c'
const keyOf = (segments: string[]) =>
	segments
		.flatMap((segment, i) =>
			i === segments.length - 1 ? [segment] : [segment, i % 2 === 0 ? 'options' : 'values'],
		)
		.join('.');

class Translator {
	private readonly used = new Set<string>();

	constructor(private readonly file: NodeTranslationFile) {}

	private lookup(section: 'header' | 'nodeView', key: string, english: unknown) {
		const value = this.file[section]?.[key];
		if (value === undefined || typeof english !== 'string') return undefined;
		if (typeof value === 'string') {
			this.used.add(`${section}.${key}`);
			return value;
		}
		const text = value[english];
		if (text !== undefined) this.used.add(`${section}.${key} → ${english}`);
		return text;
	}

	private apply<K extends string>(
		target: Partial<Record<K, string>>,
		field: K,
		key: string,
		section: 'header' | 'nodeView' = 'nodeView',
	) {
		const text = this.lookup(section, key, target[field]);
		if (text !== undefined) target[field] = text;
	}

	private walkProperty(property: INodeProperties, parents: string[]) {
		if (property.type === 'hidden') return;

		const segments = [...parents, property.name];
		const key = keyOf(segments);

		this.apply(property, 'displayName', `${key}.displayName`);
		this.apply(property, 'description', `${key}.description`);
		this.apply(property, 'hint', `${key}.hint`);
		this.apply(property, 'placeholder', `${key}.placeholder`);

		if (property.typeOptions) {
			this.apply(
				property.typeOptions,
				'multipleValueButtonText',
				`${property.name}.multipleValueButtonText`,
			);
			this.apply(
				property.typeOptions,
				'addOptionalFieldButtonText',
				`${property.name}.addOptionalFieldButtonText`,
			);
		}

		for (const option of property.options ?? []) {
			if ('values' in option) {
				const groupSegments = [...segments, option.name];
				this.apply(option, 'displayName', `${keyOf(groupSegments)}.displayName`);
				for (const value of option.values) this.walkProperty(value, groupSegments);
			} else if ('value' in option) {
				const optionKey = `${key}.options.${String(option.value)}`;
				this.apply(option, 'name', `${optionKey}.displayName`);
				this.apply(option, 'description', `${optionKey}.description`);
				this.apply(option, 'action', `${optionKey}.action`);
			} else {
				this.walkProperty(option, segments);
			}
		}
	}

	translate(description: INodeTypeDescription, isToolVariant: boolean) {
		const copy = structuredClone(description);
		// A tool variant has its own name and description, so the header does not apply to it.
		if (!isToolVariant) {
			const hadDefaultName = copy.defaults.name === copy.displayName;
			this.apply(copy, 'displayName', 'displayName', 'header');
			this.apply(copy, 'description', 'description', 'header');
			// The default name of a new node on the canvas comes from `defaults.name`.
			if (hadDefaultName) copy.defaults.name = copy.displayName;
		}
		for (const property of copy.properties) this.walkProperty(property, []);
		return copy;
	}

	report(nodeType: string): TranslationReport {
		const all: string[] = [];
		for (const section of ['header', 'nodeView'] as const) {
			for (const [key, value] of Object.entries(this.file[section] ?? {})) {
				if (typeof value === 'string') all.push(`${section}.${key}`);
				else for (const english of Object.keys(value)) all.push(`${section}.${key} → ${english}`);
			}
		}
		const unapplied = all.filter((entry) => !this.used.has(entry));
		return { nodeType, texts: all.length, applied: all.length - unapplied.length, unapplied };
	}
}

export function translateNodeDescriptions(
	nodes: INodeTypeDescription[],
	files: Map<string, NodeTranslationFile>,
): { nodes: INodeTypeDescription[]; reports: TranslationReport[] } {
	const translators = new Map<string, Translator>();
	const translated = nodes.map((node) => {
		let nodeType = node.name;
		let isToolVariant = false;
		if (!files.has(nodeType) && nodeType.endsWith(TOOL_SUFFIX)) {
			nodeType = nodeType.slice(0, -TOOL_SUFFIX.length);
			isToolVariant = true;
		}
		const file = files.get(nodeType);
		if (!file) return node;
		let translator = translators.get(nodeType);
		if (!translator) {
			translator = new Translator(file);
			translators.set(nodeType, translator);
		}
		return translator.translate(node, isToolVariant);
	});
	const reports = [...translators].map(([nodeType, translator]) => translator.report(nodeType));
	return { nodes: translated, reports };
}
