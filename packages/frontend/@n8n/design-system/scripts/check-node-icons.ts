import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';

/**
 * Check that a folder holds exactly one `<name>.svg` file for each `node:<name>` icon name.
 *
 * The build runs this on `dist/node-icons`, and a test runs it on the source folder.
 * External tools read `@n8n/design-system/node-icons/<name>.svg`, so a missing or
 * misnamed file must stop the build.
 */
export function checkNodeIcons(directory: string, names: readonly string[]) {
	assert(existsSync(directory), `Missing node icon folder: ${directory}`);

	const expected = new Set(names.map((name) => `${name.replace(/^node:/, '')}.svg`));
	const actual = new Set(readdirSync(directory).filter((file) => file.endsWith('.svg')));

	const missing = [...expected].filter((file) => !actual.has(file));
	const unlisted = [...actual].filter((file) => !expected.has(file));

	assert(
		missing.length === 0,
		`Missing node icon files in ${directory}: ${missing.join(', ')}. Add the SVG or remove the name from nodeIconNames.`,
	);
	assert(
		unlisted.length === 0,
		`Node icon files in ${directory} without a name in nodeIconNames: ${unlisted.join(', ')}.`,
	);
}
