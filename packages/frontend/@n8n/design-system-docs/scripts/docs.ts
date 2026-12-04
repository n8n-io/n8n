/**
 * Print design system documentation as Markdown, without a server or build.
 * Uses the same generators as the Astro `.md` endpoints, so the output is the same.
 *
 * Usage:
 *   pnpm --silent run docs:md index
 *   pnpm --silent run docs:md design
 *   pnpm --silent run docs:md component <name>
 *   pnpm --silent run docs:md pattern <name>
 *   pnpm --silent run docs:md </path.md>   (a path from index.md, such as /components/button.md)
 */
import { fileURLToPath } from 'node:url';
import { listPages, type PageGroup } from '../src/lib/docs-files.ts';
import { getDesignMarkdown, getIndexMarkdown, getPageMarkdown } from '../src/lib/docs-markdown.ts';

const usage = 'Usage: docs <index | design | component <name> | pattern <name> | </path.md>>';

/** Stop with an error message and a non-zero exit code. */
function fail(message: string): never {
	process.stderr.write(`${message}\n`);
	process.exit(1);
}

/** Return the Markdown for one page, or stop with the list of valid names. */
function pageMarkdown(group: PageGroup, name: string | undefined): string {
	const names = listPages(group)
		.map((page) => page.slug)
		.join(', ');

	if (!name) {
		fail(`Missing name. Available: ${names}`);
	}

	return (
		getPageMarkdown(group, name) ??
		fail(`Unknown ${group.slice(0, -1)} "${name}". Available: ${names}`)
	);
}

/** Change a path from `index.md`, such as `/components/button.md`, into a command and a name. */
function fromPath(path: string): [string | undefined, string | undefined] {
	if (path === '/index.md') return ['index', undefined];
	if (path === '/design.md') return ['design', undefined];
	const match = path.match(/^\/(component|pattern)s\/([^/]+)\.md$/);
	return match ? [match[1], match[2]] : [undefined, undefined];
}

/** Generate the Markdown for the requested command. */
function run(command: string | undefined, name: string | undefined): string {
	if (command?.startsWith('/')) return run(...fromPath(command));

	switch (command) {
		case 'index':
			return getIndexMarkdown();
		case 'design':
			return getDesignMarkdown();
		case 'component':
			return pageMarkdown('components', name);
		case 'pattern':
			return pageMarkdown('patterns', name);
		default:
			return fail(usage);
	}
}

/** The generators resolve files from the package root, so run from there. */
process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const [command, name] = process.argv.slice(2);
process.stdout.write(run(command, name));
