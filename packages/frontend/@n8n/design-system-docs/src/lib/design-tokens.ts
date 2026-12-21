import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * Generate the token sections of `design.md` from the `@n8n/design-system` source files.
 * The values come from the package, so the output follows the installed design system version.
 * In the n8n monorepo, the package is a workspace with its `src` folder, so the output includes uncommitted changes.
 * In other projects, the package comes from npm and only has `dist`.
 */

interface Declaration {
	name: string;
	value: string;
	group?: string;
}

/** Root folder of the installed `@n8n/design-system` package. */
const packageRoot = dirname(
	createRequire(import.meta.url).resolve('@n8n/design-system/package.json'),
);

/** True when the package has its source files, such as in the n8n monorepo. */
const hasSource = existsSync(join(packageRoot, 'src/css/_primitives.scss'));

/** Read one file from `src` when it exists, otherwise from `dist`. Both folders use the same paths for CSS. */
function readPackageFile(path: string): string {
	return readFileSync(join(packageRoot, hasSource ? 'src' : 'dist', path), 'utf-8');
}

/** Return the body of one `@mixin` block. */
function mixinBody(source: string, name: string): string {
	const start = source.indexOf(`@mixin ${name} {`);

	if (start === -1) {
		throw new Error(`Missing design system mixin: ${name}`);
	}

	const open = source.indexOf('{', start);
	let depth = 0;

	for (let index = open; index < source.length; index++) {
		if (source[index] === '{') depth++;
		if (source[index] === '}') depth--;
		if (depth === 0) return source.slice(open + 1, index);
	}

	throw new Error(`Unclosed design system mixin: ${name}`);
}

/**
 * Read the custom properties in one mixin.
 * A one-word comment, such as `/* pink *\/`, starts a group. Other comments, including `//` lines, are removed.
 */
function readDeclarations(source: string, mixin: string): Declaration[] {
	const body = mixinBody(source, mixin)
		.replace(/^\s*\/\/.*$/gm, '')
		.replace(/\/\*([\s\S]*?)\*\//g, (_match, text: string) => {
			const group = text.trim();

			return /^[a-z]+$/.test(group) ? `@group ${group};` : '';
		});
	const declarations: Declaration[] = [];
	let group: string | undefined;
	let depth = 0;
	let current = '';

	for (const character of body) {
		if (character === '(') depth++;
		if (character === ')') depth--;

		if (character !== ';' || depth > 0) {
			current += character;
			continue;
		}

		const statement = current.trim();
		current = '';

		const groupMatch = statement.match(/^@group (\w+)$/);
		if (groupMatch) {
			group = groupMatch[1];
			continue;
		}

		const match = statement.match(/^(--[\w-]+)\s*:\s*([\s\S]+)$/);
		if (match?.[1] && match[2]) {
			declarations.push({ name: match[1], value: match[2].replace(/\s+/g, ' ').trim(), group });
		}
	}

	return declarations;
}

/** Read a theme as a token map. Later mixins override earlier ones. */
function readTheme(parts: Array<[source: string, mixin: string]>): Map<string, string> {
	return new Map(
		parts.flatMap(([source, mixin]) =>
			readDeclarations(source, mixin).map(({ name, value }): [string, string] => [name, value]),
		),
	);
}

/** Format a Markdown table. */
function table(headers: string[], rows: string[][]): string {
	return [headers, headers.map(() => '---'), ...rows]
		.map((row) => `| ${row.join(' | ')} |`)
		.join('\n');
}

/** Format a value as inline code. */
function code(value: string | undefined): string {
	return value ? `\`${value.replaceAll('|', '\\|')}\`` : '';
}

/** Return the declarations whose names start with one of the prefixes. */
function withPrefix(declarations: Declaration[], ...prefixes: string[]): Declaration[] {
	return declarations.filter(({ name }) =>
		prefixes.some((prefix) => name === prefix || name.startsWith(`${prefix}--`)),
	);
}

/** Format declarations as a `Token | Value` table. */
function tokenTable(declarations: Declaration[]): string {
	return table(
		['Token', 'Value'],
		declarations.map(({ name, value }) => [code(name), code(value)]),
	);
}

/** Format declarations as a `Token | Light | Dark` table. */
function themedTable(
	names: string[],
	light: Map<string, string>,
	dark: Map<string, string>,
): string {
	return table(
		['Token', 'Light', 'Dark'],
		names.map((name) => [
			code(name),
			code(light.get(name)),
			code(dark.get(name) ?? light.get(name)),
		]),
	);
}

/**
 * Semantic colour tokens to list in `design.md`, in output order.
 * Edit this list to add or remove tokens. The values come from the design system package.
 */
const semanticGroups = [
	{
		title: 'Brand',
		tokens: [
			'--background--brand',
			'--background--brand--hover',
			'--background--brand--active',
			'--background--brand--focus',
			'--background--brand--disabled',
		],
	},
	{
		title: 'UI',
		tokens: [
			'--background--surface',
			'--background--subtle',
			'--background--hover',
			'--background--active',
			'--background--focus',
			'--background--disabled',
			'--background--inverse',
			'--border-color',
			'--border-color--subtle',
			'--border-color--strong',
			'--border-color--stronger',
			'--border-color--inverse',
		],
	},
	{
		title: 'Text',
		tokens: [
			'--text-color',
			'--text-color--subtle',
			'--text-color--subtler',
			'--text-color--disabled',
			'--text-color--inverse',
		],
	},
	{
		title: 'Icon',
		tokens: [
			'--icon-color',
			'--icon-color--subtle',
			'--icon-color--strong',
			'--icon-color--inverse',
		],
	},
	{
		title: 'Status',
		tokens: ['success', 'warning', 'danger', 'info'].flatMap((status) => [
			`--background--${status}`,
			`--border-color--${status}`,
			`--text-color--${status}`,
			`--icon-color--${status}`,
		]),
	},
];

/** Stop the build when a listed token is not in the package, for example after a rename. */
function assertTokensExist(names: string[], theme: Map<string, string>) {
	const missing = names.filter((name) => !theme.has(name));

	if (missing.length > 0) {
		throw new Error(`Design tokens not found in @n8n/design-system: ${missing.join(', ')}`);
	}
}

/** Return the icon names that `N8nIcon` accepts. */
function iconNames(): string[] {
	const source = readPackageFile(
		hasSource ? 'components/N8nIcon/icons.ts' : 'components/N8nIcon/icons.d.ts',
	);
	const block = hasSource
		? source.match(/export const updatedIconSet = \{([\s\S]*?)\n\} as const;/)?.[1]
		: source.match(/export declare const updatedIconSet: \{([\s\S]*?)\n\};/)?.[1];

	if (!block) {
		throw new Error('Missing updatedIconSet in N8nIcon');
	}

	const keyPattern = hasSource
		? /^\s*(?:'([^']+)'|([\w$]+)):/gm
		: /readonly (?:'([^']+)'|([\w$]+)):/g;

	return [...block.matchAll(keyPattern)].map((match) => match[1] ?? match[2] ?? '').sort();
}

/** Generate the Markdown sections for all design tokens. */
export function getTokenSections(): string[] {
	const primitivesSource = readPackageFile('css/_primitives.scss');
	const tokensSource = readPackageFile('css/_tokens.scss');
	const legacySource = readPackageFile('css/_tokens.legacy.scss');
	const primitives = readDeclarations(primitivesSource, 'primitives');
	const primitivesDark = readTheme([[primitivesSource, 'dark-theme-overrides']]);
	const light = readTheme([
		[legacySource, 'theme-legacy'],
		[tokensSource, 'theme'],
	]);
	const dark = readTheme([
		[legacySource, 'theme-dark-legacy'],
		[tokensSource, 'theme-dark'],
	]);

	assertTokensExist(
		semanticGroups.flatMap(({ tokens }) => tokens),
		light,
	);

	const colourPrimitives = primitives.filter(
		({ name, group }) => name.startsWith('--color--') && group !== 'deprecated',
	);
	const primitiveGroups = [...new Set(colourPrimitives.map(({ group }) => group ?? 'other'))];

	const colourSection = [
		'## Colours',
		'Use the semantic tokens in interfaces. They change with the light and dark themes. Use primitives only when no semantic token fits.',
		...semanticGroups.flatMap(({ title, tokens }) => [
			`### ${title}`,
			themedTable(tokens, light, dark),
		]),
		'### Primitives',
		...primitiveGroups.flatMap((group) => [
			`#### ${group.charAt(0).toUpperCase()}${group.slice(1)}`,
			tokenTable(
				colourPrimitives.filter((declaration) => (declaration.group ?? 'other') === group),
			),
		]),
	];

	const typeSection = [
		'## Type',
		'### Font family',
		tokenTable(withPrefix(primitives, '--font-family')),
		'### Font size',
		tokenTable(withPrefix(primitives, '--font-size')),
		'### Font weight',
		tokenTable(withPrefix(primitives, '--font-weight')),
		'### Line height',
		tokenTable(withPrefix(primitives, '--line-height')),
		'### Letter spacing',
		tokenTable(withPrefix(primitives, '--letter-spacing')),
	];

	const shadows = withPrefix(primitives, '--shadow', '--shadow-color');

	const sections = [
		colourSection,
		typeSection,
		['## Spacing', tokenTable(withPrefix(primitives, '--spacing'))],
		['## Height', tokenTable(withPrefix(primitives, '--height'))],
		['## Radius', tokenTable(withPrefix(primitives, '--radius'))],
		[
			'## Shadow',
			themedTable(
				shadows.map(({ name }) => name),
				new Map(shadows.map(({ name, value }) => [name, value])),
				primitivesDark,
			),
		],
		[
			'## Motion',
			'### Duration',
			tokenTable(withPrefix(primitives, '--duration')),
			'### Easing',
			tokenTable(withPrefix(primitives, '--easing')),
		],
		[
			'## Icons',
			'Pass one of these names to the `icon` prop of `N8nIcon` or `N8nIconButton`.',
			iconNames()
				.map((name) => code(name))
				.join(', '),
		],
	];

	return sections.map((section) => section.join('\n\n'));
}
