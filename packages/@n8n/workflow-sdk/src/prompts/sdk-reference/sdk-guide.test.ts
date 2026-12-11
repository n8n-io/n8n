import { WORKFLOW_SDK_GUIDE, WORKFLOW_SDK_GUIDE_SECTIONS } from './sdk-guide';
import { SDK_METHODS } from '../../ast-interpreter';
import { parseWorkflowCode } from '../../codegen/parse-workflow-code';
import { expr } from '../../expression';
import { registerNodeVersions, resetNodeVersions } from '../../node-versions';

function codeBlocks(text: string): string[] {
	return [...text.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]);
}

describe('WORKFLOW_SDK_GUIDE', () => {
	beforeAll(() => {
		// The examples leave the version out, as the guide tells agents to do.
		registerNodeVersions({
			'n8n-nodes-base.scheduleTrigger': 1.3,
			'n8n-nodes-base.manualTrigger': 1,
			'n8n-nodes-base.httpRequest': 4.4,
			'n8n-nodes-base.set': 3.4,
			'n8n-nodes-base.if': 2.3,
			'n8n-nodes-base.slack': 2.4,
			'n8n-nodes-base.googleSheets': 4.7,
			'n8n-nodes-base.merge': 3.2,
			'n8n-nodes-base.gmail': 2.2,
			'@n8n/n8n-nodes-langchain.lmChatOpenAi': 1.3,
			'@n8n/n8n-nodes-langchain.outputParserStructured': 1.3,
			'@n8n/n8n-nodes-langchain.agent': 3.1,
		});
	});

	afterAll(() => resetNodeVersions());

	it('contains every section once', () => {
		for (const section of Object.values(WORKFLOW_SDK_GUIDE_SECTIONS)) {
			expect(WORKFLOW_SDK_GUIDE.split(section).length).toBe(2);
		}
	});

	it('lists every public SDK method', () => {
		for (const method of SDK_METHODS.filter((candidate) => candidate.public)) {
			expect(WORKFLOW_SDK_GUIDE_SECTIONS.language).toContain(`\`.${method.name}()\``);
		}
	});

	it('has a main example that parses to the workflow it describes', () => {
		const example = codeBlocks(WORKFLOW_SDK_GUIDE_SECTIONS.nodes).find((block) =>
			block.includes('export default'),
		);
		expect(example).toBeDefined();

		const json = parseWorkflowCode(example!);

		expect(json.name).toBe('Large Order Alerts');
		expect(json.nodes.map((node) => node.type)).toEqual([
			'n8n-nodes-base.scheduleTrigger',
			'n8n-nodes-base.httpRequest',
			'n8n-nodes-base.set',
			'n8n-nodes-base.if',
			'n8n-nodes-base.slack',
			'n8n-nodes-base.googleSheets',
		]);
		const ifNode = json.nodes.find((node) => node.type === 'n8n-nodes-base.if');
		expect(ifNode?.parameters?.conditions).toMatchObject({
			combinator: 'and',
			options: { typeValidation: 'strict' },
		});
		const setNode = json.nodes.find((node) => node.type === 'n8n-nodes-base.set');
		expect(setNode?.parameters?.assignments).toEqual({
			assignments: [
				{
					id: 'total',
					name: 'total',
					value: expr('{{ $json.price * $json.quantity }}'),
					type: 'number',
				},
			],
		});
		expect(json.connections['Is Large Order'].main).toHaveLength(2);
	});

	it('has a merge example that wires both inputs', () => {
		const example = codeBlocks(WORKFLOW_SDK_GUIDE_SECTIONS.wiring)[0];
		const declarations = ['start', 'sourceA', 'sourceB', 'processResults']
			.map((name, index) =>
				index === 0
					? `const ${name} = trigger('manualTrigger', '${name}');`
					: `const ${name} = node('set', '${name}');`,
			)
			.join('\n');

		const json = parseWorkflowCode(`${declarations}\n${example}`);

		expect(json.connections.sourceA.main[0]).toEqual([
			{ node: 'Combine Results', type: 'main', index: 0 },
		]);
		expect(json.connections.sourceB.main[0]).toEqual([
			{ node: 'Combine Results', type: 'main', index: 1 },
		]);
	});

	it('has an AI example that attaches the sub-nodes', () => {
		const example = codeBlocks(WORKFLOW_SDK_GUIDE_SECTIONS.ai)[0];

		const json = parseWorkflowCode(
			`${example}\nexport default workflow('Support').add(trigger('manualTrigger', 'Start')).to(supportAgent);`,
		);

		expect(json.connections['OpenAI Model'].ai_languageModel[0]?.[0].node).toBe('Support Agent');
		expect(json.connections.send_email.ai_tool[0]?.[0].node).toBe('Support Agent');
		expect(json.connections['Reply Format'].ai_outputParser[0]?.[0].node).toBe('Support Agent');
		expect(json.nodes.find((node) => node.name === 'send_email')?.type).toBe(
			'n8n-nodes-base.gmailTool',
		);
	});
});
