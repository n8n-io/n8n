import { jsonParse } from 'n8n-workflow';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import {
	loadWorkflowDiagnosticsWorker,
	SANDBOX_TYPESCRIPT_VERSION,
	SDK_GLOBALS_DTS,
	SDK_GLOBALS_FILENAME,
	TSCONFIG_JSON,
	WORKFLOW_DIAGNOSTICS_FILENAME,
} from '../../../workspace/sandbox-typescript';

const exec = promisify(execFile);

describe('sandbox TypeScript diagnostics', () => {
	let root: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), 'workflow-diagnostics-'));
		await mkdir(join(root, 'node_modules/@n8n'), { recursive: true });
		await mkdir(join(root, 'src'));
		await writeFile(
			join(root, WORKFLOW_DIAGNOSTICS_FILENAME),
			await loadWorkflowDiagnosticsWorker(),
		);
		await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
		await writeFile(join(root, 'tsconfig.json'), TSCONFIG_JSON);
		await writeFile(join(root, SDK_GLOBALS_FILENAME), SDK_GLOBALS_DTS);
		await symlink(dirname(require.resolve('tsx/package.json')), join(root, 'node_modules/tsx'));
		await mkdir(join(root, 'node_modules/@types'));
		await symlink(
			dirname(require.resolve('@types/node/package.json')),
			join(root, 'node_modules/@types/node'),
		);
		const packageRoot = dirname(require.resolve('typescript/package.json'));
		expect(
			jsonParse<{ version: string }>(await readFile(join(packageRoot, 'package.json'), 'utf8'))
				.version,
		).toBe(SANDBOX_TYPESCRIPT_VERSION);
		await symlink(packageRoot, join(root, 'node_modules/typescript'));
		await symlink(
			dirname(require.resolve('@n8n/workflow-sdk/package.json')),
			join(root, 'node_modules/@n8n/workflow-sdk'),
		);
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	async function diagnose(source: string) {
		await writeFile(join(root, 'src/main.ts'), source);
		const { stdout } = await exec(
			process.execPath,
			['--import', 'tsx', WORKFLOW_DIAGNOSTICS_FILENAME, './src/main.ts'],
			{ cwd: root, timeout: 10_000 },
		);
		return jsonParse<string[]>(stdout);
	}

	it('returns both syntax errors in one result', async () => {
		const diagnostics = await diagnose(`declare function build(config: unknown): unknown;
const first = build({ config: { parameters: { value: true } });
const second = build({ config: { parameters: { value: true } });`);
		expect(diagnostics).toEqual([
			expect.stringMatching(/^src\/main.ts\(2,\d+\): error TS1005:/),
			expect.stringMatching(/^src\/main.ts\(3,\d+\): error TS1005:/),
		]);
	});

	describe('workflow file without the SDK import line', () => {
		const COMPACT_SOURCE = `const start = trigger('manualTrigger', 'Start');
const fetchData = node('httpRequest', 'Fetch Data', { url: 'https://example.com' });
const check = ifElse('Check', { conditions: [] });
const model = languageModel('langchain.lmChatOpenAi', 'Model');
const agent = node('langchain.agent', 'Agent', { text: expr('{{ $json.text }}') }, { subnodes: { model } });
export default workflow('Compact').add(start).to(fetchData).to(check.onTrue(agent));`;

		it('accepts the SDK functions as globals', async () => {
			expect(await diagnose(COMPACT_SOURCE)).toEqual([]);
		});

		it('gives the globals the types of the SDK exports', async () => {
			const diagnostics = await diagnose(`const start = trigger('manualTrigger', 'Start');
export default workflow('Typed').add(start).onDone();`);
			expect(diagnostics).toEqual([
				expect.stringContaining("src/main.ts(2,45): error TS2339: Property 'onDone'"),
			]);
		});

		it('accepts an import that has the name of a global', async () => {
			const diagnostics = await diagnose(`import { workflow, trigger } from '@n8n/workflow-sdk';
const start = trigger('manualTrigger', 'Start');
const done = node('noOp', 'Done');
export default workflow('Mixed').add(start).to(done);`);
			expect(diagnostics).toEqual([]);
		});

		it('reports the missing names in a sandbox that has no declaration file', async () => {
			await rm(join(root, SDK_GLOBALS_FILENAME));

			const diagnostics = await diagnose(COMPACT_SOURCE);
			expect(diagnostics).toEqual(
				expect.arrayContaining([
					expect.stringContaining("error TS2304: Cannot find name 'workflow'"),
				]),
			);
		});
	});

	it('returns SDK method errors and imported syntax and type errors together', async () => {
		await writeFile(
			join(root, 'src/chunk.ts'),
			"export const count: number = 'three';\nexport const broken = { value: };",
		);
		await writeFile(join(root, 'src/unrelated.ts'), "const unrelated: number = 'ignore';");
		const diagnostics = await diagnose(`import { workflow } from '@n8n/workflow-sdk';
import { count } from './chunk';
const wf = workflow('id', 'name');
wf.onError();
wf.onDone();
export default wf;`);
		expect(diagnostics).toEqual(
			expect.arrayContaining([
				expect.stringContaining('src/chunk.ts(1,14): error TS2322:'),
				expect.stringContaining('src/chunk.ts(2,32): error TS1109:'),
				expect.stringContaining('src/main.ts(4,4): error TS2554: Expected 1 arguments, but got 0.'),
				expect.stringContaining("src/main.ts(5,4): error TS2339: Property 'onDone'"),
			]),
		);
		expect(diagnostics).toHaveLength(4);
	});

	it('returns program errors once alongside source errors', async () => {
		await rm(join(root, 'node_modules/@types/node'));

		const diagnostics = await diagnose("export const count: number = 'three';");
		expect(diagnostics).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^error TS2688: Cannot find type definition file for 'node'\./),
				expect.stringContaining('src/main.ts(1,14): error TS2322:'),
			]),
		);
		expect(diagnostics).toHaveLength(2);
	});

	it('accepts supported SDK methods', async () => {
		const diagnostics = await diagnose(`import { workflow, node } from '@n8n/workflow-sdk';
const first = node({ type: 'n8n-nodes-base.noOp', version: 1, config: {} });
const failure = node({ type: 'n8n-nodes-base.noOp', version: 1, config: {} });
export default workflow('id', 'name').add(first.onError(failure));`);
		expect(diagnostics).toEqual([]);
	});

	it('preserves positions after Unicode characters and nested error messages', async () => {
		const source = `const emoji = '😀'; const count: number = 'three';
declare const actual: { nested: { value: string } };
const expected: { nested: { value: number } } = actual;`;
		const diagnostics = await diagnose(source);
		expect(diagnostics).toEqual(
			expect.arrayContaining([
				expect.stringContaining(`src/main.ts(1,${source.indexOf('count') + 1}): error TS2322:`),
				expect.stringMatching(/src\/main.ts\(3,\d+\): error TS2322:[\s\S]*\n.*nested.value/),
			]),
		);
	});

	it('accepts Node globals', async () => {
		expect(await diagnose("export const value = Buffer.from(process.env.VALUE ?? '');")).toEqual(
			[],
		);
	});
});
