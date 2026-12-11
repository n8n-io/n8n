/**
 * ParseValidateHandler with compact code that has no versions and uses the
 * parameter shorthands, against the real SDK. The tests check the workflow JSON.
 */
import { registerNodeVersions } from '@n8n/workflow-sdk';

import { ParseValidateHandler } from '../parse-validate-handler';

// The compact call form: short node types, no versions, parameter shorthands.
const COMPACT_CODE = `
const start = trigger('manualTrigger', 'Start');
const addField = node('set', 'Add Field', { assignments: [{ name: 'a', value: 1 }] });
const check = ifElse('Check', {
	conditions: [
		{ leftValue: expr('{{ $json.a }}'), operator: { type: 'number', operation: 'gt' }, rightValue: 0 },
	],
});
const summarize = node('langchain.agent', 'Summarize', {
	promptType: 'define',
	text: expr('Summarize {{ $json.a }}'),
	options: { systemMessage: 'You write short summaries.' },
});

export default workflow('Compact Workflow')
	.add(start)
	.to(addField)
	.to(check.onTrue(summarize));
`;

describe('ParseValidateHandler with version-less compact code', () => {
	beforeAll(() => {
		// The code has no versions, so the SDK needs a version source.
		// Vitest isolates test files, so these versions do not reach other files.
		registerNodeVersions({
			'n8n-nodes-base.manualTrigger': 1,
			'n8n-nodes-base.set': 3.4,
			'n8n-nodes-base.if': 2.3,
			'@n8n/n8n-nodes-langchain.agent': 3.1,
		});
	});

	const parse = async (code: string) =>
		await new ParseValidateHandler({ generatePinData: false }).parseAndValidate(code);

	it('expands short node types to full ids', async () => {
		const { workflow } = await parse(COMPACT_CODE);

		expect(workflow.name).toBe('Compact Workflow');
		expect(workflow.nodes.map((node) => [node.name, node.type])).toEqual([
			['Start', 'n8n-nodes-base.manualTrigger'],
			['Add Field', 'n8n-nodes-base.set'],
			['Check', 'n8n-nodes-base.if'],
			['Summarize', '@n8n/n8n-nodes-langchain.agent'],
		]);
	});

	it('takes typeVersion from the registered versions', async () => {
		const { workflow } = await parse(COMPACT_CODE);

		expect(workflow.nodes.map((node) => [node.name, node.typeVersion])).toEqual([
			['Start', 1],
			['Add Field', 3.4],
			['Check', 2.3],
			['Summarize', 3.1],
		]);
	});

	it('expands the IF conditions to the stored filter value', async () => {
		const { workflow } = await parse(COMPACT_CODE);

		const ifNode = workflow.nodes.find((node) => node.name === 'Check');
		expect(ifNode?.parameters?.conditions).toEqual({
			options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
			conditions: [
				{
					leftValue: '={{ $json.a }}',
					operator: { type: 'number', operation: 'gt' },
					rightValue: 0,
				},
			],
			combinator: 'and',
		});
	});

	it('gives the Set assignment an id and a type', async () => {
		const { workflow } = await parse(COMPACT_CODE);

		const setNode = workflow.nodes.find((node) => node.name === 'Add Field');
		expect(setNode?.parameters?.assignments).toEqual({
			assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }],
		});
	});

	it('validates the expanded workflow without warnings', async () => {
		const { warnings } = await parse(COMPACT_CODE);

		expect(warnings).toEqual([]);
	});

	it('wires the nodes as the chain describes', async () => {
		const { workflow } = await parse(COMPACT_CODE);

		expect(workflow.connections).toEqual({
			Start: { main: [[{ node: 'Add Field', type: 'main', index: 0 }]] },
			'Add Field': { main: [[{ node: 'Check', type: 'main', index: 0 }]] },
			Check: { main: [[{ node: 'Summarize', type: 'main', index: 0 }]] },
		});
	});

	it('uses an explicit version instead of the registered version', async () => {
		const { workflow } = await parse(`
			const start = trigger('manualTrigger', 'Start');
			const addField = node('set', 'Add Field', { assignments: [{ name: 'a', value: 1 }] }, { version: 3.3 });
			export default workflow('Pinned Version').add(start).to(addField);
		`);

		expect(workflow.nodes.find((node) => node.name === 'Add Field')?.typeVersion).toBe(3.3);
	});

	it('gives the same JSON as the object form', async () => {
		const { workflow: compact } = await parse(COMPACT_CODE);
		const { workflow: objectForm } = await parse(`
			const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } });
			const addField = node({
				type: 'n8n-nodes-base.set',
				version: 3.4,
				config: {
					name: 'Add Field',
					parameters: { assignments: { assignments: [{ id: 'a', name: 'a', value: 1, type: 'number' }] } },
				},
			});
			const check = ifElse({
				version: 2.3,
				config: {
					name: 'Check',
					parameters: {
						conditions: {
							options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 3 },
							conditions: [
								{ leftValue: expr('{{ $json.a }}'), operator: { type: 'number', operation: 'gt' }, rightValue: 0 },
							],
							combinator: 'and',
						},
					},
				},
			});
			const summarize = node({
				type: '@n8n/n8n-nodes-langchain.agent',
				version: 3.1,
				config: {
					name: 'Summarize',
					parameters: {
						promptType: 'define',
						text: expr('Summarize {{ $json.a }}'),
						options: { systemMessage: 'You write short summaries.' },
					},
				},
			});

			export default workflow('compact-workflow', 'Compact Workflow')
				.add(start)
				.to(addField)
				.to(check.onTrue(summarize));
		`);

		const shape = (json: typeof compact) => ({
			nodes: json.nodes.map(({ name, type, typeVersion, parameters }) => ({
				name,
				type,
				typeVersion,
				parameters,
			})),
			connections: json.connections,
		});
		expect(shape(compact)).toEqual(shape(objectForm));
	});
});
