import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createChecker, type Declaration } from 'vue-component-meta';

interface ApiEntry {
	name: string;
	type: string;
	description: string;
}

export interface ComponentApi {
	props: Array<ApiEntry & { required: boolean; default: string | null }>;
	emits: ApiEntry[];
	slots: ApiEntry[];
}

export interface CssVariable {
	name: string;
	description: string;
}

export interface ReferenceCell {
	value: string;
	code: boolean;
	required?: boolean;
}

export interface ReferenceGroup {
	key: string;
	title: string;
	columns: string[];
	rows: ReferenceCell[][];
	empty: string;
}

/** Longest resolved type to show. A longer type, such as the union of all icon names, shows its authored type. */
const MAX_TYPE_LENGTH = 120;

/** Root folder of the `@n8n/design-system` workspace package. */
const packageRoot = dirname(
	createRequire(import.meta.url).resolve('@n8n/design-system/package.json'),
);

/**
 * In-memory module next to the design system entry. It assigns each `N8n*` export to a
 * variable, because `vue-component-meta` reads only exports that the file declares.
 */
const metaEntry = join(packageRoot, 'src/__design-system-docs__.ts');

let checker: ReturnType<typeof createChecker> | undefined;
let exportNames = new Set<string>();
const componentApis = new Map<string, ComponentApi>();

/** Create the type checker once. It takes a few seconds, because it loads the design system program. */
function getChecker(): ReturnType<typeof createChecker> {
	if (checker) return checker;

	const entry = join(packageRoot, 'src/index.ts');
	if (!existsSync(entry)) {
		throw new Error(`The component reference needs the design system source: ${entry}`);
	}

	checker = createChecker(join(packageRoot, 'tsconfig.json'), {
		forceUseTs: true,
		noDeclarations: false,
		printer: { newLine: 1 },
	});
	exportNames = new Set(checker.getExportNames(entry).filter((name) => name.startsWith('N8n')));
	checker.updateFile(
		metaEntry,
		[
			"import * as designSystem from './index';",
			...[...exportNames].map((name) => `export const ${name} = designSystem.${name};`),
		].join('\n'),
	);

	return checker;
}

/** Return the type as written in the source, such as `IconName`, from a prop declaration. */
function authoredType(declaration: Declaration | undefined): string | null {
	if (!declaration) return null;

	const source = readFileSync(declaration.file, 'utf-8').slice(...declaration.range);
	const colon = source.indexOf(':');
	return colon === -1
		? null
		: source
				.slice(colon + 1)
				.replace(/[;,]\s*$/, '')
				.trim();
}

function displayType(type: string, declarations: Declaration[] | undefined): string {
	if (type.length <= MAX_TYPE_LENGTH) return type;
	return authoredType(declarations?.[0]) ?? type;
}

function byName(a: { name: string }, b: { name: string }): number {
	return a.name.localeCompare(b.name);
}

/** Read the API of a design system export from its source. Unknown names fail the docs build. */
export function getComponentApi(name: string): ComponentApi {
	const cached = componentApis.get(name);
	if (cached) return cached;

	const metaChecker = getChecker();
	if (!exportNames.has(name)) {
		throw new Error(`Unknown component in RefTable: ${name}`);
	}

	const meta = metaChecker.getComponentMeta(metaEntry, name);
	const eventProps = new Set(
		meta.events.map((event) => `on${event.name.charAt(0).toUpperCase()}${event.name.slice(1)}`),
	);
	const api: ComponentApi = {
		props: meta.props
			.filter((prop) => !prop.global && !eventProps.has(prop.name))
			.map((prop) => ({
				name: prop.name,
				type: displayType(prop.type, prop.declarations),
				required: prop.required,
				default: prop.default ?? null,
				description: prop.description,
			}))
			.sort(byName),
		emits: meta.events
			.map((event) => ({
				name: event.name,
				type: displayType(event.type, event.declarations),
				description: event.description,
			}))
			.sort(byName),
		slots: meta.slots
			.map((slot) => ({
				name: slot.name,
				type: displayType(slot.type, slot.declarations),
				description: slot.description,
			}))
			.sort(byName),
	};

	componentApis.set(name, api);
	return api;
}

function code(value: string | null): ReferenceCell {
	return { value: value ?? '—', code: value !== null };
}

function text(value: string): ReferenceCell {
	return { value: value || '—', code: false };
}

/** Share display values between HTML and Markdown without evaluating source expressions. */
export function getReferenceGroups(
	name: string,
	cssVariables: CssVariable[] = [],
): ReferenceGroup[] {
	const component = getComponentApi(name);

	return [
		{
			key: 'props',
			title: 'Props',
			columns: ['Prop', 'Type', 'Default'],
			rows: component.props.map((entry) => [
				{ ...code(entry.name), required: entry.required },
				code(entry.type),
				{ value: entry.default ?? '—', code: true },
			]),
			empty: 'This component has no props.',
		},
		{
			key: 'emits',
			title: 'Emits',
			columns: ['Name', 'Type', 'Default', 'Description'],
			rows: component.emits.map((entry) => [
				code(entry.name),
				code(entry.type),
				code(null),
				text(entry.description),
			]),
			empty: 'This component has no emits.',
		},
		{
			key: 'slots',
			title: 'Slots',
			columns: ['Name', 'Type', 'Default', 'Description'],
			rows: component.slots.map((entry) => [
				code(entry.name),
				code(entry.type),
				code(null),
				text(entry.description),
			]),
			empty: 'This component has no slots.',
		},
		{
			key: 'variables',
			title: 'Variables',
			columns: ['Name', 'Description'],
			rows: cssVariables.map((entry) => [code(entry.name), text(entry.description)]),
			empty: 'No public CSS variables documented on this page.',
		},
	];
}
