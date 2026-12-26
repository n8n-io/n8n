import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	BackendModuleDependenciesRule,
	MANIFEST_PATH,
} from './backend-module-dependencies.rule.js';

describe('BackendModuleDependenciesRule', () => {
	let rootDir: string;
	const modules = 'packages/cli/src/modules';

	function write(file: string, content: string) {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	const analyze = () => new BackendModuleDependenciesRule().analyze({ rootDir });

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'backend-module-dependencies-'));
		write(
			'packages/cli/tsconfig.json',
			JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
		);
		write(
			MANIFEST_PATH,
			`export const MODULE_MANIFEST = defineModules({
	skills: { default: true },
	'source-control': {},
	insights: {},
	agents: { default: true, requires: ['skills'], optional: ['insights'] },
});`,
		);
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it.each([
		"import { a } from '../source-control.ee/a';",
		"import { a } from '@/modules/source-control.ee/a';",
		"const a = await import('@/modules/source-control.ee/a.js');",
		"import { a } from '@n8n/backend-module-source-control';",
	])('reports an undeclared dependency: %s', (source) => {
		write(`${modules}/agents/example.ts`, source);

		expect(analyze()).toEqual([
			expect.objectContaining({
				file: path.join(rootDir, MANIFEST_PATH),
				line: 5,
				message: expect.stringContaining('"agents" imports the module "source-control"'),
				suggestion: expect.stringContaining('src/modules/agents/example.ts:1'),
			}),
		]);
	});

	it('reports each pair of modules once', () => {
		write(`${modules}/agents/a.ts`, "import '../source-control.ee/a';");
		write(`${modules}/agents/b.ts`, "import '../source-control.ee/b';");

		expect(analyze()).toHaveLength(1);
	});

	it.each([
		['a required module', 'agents/a.ts', "import { a } from '../skills';"],
		['an optional module', 'agents/a.ts', "import { a } from '@n8n/backend-module-insights/x';"],
		['a type', 'agents/a.ts', "import type { A } from '../source-control.ee/a';"],
		['its own files', 'agents/a.ts', "import { b } from './b';"],
		['a directory that is not a module', 'agents/a.ts', "import { a } from '../workflow-index/a';"],
		[
			'a test import',
			'agents/__tests__/a.test.ts',
			"import { a } from '../../source-control.ee/a';",
		],
	])('allows %s', (_case, file, source) => {
		write(`${modules}/${file}`, source);

		expect(analyze()).toEqual([]);
	});

	it('reports a legacy requirement, but accepts its import', () => {
		write(
			MANIFEST_PATH,
			`export const MODULE_MANIFEST = defineModules({
	skills: { default: true },
	agents: { requires: [{ module: 'skills', legacy: 'warn' }] },
});`,
		);
		write(`${modules}/agents/a.ts`, "import { a } from '../skills';");

		expect(analyze()).toEqual([
			expect.objectContaining({
				line: 3,
				message: 'The module "agents" has a legacy requirement on the module "skills".',
			}),
		]);
	});

	it('reports a manifest that it cannot read', () => {
		write(MANIFEST_PATH, 'export const MODULE_MANIFEST = {};');

		expect(analyze()).toEqual([
			expect.objectContaining({ message: expect.stringContaining('finds no modules') }),
		]);
	});
});
