/**
 * Round-trip tests for nodes that have an `operation` parameter but no `resource`.
 * Each test writes real or temp `__schema__` files, runs the generator, and reads
 * the generated type files from disk.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { orchestrateGeneration } from './generate-types';
import type { NodeTypeDescription } from './node-type-description';

const NODES_BASE_SRC = path.resolve(__dirname, '../../../../nodes-base/nodes');

/** All generated `.ts` files of one node, keyed by the path relative to the node dir. */
function readGeneratedTypeFiles(outputDir: string, nodeFileName: string): Map<string, string> {
	const nodeDir = path.join(outputDir, 'nodes', 'n8n-nodes-base', nodeFileName);
	const files = new Map<string, string>();
	const entries = fs.readdirSync(nodeDir, { recursive: true, encoding: 'utf-8' });
	for (const entry of entries) {
		if (!entry.endsWith('.ts')) continue;
		files.set(entry.split(path.sep).join('/'), fs.readFileSync(path.join(nodeDir, entry), 'utf-8'));
	}
	return files;
}

/** One generated file. Throws when the generator did not write it. */
function generatedFile(files: Map<string, string>, relativePath: string): string {
	const content = files.get(relativePath);
	if (content === undefined) {
		throw new Error(`${relativePath} was not generated. Files: ${[...files.keys()].join(', ')}`);
	}
	return content;
}

/** The text of `type <name> = { ... }` in a generated file, up to the next type or comment. */
function outputTypeBody(content: string, typeName: string): string {
	const start = content.indexOf(`type ${typeName} = {`);
	if (start === -1) throw new Error(`${typeName} not found in:\n${content}`);
	const rest = content.slice(start);
	const end = rest.search(/\n(?:\/\/|type )/);
	return end === -1 ? rest : rest.slice(0, end);
}

describe('generated output types for nodes split by operation only', () => {
	let packageDir: string;
	let outputDir: string;
	const originalCwd = process.cwd();

	beforeEach(() => {
		packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-operation-split-'));
		outputDir = path.join(packageDir, 'out');
		fs.mkdirSync(path.join(packageDir, 'dist', 'nodes'), { recursive: true });
		// Schema discovery searches `<cwd>/dist/nodes` first.
		process.chdir(packageDir);
	});

	afterEach(() => {
		process.chdir(originalCwd);
		fs.rmSync(packageDir, { recursive: true, force: true });
	});

	function writeSchemas(nodeFolder: string, versionDir: string, files: Record<string, object>) {
		const dir = path.join(packageDir, 'dist', 'nodes', nodeFolder, '__schema__', versionDir);
		fs.mkdirSync(dir, { recursive: true });
		for (const [name, schema] of Object.entries(files)) {
			fs.writeFileSync(path.join(dir, name), JSON.stringify(schema));
		}
	}

	describe('real Jwt node', () => {
		let files: Map<string, string>;

		beforeEach(async () => {
			fs.cpSync(
				path.join(NODES_BASE_SRC, 'Jwt', '__schema__'),
				path.join(packageDir, 'dist', 'nodes', 'Jwt', '__schema__'),
				{ recursive: true },
			);
			// A computed path keeps tsc from type-checking nodes-base source.
			const modulePath = path.join(NODES_BASE_SRC, 'Jwt', 'Jwt.node.ts');
			const { Jwt } = (await import(modulePath)) as {
				Jwt: new () => { description: unknown };
			};
			const description = new Jwt().description as NodeTypeDescription;
			await orchestrateGeneration({
				nodes: [{ ...description, name: 'n8n-nodes-base.jwt' }],
				outputDir,
			});
			files = readGeneratedTypeFiles(outputDir, 'jwt');
		}, 60_000);

		it('types the sign output with the token field', () => {
			const body = outputTypeBody(generatedFile(files, 'v1/operation_sign.ts'), 'OutputItem');

			expect(body).toContain('token?: string');
			expect(body).not.toContain('payload');
		});

		it('names the default operation in the version index', () => {
			expect(generatedFile(files, 'v1/index.ts')).toContain(' * Default operation: sign\n');
		});

		it('names the operation value in the first line of each operation file', () => {
			expect(generatedFile(files, 'v1/operation_sign.ts').split('\n')[0]).toMatch(
				/^\/\/ JWT v1 — operation=sign(?:: |$)/,
			);
			expect(generatedFile(files, 'v1/operation_decode.ts').split('\n')[0]).toMatch(
				/^\/\/ JWT v1 — operation=decode(?:: |$)/,
			);
		});

		it('types the decode output with the payload field', () => {
			const body = outputTypeBody(generatedFile(files, 'v1/operation_decode.ts'), 'OutputItem');

			expect(body).toContain('payload?:');
			expect(body).not.toContain('token?:');
		});
	});

	describe('temp node with two operations', () => {
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.opSplitTest',
			displayName: 'Op Split Test',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [
						{ name: 'A', value: 'a' },
						{ name: 'B', value: 'b' },
					],
					default: 'a',
				},
				{
					displayName: 'Simplify',
					name: 'simple',
					type: 'boolean',
					default: true,
					displayOptions: { show: { operation: ['a'] } },
				},
			],
		};

		beforeEach(async () => {
			writeSchemas('OpSplitTest', 'v1.0.0', {
				'a.json': { type: 'object', properties: { aField: { type: 'string' } } },
				'a.simple-false.json': { type: 'object', properties: { aRawField: { type: 'number' } } },
				'b.json': { type: 'object', properties: { bField: { type: 'boolean' } } },
			});
			await orchestrateGeneration({ nodes: [node], outputDir });
		});

		it('gives each operation its own output type', () => {
			const files = readGeneratedTypeFiles(outputDir, 'opSplitTest');

			const aBody = outputTypeBody(generatedFile(files, 'v1/operation_a.ts'), 'OutputItem');
			const bBody = outputTypeBody(generatedFile(files, 'v1/operation_b.ts'), 'OutputItem');
			expect(aBody).toContain('aField?: string');
			expect(aBody).not.toContain('bField');
			expect(bBody).toContain('bField?: boolean');
			expect(bBody).not.toContain('aField');
		});

		it('includes the parameter variant of an operation', () => {
			const files = readGeneratedTypeFiles(outputDir, 'opSplitTest');
			const content = generatedFile(files, 'v1/operation_a.ts');

			expect(outputTypeBody(content, 'OutputItemSimpleFalse')).toContain('aRawField?: number');
		});
	});

	it('types a node with one operation and one operation schema', async () => {
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.singleOpTest',
			displayName: 'Single Op Test',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [{ name: 'Only', value: 'only' }],
					default: 'only',
				},
			],
		};
		writeSchemas('SingleOpTest', 'v1.0.0', {
			'only.json': { type: 'object', properties: { onlyField: { type: 'string' } } },
		});

		await orchestrateGeneration({ nodes: [node], outputDir });

		const files = readGeneratedTypeFiles(outputDir, 'singleOpTest');
		const allContent = [...files.values()].join('\n');
		expect(allContent).toContain('onlyField?: string');
	});

	it('keeps a mode field in the parameters of an operation', async () => {
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.opModeTest',
			displayName: 'Op Mode Test',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [
						{ name: 'Round', value: 'roundDate' },
						{ name: 'Format', value: 'formatDate' },
					],
					default: 'roundDate',
				},
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					options: [
						{ name: 'Round Down', value: 'roundDown' },
						{ name: 'Round Up', value: 'roundUp' },
					],
					default: 'roundDown',
					displayOptions: { show: { operation: ['roundDate'] } },
				},
			],
		};

		await orchestrateGeneration({ nodes: [node], outputDir });

		const files = readGeneratedTypeFiles(outputDir, 'opModeTest');
		expect(generatedFile(files, 'v1/operation_round_date.ts')).toContain("'roundUp'");
	});

	it('does not use an operation schema as the output of a node without operations', async () => {
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.noOpTest',
			displayName: 'No Op Test',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			properties: [{ displayName: 'Value', name: 'value', type: 'string', default: '' }],
		};
		writeSchemas('NoOpTest', 'v1.0.0', {
			'send.json': { type: 'object', properties: { sendField: { type: 'string' } } },
		});

		await orchestrateGeneration({ nodes: [node], outputDir });

		const content = generatedFile(readGeneratedTypeFiles(outputDir, 'noOpTest'), 'v1.ts');
		expect(content).not.toContain('sendField');
	});

	it('keeps the output.json type of a trigger', async () => {
		const node: NodeTypeDescription = {
			name: 'n8n-nodes-base.triggerOutputTest',
			displayName: 'Trigger Output Test',
			group: ['trigger'],
			version: 1,
			inputs: [],
			outputs: ['main'],
			properties: [{ displayName: 'Event', name: 'event', type: 'string', default: '' }],
		};
		writeSchemas('TriggerOutputTest', 'v1.0.0', {
			'output.json': { type: 'object', properties: { triggerField: { type: 'string' } } },
		});

		await orchestrateGeneration({ nodes: [node], outputDir });

		const content = generatedFile(readGeneratedTypeFiles(outputDir, 'triggerOutputTest'), 'v1.ts');
		expect(outputTypeBody(content, 'OutputItem')).toContain('triggerField?: string');
	});
});
