import { WORKFLOW_SDK_GUIDE, WORKFLOW_SDK_GUIDE_SECTIONS } from './sdk-guide';
import { SDK_METHODS } from '../../ast-interpreter';
import { parseWorkflowCode } from '../../codegen/parse-workflow-code';

function codeBlocks(text: string): string[] {
	return [...text.matchAll(/```ts\n([\s\S]*?)```/g)].map((match) => match[1]);
}

const START =
	"trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start' } })";

describe('WORKFLOW_SDK_GUIDE', () => {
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
		expect(json.connections['Is Large Order'].main).toHaveLength(2);
	});

	it('has a merge example that wires both inputs', () => {
		const example = codeBlocks(WORKFLOW_SDK_GUIDE_SECTIONS.wiring)[0];
		const declarations = [
			`const start = ${START};`,
			...['sourceA', 'sourceB', 'processResults'].map(
				(name) =>
					`const ${name} = node({ type: 'n8n-nodes-base.set', version: 3.4, config: { name: '${name}' } });`,
			),
		].join('\n');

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
			`${example}\nexport default workflow('support', 'Support').add(${START}).to(supportAgent);`,
		);

		expect(json.connections['OpenAI Model'].ai_languageModel[0]?.[0].node).toBe('Support Agent');
		expect(json.connections.send_email.ai_tool[0]?.[0].node).toBe('Support Agent');
		expect(json.connections['Reply Format'].ai_outputParser[0]?.[0].node).toBe('Support Agent');
	});
});
