import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ModuleOwnershipRule } from './module-ownership.rule.js';

const CATCH_ALL = '*  @n8n-io/qa-dx';

describe('ModuleOwnershipRule', () => {
	let rootDir: string;

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-health-module-ownership-'));
	});

	afterEach(() => {
		fs.rmSync(rootDir, { recursive: true, force: true });
	});

	function writeFile(file: string, content = ''): void {
		const full = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, content);
	}

	function analyze(owners: string[], knownGaps: string[] = []) {
		writeFile('OWNERS', [CATCH_ALL, ...owners, ''].join('\n'));
		const rule = new ModuleOwnershipRule();
		rule.configure({ options: { knownGaps } });
		return rule.analyze({ rootDir });
	}

	it('accepts a module with a line of its own', () => {
		writeFile('packages/modules/insights/backend/package.json');
		writeFile('packages/modules/insights/frontend/package.json');

		expect(analyze(['packages/modules/insights/    @n8n-io/ligo required'])).toEqual([]);
	});

	it('reports a module that only the catch-all line covers', () => {
		writeFile('packages/modules/mcp/frontend/package.json');

		expect(analyze([])).toMatchObject([
			{
				rule: 'module-ownership',
				severity: 'error',
				file: path.join(rootDir, 'OWNERS'),
				message: 'packages/modules/mcp/ has no line in OWNERS.',
				suggestion: expect.stringContaining('"packages/modules/mcp/ @n8n-io/<team>"'),
			},
		]);
	});

	it('does not take the line of a module with a longer name', () => {
		writeFile('packages/modules/mcp/frontend/package.json');
		writeFile('packages/modules/mcp-servers/frontend/package.json');

		expect(analyze(['packages/modules/mcp-servers/ @n8n-io/ai-surfaces'])).toHaveLength(1);
	});

	it('does not take a commented line', () => {
		writeFile('packages/modules/mcp/frontend/package.json');

		expect(analyze(['# packages/modules/mcp/ @n8n-io/ai-surfaces'])).toHaveLength(1);
	});

	it('accepts a module with a line for each half', () => {
		writeFile('packages/modules/data-table/backend/package.json');

		expect(analyze(['packages/modules/data-table/backend/ @n8n-io/knowledge'])).toEqual([]);
	});

	it('reports a second half that has no line', () => {
		writeFile('packages/modules/data-table/backend/package.json');
		writeFile('packages/modules/data-table/frontend/package.json');

		expect(
			analyze(['packages/modules/data-table/backend/ @n8n-io/knowledge']).map((v) => v.message),
		).toEqual(['packages/modules/data-table/frontend/ has no line in OWNERS.']);
	});

	it('ignores files beside the modules, and leftovers of a module from another branch', () => {
		writeFile('packages/modules/AGENTS.md');
		writeFile('packages/modules/old/frontend/node_modules/vue/package.json');
		fs.mkdirSync(path.join(rootDir, 'packages/modules/empty'));

		expect(analyze([])).toEqual([]);
	});

	describe('known gaps', () => {
		it('accepts a module without an owner', () => {
			writeFile('packages/modules/custom-fields/backend/package.json');

			expect(analyze([], ['custom-fields'])).toEqual([]);
		});

		it.each([
			['has an owner', ['packages/modules/custom-fields/ @n8n-io/iam'], true],
			['is gone', [], false],
		])('reports an entry whose module %s', (_reason, owners, exists) => {
			if (exists) writeFile('packages/modules/custom-fields/backend/package.json');

			expect(analyze(owners, ['custom-fields'])).toMatchObject([
				{ suggestion: expect.stringContaining('Remove "custom-fields" from `knownGaps`') },
			]);
		});
	});
});
