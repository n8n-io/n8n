import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Read documentation sources directly from disk.
 * Astro endpoints and the CLI share this module, so it must not use Vite-only APIs such as `import.meta.glob`.
 * Paths resolve from the package root (`process.cwd()`). Astro and `pnpm run` both use the package root.
 */

export type PageGroup = 'components' | 'patterns';

export interface PageSource {
	slug: string;
	source: string;
}

export interface SitePage {
	title: string;
	url: string;
	description: string;
	group: PageGroup | null;
}

/** Return an absolute path inside the package. */
export function packagePath(...segments: string[]): string {
	return resolve(process.cwd(), ...segments);
}

/** Return true for files that are private, such as `_template.mdx`. */
function isPrivate(name: string): boolean {
	return name.startsWith('_');
}

/** Return the YAML frontmatter block of an MDX source, or an empty string. */
export function frontmatterOf(source: string): string {
	return source.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
}

/**
 * Read one plain `key: value` line from a YAML frontmatter block.
 * Removes the quotes around a quoted value and a trailing ` # comment` from an unquoted value.
 */
export function frontmatterField(yaml: string, key: string): string | undefined {
	const value = yaml.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1]?.trim();
	if (value === undefined) return undefined;

	const quoted = value.match(/^(["'])(.*)\1(?:\s+#.*)?$/);
	return quoted ? quoted[2] : value.replace(/\s+#.*$/, '');
}

/** Return true when the frontmatter has `hide: true`. Pages are shown by default. */
export function isHidden(source: string): boolean {
	return frontmatterField(frontmatterOf(source), 'hide') === 'true';
}

/** List the public MDX files in one folder, sorted by slug. Hidden pages are not listed. */
function listFolder(folder: string): PageSource[] {
	const directory = packagePath('src/pages', folder);

	return readdirSync(directory)
		.filter((name) => name.endsWith('.mdx') && !isPrivate(name))
		.sort()
		.map((name) => ({
			slug: name.slice(0, -4),
			source: readFileSync(join(directory, name), 'utf-8'),
		}))
		.filter((page) => !isHidden(page.source));
}

/** List the public MDX pages in one group, sorted by slug. Hidden pages are not listed. */
export function listPages(group: PageGroup): PageSource[] {
	return listFolder(group);
}

/** Return the site URL of one page. */
function pageUrl(slug: string, group: PageGroup | null): string {
	if (group) return `/${group}/${slug}/`;
	return slug === 'index' ? '/' : `/${slug}/`;
}

/** Return the title, URL, and description of one page from its frontmatter. */
function toSitePage(page: PageSource, group: PageGroup | null): SitePage {
	const yaml = frontmatterOf(page.source);

	return {
		title: frontmatterField(yaml, 'title') ?? page.slug,
		url: pageUrl(page.slug, group),
		description: frontmatterField(yaml, 'description') ?? '',
		group,
	};
}

/** List every public page of the site: the top-level pages, then patterns, then components. */
export function listSitePages(): SitePage[] {
	const groups: PageGroup[] = ['patterns', 'components'];

	return [
		...listFolder('').map((page) => toSitePage(page, null)),
		...groups.flatMap((group) => listPages(group).map((page) => toSitePage(page, group))),
	];
}

/** Read one public MDX page, or return undefined when it does not exist. */
export function readPage(group: PageGroup, slug: string): string | undefined {
	return listPages(group).find((page) => page.slug === slug)?.source;
}

/** Read all demo `.vue` files, keyed by file name without the extension. */
export function readDemoSources(): Map<string, string> {
	const directory = packagePath('src/components/demos');
	const demos = new Map<string, string>();

	for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith('.vue')) {
			continue;
		}

		const name = entry.name.slice(0, -4);

		if (demos.has(name)) {
			throw new Error(`Duplicate demo name: ${name}`);
		}

		demos.set(name, readFileSync(join(entry.parentPath, entry.name), 'utf-8'));
	}

	return demos;
}
