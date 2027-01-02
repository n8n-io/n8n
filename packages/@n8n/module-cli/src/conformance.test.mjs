import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FRONTEND_TEMPLATE_DIR, frontendFiles } from './frontend.mjs';
import { modulesRoot, renderTemplate, substitutionsFor } from './scaffold.mjs';

/**
 * Each frontend module keeps these files in its own package, because the tools read them from the
 * package directory. The scaffolder writes them from the templates, and nothing else keeps them in
 * step. This suite compares each one with what the scaffolder writes for the module today.
 */
const COMPARED_FILES = [
	'biome.jsonc',
	'oxlint.config.mts',
	'vize-lint.config.mjs',
	'stylelint.config.mjs',
	'src/__tests__/setup.ts',
	'vite.config.ts',
	'tsconfig.json',
	'tsconfig.vite.json',
];

/**
 * The only allowed differences. Each entry names one module, one file or one `scripts.<key>` of
 * `package.json`, and why it differs. `absent`: the module must not have it. `differs`: the module
 * has it in another form. An entry that no longer applies fails, so remove it.
 */
const EXCEPTIONS = [
	...[
		'vize-lint.config.mjs',
		'stylelint.config.mjs',
		'scripts.lint:styles',
		'scripts.lint:styles:fix',
	].map((target) => ({
		module: 'instance-registry',
		target,
		kind: 'absent',
		reason: 'The module is a store only. It has no `.vue` or style files to lint.',
	})),
	...['scripts.lint', 'scripts.lint:fix'].map((target) => ({
		module: 'instance-registry',
		target,
		kind: 'differs',
		reason: 'The module has no `.vue` files, so `lint` has no `vize` step.',
	})),
	{
		module: 'instance-registry',
		target: 'src/__tests__/setup.ts',
		kind: 'differs',
		reason:
			'The module has no UI and no strings. Its tests boot Pinia only, without `@n8n/frontend-test-utils`.',
	},
	{
		module: 'roles',
		target: 'src/__tests__/setup.ts',
		kind: 'differs',
		reason:
			'The dialogs of the module attach to the modals container of the shell, so the setup adds it.',
	},
];

const modules = readdirSync(modulesRoot)
	.filter((name) => existsSync(join(modulesRoot, name, 'frontend', 'package.json')))
	.sort();

const templateFor = (name, target) => {
	const entry = frontendFiles(name).find(([, path]) => path === target);
	if (!entry) throw new Error(`The scaffolder writes no ${target}`);
	return entry[0];
};

const render = (name, target) =>
	renderTemplate(FRONTEND_TEMPLATE_DIR, templateFor(name, target), substitutionsFor(name));

const readScripts = (json) => JSON.parse(json).scripts ?? {};

/** One case per module and file, and per module and script, so a failure names both. */
const cases = modules.flatMap((name) => {
	const dir = join(modulesRoot, name, 'frontend');

	const files = COMPARED_FILES.map((target) => {
		const path = join(dir, target);
		return {
			name,
			target,
			expected: render(name, target),
			actual: existsSync(path) ? readFileSync(path, 'utf8') : undefined,
		};
	});

	const expectedScripts = readScripts(render(name, 'package.json'));
	const actualScripts = readScripts(readFileSync(join(dir, 'package.json'), 'utf8'));
	const scripts = [
		...new Set([...Object.keys(expectedScripts), ...Object.keys(actualScripts)]),
	].map((key) => ({
		name,
		target: `scripts.${key}`,
		expected: expectedScripts[key],
		actual: actualScripts[key],
	}));

	return [...files, ...scripts];
});

const exceptionFor = ({ name, target }) =>
	EXCEPTIONS.find((exception) => exception.module === name && exception.target === target);

describe('frontend modules match the scaffolder templates', () => {
	it('finds the frontend modules', () => {
		// A moved path must not turn this suite into zero green cases.
		expect(modules.length).toBeGreaterThan(0);
	});

	it.each(EXCEPTIONS)('exception $module $target has a reason and a module', (exception) => {
		expect(exception.reason.trim()).not.toBe('');
		expect(modules).toContain(exception.module);
		expect(cases.some((c) => c.name === exception.module && c.target === exception.target)).toBe(
			true,
		);
	});

	it.each(cases)('$name: $target', (c) => {
		const exception = exceptionFor(c);

		if (exception?.kind === 'absent') {
			expect(c.actual, `Exception is stale: ${c.name} has ${c.target}`).toBeUndefined();
			return;
		}

		if (exception?.kind === 'differs') {
			expect(c.actual, `${c.name} has no ${c.target}`).toBeDefined();
			expect(c.actual, `Exception is stale: ${c.name} ${c.target} matches the template`).not.toBe(
				c.expected,
			);
			return;
		}

		expect(c.actual, `${c.name} ${c.target} differs from the scaffolder template`).toBe(c.expected);
	});
});
