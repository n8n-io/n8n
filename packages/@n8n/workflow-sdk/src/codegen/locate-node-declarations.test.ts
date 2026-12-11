import { buildImports } from './emit-instance-ai';
import { generateWorkflowCode } from './index';
import { locateNodeDeclarations } from './locate-node-declarations';
import type { WorkflowJSON } from '../types/base';

function lineOf(code: string, text: string): number {
	const index = code.split('\n').findIndex((line) => line.includes(text));
	if (index < 0) throw new Error(`"${text}" not in code`);
	return index + 1;
}

describe('locateNodeDeclarations', () => {
	it('locates every node in generated source, including nodes without an emitted id', () => {
		const workflow: WorkflowJSON = {
			name: 'W',
			nodes: [
				{
					id: 'shared',
					name: 'Start',
					type: 'n8n-nodes-base.manualTrigger',
					typeVersion: 1,
					position: [0, 0],
					parameters: {},
				},
				{
					id: 'shared',
					name: 'Second',
					type: 'n8n-nodes-base.noOp',
					typeVersion: 1,
					position: [200, 0],
					parameters: {},
				},
				{
					id: 'note',
					name: 'Notes',
					type: 'n8n-nodes-base.stickyNote',
					typeVersion: 1,
					position: [0, 200],
					parameters: { content: '# Notes\nname: Notes' },
				},
			],
			connections: { Start: { main: [[{ node: 'Second', type: 'main', index: 0 }]] } },
		};
		const body = generateWorkflowCode({ workflow, includeNodeIds: true });
		const code = `${buildImports(body)}\n\n${body}`;

		expect(locateNodeDeclarations(code)).toEqual([
			{ name: 'Start', id: 'shared', line: lineOf(code, 'trigger({') },
			{ name: 'Second', line: lineOf(code, 'const second = node({') },
			{ name: 'Notes', id: 'note', line: lineOf(code, 'sticky(`') },
		]);
	});

	it('ignores node-head text inside strings, templates, and parameters', () => {
		const code = [
			"import { node, sticky, workflow } from '@n8n/workflow-sdk';",
			'',
			'const carrier = node({',
			"  type: 'n8n-nodes-base.set',",
			'  version: 3.4,',
			'  config: {',
			"    name: 'config: {',",
			'    parameters: {',
			"      config: { name: 'Second' },",
			"      assignments: [{ name: 'Second', value: 'x' }],",
			'      body: `line one',
			"], { name: 'Second'",
			'line three`',
			'    }',
			'  }',
			'});',
			'const second = node({',
			"  type: 'n8n-nodes-base.noOp',",
			'  version: 1,',
			"  config: { name: 'Second' }",
			'});',
			"export default workflow('w', 'W').add(carrier).to(second).add(sticky(`# Notes",
			"], { name: 'Third'",
			"name: 'Fourth'`, [], { name: 'Notes', color: 4 }));",
		].join('\n');

		expect(locateNodeDeclarations(code)).toEqual([
			{ name: 'config: {', line: 3 },
			{ name: 'Second', line: 17 },
			{ name: 'Notes', line: 22 },
		]);
	});

	it('reads the options of both sticky signatures', () => {
		const code = [
			"const a = sticky('## A', { name: 'Note A', id: 'sa' });",
			"const b = sticky('## B', [a], { name: 'Note B' });",
			"const c = sticky('## C', [a]);",
			"const d = sticky('## D');",
		].join('\n');

		expect(locateNodeDeclarations(code)).toEqual([
			{ name: 'Note A', id: 'sa', line: 1 },
			{ name: 'Note B', line: 2 },
		]);
	});

	it('reads names from template literals and quoted keys, and tolerates TypeScript annotations', () => {
		const code = [
			"import type { NodeInstance } from '@n8n/workflow-sdk';",
			"const first: NodeInstance = node({ type: 't', version: 1, config: { \"name\": `First`, id: 'n1' } });",
			"const second = node({ type: 't', version: 1, config: { name: `${prefix} Second` } });",
		].join('\n');

		expect(locateNodeDeclarations(code)).toEqual([
			{ name: 'First', id: 'n1', line: 2 },
			{ line: 3 },
		]);
	});

	describe('compact syntax', () => {
		it('locates every node in generated compact source', () => {
			const workflow: WorkflowJSON = {
				name: 'W',
				nodes: [
					{
						id: 'start-id',
						name: 'Start',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
					{
						id: 'check-id',
						name: 'Check',
						type: 'n8n-nodes-base.if',
						typeVersion: 2.2,
						position: [200, 0],
						parameters: {},
					},
					{
						id: 'agent-id',
						name: 'Agent',
						type: '@n8n/n8n-nodes-langchain.agent',
						typeVersion: 3,
						position: [400, 0],
						parameters: { text: "name: 'Not A Node'" },
					},
					{
						id: 'model-id',
						name: 'Model',
						type: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
						typeVersion: 1.3,
						position: [400, 200],
						parameters: {},
					},
					{
						id: 'merge-id',
						name: 'Combine',
						type: 'n8n-nodes-base.merge',
						typeVersion: 3.2,
						position: [600, 0],
						parameters: {},
					},
					{
						id: 'loop-id',
						name: 'Loop',
						type: 'n8n-nodes-base.splitInBatches',
						typeVersion: 3,
						position: [800, 0],
						parameters: {},
					},
					{
						id: 'note-id',
						name: 'Notes',
						type: 'n8n-nodes-base.stickyNote',
						typeVersion: 1,
						position: [0, 200],
						parameters: { content: '# Notes' },
					},
				],
				connections: {
					Start: { main: [[{ node: 'Check', type: 'main', index: 0 }]] },
					Check: {
						main: [
							[{ node: 'Agent', type: 'main', index: 0 }],
							[{ node: 'Combine', type: 'main', index: 1 }],
						],
					},
					Agent: { main: [[{ node: 'Combine', type: 'main', index: 0 }]] },
					Model: { ai_languageModel: [[{ node: 'Agent', type: 'ai_languageModel', index: 0 }]] },
					Combine: { main: [[{ node: 'Loop', type: 'main', index: 0 }]] },
					Loop: { main: [[], [{ node: 'Loop', type: 'main', index: 0 }]] },
				},
			};

			for (const includeNodeIds of [true, false]) {
				const body = generateWorkflowCode({ workflow, syntax: 'compact', includeNodeIds });
				const code = `${buildImports(body)}\n\n${body}`;
				const id = (value: string) => (includeNodeIds ? { id: value } : {});

				// The wiring calls `splitInBatches(loop)` and `nextBatch(loop)` declare no node.
				expect(locateNodeDeclarations(code)).toEqual([
					{ name: 'Model', ...id('model-id'), line: lineOf(code, 'const model = languageModel(') },
					{ name: 'Start', ...id('start-id'), line: lineOf(code, 'const start = trigger(') },
					{ name: 'Check', ...id('check-id'), line: lineOf(code, 'const check = ifElse(') },
					{ name: 'Agent', ...id('agent-id'), line: lineOf(code, 'const agent = node(') },
					{ name: 'Combine', ...id('merge-id'), line: lineOf(code, 'const combine = merge(') },
					{ name: 'Loop', ...id('loop-id'), line: lineOf(code, 'const loop = node(') },
					{ name: 'Notes', ...id('note-id'), line: lineOf(code, 'sticky(') },
				]);
			}
		});

		it('reads the name and the id of every factory', () => {
			const code = [
				"const a = node('httpRequest', 'A', { url: 'x' }, { version: 4.3, id: 'a1' });",
				"const b = trigger('manualTrigger', 'B');",
				"const c = tool('gmailTool', `C`, {}, { id: 'c1' });",
				"const d = languageModel('langchain.lmChatOpenAi', 'D', {});",
				"const e = ifElse('E', { conditions: [] }, { id: 'e1' });",
				"const f = switchCase('F');",
				"const g = merge('G', {}, { version: 3.2, id: 'g1' });",
				"const h = splitInBatches('H', { batchSize: 10 }, { id: 'h1' });",
				"export default workflow('W').add(b).to(a);",
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([
				{ name: 'A', id: 'a1', line: 1 },
				{ name: 'B', line: 2 },
				{ name: 'C', id: 'c1', line: 3 },
				{ name: 'D', line: 4 },
				{ name: 'E', id: 'e1', line: 5 },
				{ name: 'F', line: 6 },
				{ name: 'G', id: 'g1', line: 7 },
				{ name: 'H', id: 'h1', line: 8 },
			]);
		});

		it('locates nodes without a name', () => {
			const code = [
				"const a = node('httpRequest', { url: 'x' }, { id: 'a1' });",
				"const b = node('noOp');",
				"const c = ifElse({ conditions: [] }, { id: 'c1' });",
				'const d = merge();',
				'const e = node(`set`, { name: `Not The Name` });',
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([
				{ id: 'a1', line: 1 },
				{ line: 2 },
				{ id: 'c1', line: 3 },
				{ line: 4 },
				{ line: 5 },
			]);
		});

		it('reads a node config in the parameters position', () => {
			const code = [
				"const a = node('slack', 'A', { parameters: { text: 'hi' }, id: 'a1' });",
				"const b = node('slack', { parameters: { text: 'hi' }, name: 'B', id: 'b1' });",
				"const c = node('langchain.agent', 'C', { subnodes: { model: m }, id: 'c1' });",
				// With options, the third argument is the parameters, so its `id` is a parameter.
				"const d = node('custom', 'D', { parameters: { a: 1 }, id: 'no' }, { id: 'd1' });",
				"const e = node('custom', 'E', { id: 'no', name: 'No' });",
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([
				{ name: 'A', id: 'a1', line: 1 },
				{ name: 'B', id: 'b1', line: 2 },
				{ name: 'C', id: 'c1', line: 3 },
				{ name: 'D', id: 'd1', line: 4 },
				{ name: 'E', line: 5 },
			]);
		});

		it('ignores calls that are not node declarations', () => {
			const code = [
				"const cred = newCredential('Name', 'id');",
				"const text = expr('{{ $json.name }}');",
				"const hint = placeholder('Your name');",
				"const loop = node('splitInBatches', 'Loop', {}, { version: 3 });",
				"const other = helper('httpRequest', 'Other', {}, { id: 'x' });",
				"const local = sdk.node('httpRequest', 'Member', {});",
				"const dynamic = node(type, 'Dynamic');",
				"export default workflow('wf-id', 'Name')",
				'  .add(splitInBatches(loop).onEachBatch(nextBatch(loop)))',
				'  .add(merge(mergeNode, { input0: loop }));',
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([{ name: 'Loop', line: 4 }]);
		});

		it('ignores compact node heads inside strings and parameters', () => {
			const code = [
				"const carrier = node('set', 'Carrier', {",
				"  text: \"node('noOp', 'Fake', {}, { id: 'fake' })\",",
				"  nested: { name: 'Nested', id: 'nested' },",
				'  body: `line one',
				"const x = node('noOp', 'Template');",
				'line three`',
				"}, { version: 3.4, id: 'real' });",
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([{ name: 'Carrier', id: 'real', line: 1 }]);
		});

		it('locates the object form and the compact form in the same source', () => {
			const code = [
				"const a = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'A', id: 'a1' } });",
				"const b = node('noOp', 'B', {}, { id: 'b1' });",
				"const c = merge({ version: 3.2, config: { name: 'C' } });",
			].join('\n');

			expect(locateNodeDeclarations(code)).toEqual([
				{ name: 'A', id: 'a1', line: 1 },
				{ name: 'B', id: 'b1', line: 2 },
				{ name: 'C', line: 3 },
			]);
		});
	});

	it('returns nothing for source that does not parse', () => {
		expect(locateNodeDeclarations("const a = node({ config: { name: 'A' }")).toEqual([]);
	});
});
