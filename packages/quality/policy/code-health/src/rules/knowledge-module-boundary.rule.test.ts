import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { KnowledgeModuleBoundaryRule } from './knowledge-module-boundary.rule.js';

describe('KnowledgeModuleBoundaryRule', () => {
	let rootDir: string;
	const modules = 'packages/cli/src/modules';

	function write(file: string, content: string) {
		const fullPath = path.join(rootDir, file);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
	}

	const analyze = () => new KnowledgeModuleBoundaryRule().analyze({ rootDir });

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-boundary-'));
		write(
			'packages/cli/tsconfig.json',
			JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
		);
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('rejects imports from modules/agents inside modules/knowledge', () => {
		write(`${modules}/agents/agent.service.ts`, 'export class AgentService {}');
		write(
			`${modules}/knowledge/files/file.service.ts`,
			"import { AgentService } from '@/modules/agents/agent.service';",
		);

		expect(analyze()).toEqual([
			expect.objectContaining({
				line: 1,
				message: expect.stringContaining('must not import from modules/agents'),
			}),
		]);
	});

	it('rejects direct and indirect re-exports of modules/knowledge from consumers', () => {
		write(`${modules}/knowledge/index.ts`, 'export const knowledgeToken = 1;');
		write(`${modules}/agents/index.ts`, "export { knowledgeToken } from '@/modules/knowledge';");
		write(
			`${modules}/agents/indirect.ts`,
			"import { knowledgeToken } from '@/modules/knowledge';\nexport { knowledgeToken };",
		);

		expect(analyze()).toHaveLength(2);
	});

	it('allows direct imports from modules/knowledge and test imports inside knowledge', () => {
		write(`${modules}/agents/agent.service.ts`, 'export class AgentService {}');
		write(`${modules}/knowledge/index.ts`, 'export const knowledgeToken = 1;');
		write(`${modules}/agents/consumer.ts`, "import { knowledgeToken } from '@/modules/knowledge';");
		write(
			`${modules}/knowledge/__tests__/file.service.test.ts`,
			"import { AgentService } from '@/modules/agents/agent.service';",
		);

		expect(analyze()).toEqual([]);
	});
});
