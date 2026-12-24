import {
	NodeToolJsonConfigSchema,
	type AgentJsonNodeToolConfig,
	type OptionsRequestDto,
	type ResourceLocatorRequestDto,
} from '@n8n/api-types';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import type { INode, INodeParameters } from 'n8n-workflow';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, shallowRef } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import { withTestWorldValues } from '../utils/testWorldValues';
import { useTestWorldValues } from './useTestWorldValues';

vi.mock('@n8n/rest-api-client/api/nodeTypes', () => ({
	getNodeParameterOptions: vi.fn(),
	getResourceLocatorResults: vi.fn(),
}));

const nodeType = 'n8n-nodes-base.slackTool';
const request = {
	nodeTypeAndVersion: { name: nodeType, version: 2.3 },
	currentNodeParameters: {},
	methodName: 'getItems',
};
const teams: OptionsRequestDto = { ...request, path: 'parameters.teamId' };
const channels: ResourceLocatorRequestDto = { ...request, path: 'parameters.channelId' };

const savedTool = (
	nodeParameters: INodeParameters,
	testWorldValues?: AgentJsonNodeToolConfig['node']['testWorldValues'],
): AgentJsonNodeToolConfig => ({
	type: 'node',
	name: 'Slack',
	node: { nodeType, nodeTypeVersion: 2.3, nodeParameters, testWorldValues },
});
const channel = (value: string, mode = 'list') => ({ __rl: true, mode, value });
const general = { path: 'channelId', value: 'C1', name: 'general' };

describe('useTestWorldValues', () => {
	const node = shallowRef<INode | null>(null);
	let scope: ReturnType<typeof effectScope>;
	let leaveTestChat: () => void;

	const enterTestChat = () => {
		leaveTestChat = useNodeTypesStore().setParameterListSource({
			getOptions: async () => [
				{ name: 'Engineering', value: 'team-1' },
				{ name: 'Design', value: 'team-2' },
			],
			getResourceLocatorResults: async () => ({ results: [{ name: 'general', value: 'C1' }] }),
			getResourceMapperFields: async () => ({ fields: [] }),
		});
	};
	const setParameters = (parameters: INodeParameters) => {
		node.value = {
			id: '1',
			name: 'Slack',
			type: nodeType,
			typeVersion: 2.3,
			position: [0, 0],
			parameters,
		};
	};
	const open = (tool: AgentJsonNodeToolConfig) => {
		scope = effectScope();
		setParameters(tool.node.nodeParameters as INodeParameters);
		return scope.run(() => useTestWorldValues(shallowRef(tool), node))!;
	};

	beforeEach(() => {
		setActivePinia(createPinia());
		enterTestChat();
	});

	afterEach(() => scope.stop());

	it('marks a value picked from a test world list until the user picks another value', async () => {
		const { testWorldValues, message } = open(savedTool({}));
		await useNodeTypesStore().getResourceLocatorResults(channels);
		expect(message.value).toBeUndefined();

		setParameters({ channelId: channel('C1') });
		expect(testWorldValues.value).toEqual([general]);
		expect(message.value).toContain('"general" comes from the test world');

		// The mode changes, but the ID is still the one from the test world.
		setParameters({ channelId: channel('C1', 'id') });
		expect(testWorldValues.value).toEqual([general]);

		setParameters({ channelId: channel('C0REAL', 'id') });
		expect(testWorldValues.value).toEqual([]);
		expect(message.value).toBeUndefined();
	});

	it('marks each value of a multiple choice, also in a repeated group', async () => {
		const { testWorldValues, message } = open(savedTool({}));
		await useNodeTypesStore().getNodeParameterOptions({
			...teams,
			path: 'parameters.filters.rules[1].teams',
		});

		setParameters({ filters: { rules: [{ teams: ['mine'] }, { teams: ['team-1', 'team-2'] }] } });
		const marks = [
			{ path: 'filters.rules.teams', value: 'team-1', name: 'Engineering' },
			{ path: 'filters.rules.teams', value: 'team-2', name: 'Design' },
		];
		expect(testWorldValues.value).toEqual(marks);
		expect(message.value).toContain('Engineering, Design');

		// The rows move up when the user removes the first one.
		setParameters({ filters: { rules: [{ teams: ['team-1', 'team-2'] }] } });
		expect(testWorldValues.value).toEqual(marks);
	});

	it.each<[string, unknown, string]>([
		['no label', null, 'team-9'],
		['an empty label', ' ', 'team-9'],
		['a number as label', 42, '42'],
		['an object as label', { text: 'Ops' }, 'team-9'],
		['a very long label', '😀'.repeat(5000), '😀'.repeat(100)],
	])('saves the mark of a list item with %s', async (_case, label, name) => {
		const { testWorldValues } = open(savedTool({}));
		leaveTestChat();
		useNodeTypesStore().setParameterListSource({
			getOptions: async () => [{ name: label as string, value: 'team-9' }],
			getResourceLocatorResults: async () => ({ results: [] }),
			getResourceMapperFields: async () => ({ fields: [] }),
		});
		await useNodeTypesStore().getNodeParameterOptions(teams);

		setParameters({ teamId: 'team-9' });

		const tool = withTestWorldValues(savedTool({ teamId: 'team-9' }), testWorldValues.value);
		expect(NodeToolJsonConfigSchema.parse(tool).node.testWorldValues).toEqual([
			{ path: 'teamId', value: 'team-9', name },
		]);
	});

	it.each<[string, unknown]>([
		['null', null],
		['empty', ''],
		['an object', { id: 'team-9' }],
		['not a number', NaN],
	])('does not mark a list value that is %s', async (_case, value) => {
		const { testWorldValues } = open(savedTool({}));
		leaveTestChat();
		useNodeTypesStore().setParameterListSource({
			getOptions: async () => [{ name: 'Odd', value: value as string }],
			getResourceLocatorResults: async () => ({ results: [] }),
			getResourceMapperFields: async () => ({ fields: [] }),
		});
		await useNodeTypesStore().getNodeParameterOptions(teams);

		setParameters({ teamId: value as string });

		expect(testWorldValues.value).toEqual([]);
	});

	it.each<[string, INodeParameters]>([
		['typed as an ID', { channelId: channel('C1', 'id') }],
		['set by an expression', { channelId: channel('={{ "C1" }}') }],
		['of another parameter', { threadId: channel('C1') }],
		['that the test world does not list', { channelId: channel('C2') }],
	])('does not mark a value %s', async (_case, parameters) => {
		const { testWorldValues } = open(savedTool({}));
		await useNodeTypesStore().getResourceLocatorResults(channels);

		setParameters(parameters);

		expect(testWorldValues.value).toEqual([]);
	});

	it('does not mark a saved real value that the test world lists too', async () => {
		const { testWorldValues } = open(savedTool({ channelId: channel('C1') }));
		await useNodeTypesStore().getResourceLocatorResults(channels);

		setParameters({ channelId: channel('C1'), text: 'Hello' });
		setParameters({ channelId: channel('C2') });
		setParameters({ channelId: channel('C1') });

		expect(testWorldValues.value).toEqual([]);
	});

	it('shows a saved test world value, but not one that something else replaced', () => {
		expect(open(savedTool({ channelId: channel('C1') }, [general])).testWorldValues.value).toEqual([
			general,
		]);
		scope.stop();
		expect(
			open(savedTool({ channelId: channel('C0REAL') }, [general])).testWorldValues.value,
		).toEqual([]);
	});

	it('clears the mark when the list of the real service has the value', async () => {
		const { testWorldValues } = open(savedTool({ channelId: channel('C1') }, [general]));
		leaveTestChat();
		vi.mocked(nodeTypesApi.getResourceLocatorResults).mockResolvedValueOnce({
			results: [{ name: 'random', value: 'C2' }],
		});
		await useNodeTypesStore().getResourceLocatorResults(channels);
		expect(testWorldValues.value).toEqual([general]);

		vi.mocked(nodeTypesApi.getResourceLocatorResults).mockResolvedValueOnce({
			results: [{ name: 'general', value: 'C1' }],
		});
		await useNodeTypesStore().getResourceLocatorResults(channels);
		expect(testWorldValues.value).toEqual([]);
	});

	it('ignores the lists of another node type', async () => {
		const { testWorldValues } = open(savedTool({}));
		await useNodeTypesStore().getResourceLocatorResults({
			...channels,
			nodeTypeAndVersion: { name: 'n8n-nodes-base.discordTool', version: 2 },
		});

		setParameters({ channelId: channel('C1') });

		expect(testWorldValues.value).toEqual([]);
	});
});
