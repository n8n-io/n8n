/**
 * ParseValidateHandler with the compact SDK call form, against the real SDK.
 *
 * Registered node versions stay in the SDK for the whole test file. Thus each
 * test that needs an unknown node type uses a node type of its own.
 */
import { setNodeVersionResolver } from '@n8n/workflow-sdk';
import type { INodeType, INodeTypeDescription, INodeTypes } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ParseValidateHandler, WorkflowCodeParseError } from '../parse-validate-handler';

function nodeType(name: string, description: Partial<INodeTypeDescription> = {}): INodeType {
	return {
		description: {
			name,
			displayName: name,
			description: '',
			version: 1,
			defaults: { name },
			group: [],
			inputs: ['main'],
			outputs: ['main'],
			properties: [],
			...description,
		},
	};
}

function providerOf(nodeTypes: INodeType[]) {
	const byName = new Map(nodeTypes.map((type) => [type.description.name, type]));
	const getByNameAndVersion = vi.fn((name: string) => {
		const found = byName.get(name);
		if (!found) throw new Error(`Unrecognized node type: ${name}`);
		return found;
	});
	return { provider: mock<INodeTypes>({ getByNameAndVersion }), getByNameAndVersion };
}

const versionsByName = (workflow: { nodes: Array<{ name?: string; typeVersion: number }> }) =>
	Object.fromEntries(workflow.nodes.map((node) => [node.name, node.typeVersion]));

describe('ParseValidateHandler with compact code', () => {
	afterEach(() => {
		setNodeVersionResolver(undefined);
	});

	it('parses compact code that gives each version, without a provider', async () => {
		const handler = new ParseValidateHandler({ generatePinData: false });

		const { workflow } = await handler.parseAndValidate(`
			const start = trigger('manualTrigger', 'Start', {}, { version: 1 });
			const fetchData = node('httpRequest', 'Fetch', { url: 'https://example.com' }, { version: 4.2 });
			const agent = node('langchain.agent', 'Agent', { text: 'Hi' }, { version: 3 });
			export default workflow('Explicit').add(start).to(fetchData).to(agent);
		`);

		expect(workflow.nodes.map((node) => [node.name, node.type, node.typeVersion])).toEqual([
			['Start', 'n8n-nodes-base.manualTrigger', 1],
			['Fetch', 'n8n-nodes-base.httpRequest', 4.2],
			['Agent', '@n8n/n8n-nodes-langchain.agent', 3],
		]);
	});

	it('uses the version resolver of the host when the code gives no version', async () => {
		setNodeVersionResolver((type) => (type === 'n8n-nodes-base.resolverOnly' ? 2.5 : 1));
		const { provider, getByNameAndVersion } = providerOf([
			nodeType('n8n-nodes-base.manualTrigger', { inputs: [], group: ['trigger'] }),
			nodeType('n8n-nodes-base.resolverOnly', { version: 9 }),
		]);
		const handler = new ParseValidateHandler({
			nodeTypesProvider: provider,
			generatePinData: false,
		});

		const { workflow } = await handler.parseAndValidate(`
			const start = trigger('manualTrigger', 'Start');
			const custom = node('resolverOnly', 'Custom');
			export default workflow('Resolver').add(start).to(custom);
		`);

		expect(versionsByName(workflow)).toEqual({ Start: 1, Custom: 2.5 });
		// The handler asks the provider for a default version with the name only.
		// It did not ask: the SDK did not fail on a version.
		expect(getByNameAndVersion).not.toHaveBeenCalledWith('n8n-nodes-base.resolverOnly');
	});

	it('takes the default version from the provider when the SDK does not know the node type', async () => {
		const { provider } = providerOf([
			nodeType('n8n-nodes-base.providerTrigger', { inputs: [], group: ['trigger'], version: 1.1 }),
			// The highest version of the description, not the last one.
			nodeType('n8n-nodes-providerpkg.thing', { version: [2, 2.2, 2.1] }),
			nodeType('n8n-nodes-base.if', { version: [2, 2.2], outputs: ['main', 'main'] }),
			// A newer version is opt-in, so the default version is not the highest one.
			nodeType('n8n-nodes-providerpkg.optIn', { version: [3, 3.1, 4], defaultVersion: 3.1 }),
		]);
		const handler = new ParseValidateHandler({
			nodeTypesProvider: provider,
			generatePinData: false,
		});

		const { workflow } = await handler.parseAndValidate(`
			const start = trigger('providerTrigger', 'Start');
			const custom = node('n8n-nodes-providerpkg.thing', 'Custom', { a: 1 });
			const optIn = node('n8n-nodes-providerpkg.optIn', 'Opt In', { a: 1 });
			const check = ifElse('Check', { conditions: [] });
			export default workflow('Provider').add(start).to(check.onTrue(custom.to(optIn)));
		`);

		expect(versionsByName(workflow)).toEqual({
			Start: 1.1,
			Check: 2.2,
			Custom: 2.2,
			'Opt In': 3.1,
		});
		expect(workflow.nodes.find((node) => node.name === 'Custom')?.type).toBe(
			'n8n-nodes-providerpkg.thing',
		);
	});

	it('fails with the node type when no source knows its default version', async () => {
		const { provider } = providerOf([]);
		const code = `
			const lost = node('n8n-nodes-lostpkg.lost', 'Lost');
			export default workflow('Lost').add(lost);
		`;

		for (const handler of [
			new ParseValidateHandler({ generatePinData: false }),
			new ParseValidateHandler({ nodeTypesProvider: provider, generatePinData: false }),
		]) {
			const failure = handler.parseAndValidate(code);
			await expect(failure).rejects.toThrow(WorkflowCodeParseError);
			// The SDK message can say "latest version" or "default version".
			await expect(failure).rejects.toThrow(
				/cannot find the (latest|default) version of node type 'n8n-nodes-lostpkg\.lost'/,
			);
		}
	});
});
