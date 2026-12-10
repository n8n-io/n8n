import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { modulePackages } from '@n8n/frontend-vite-config';

/**
 * The manifest imports each module package through its descriptor subpath,
 * `@n8n/frontend-module-<id>/<id>.module`, and never through the package barrel.
 *
 * The manifest is in the static import graph of `main.ts`, so all that it imports goes into the
 * boot chunk. A barrel import pulls in all that the barrel exports. A manifest line written by
 * hand can bring a barrel back, and the build does not fail. This test fails.
 */

// vitest sets the cwd to the package root. Under jsdom, `import.meta.url` is not a file URL.
const editorUiDir = process.cwd();
const packagesDir = resolve(editorUiDir, '..', '..');

const MODULE_PREFIX = '@n8n/frontend-module-';
// The SDK has the module prefix, but it is not a module.
const SDK = '@n8n/frontend-module-sdk';

const manifest = readFileSync(join(editorUiDir, 'src', 'app', 'modules.manifest.ts'), 'utf8');

const moduleImports = [...manifest.matchAll(/^import\b[^;]*?\bfrom\s+'([^']+)';/gm)]
	.map(([, specifier]) => specifier)
	.filter((specifier) => specifier.startsWith(MODULE_PREFIX) && specifier !== SDK);

/** The package name and the descriptor subpath that a manifest import must use. */
const expected = (specifier: string) => {
	// The package name is the specifier up to the first `/` after the scope.
	const packageName = specifier.split('/').slice(0, 2).join('/');
	const id = packageName.slice(MODULE_PREFIX.length);

	return { packageName, id, subpath: `${packageName}/${id}.module` };
};

/** Find a package through its name. A directory name can differ (`log-streaming.ee`). */
const exportsOf = (packageName: string) => {
	const entry = modulePackages.find(({ name }) => name === packageName);
	if (!entry) return undefined;

	const packageJson = JSON.parse(
		readFileSync(join(packagesDir, entry.dir, 'package.json'), 'utf8'),
	) as { exports?: Record<string, string> };

	return packageJson.exports;
};

describe('modules.manifest.ts', () => {
	it('imports at least one module package', () => {
		// Without this, a change to the import regex would make the tests below pass on nothing.
		expect(moduleImports.length).toBeGreaterThan(0);
	});

	it.each(moduleImports)('imports %s through the descriptor subpath', (specifier) => {
		expect(specifier).toBe(expected(specifier).subpath);
	});

	it.each(moduleImports)('finds the package of %s, and it exports the subpath', (specifier) => {
		const { packageName, id } = expected(specifier);

		expect(exportsOf(packageName)?.[`./${id}.module`]).toBe(`./src/${id}.module.ts`);
	});
});
