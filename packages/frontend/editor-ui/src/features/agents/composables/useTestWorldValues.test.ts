import {
	NodeToolJsonConfigSchema,
	type AgentJsonNodeToolConfig,
	type ResourceLocatorRequestDto,
} from '@n8n/api-types';
import * as nodeTypesApi from '@n8n/rest-api-client/api/nodeTypes';
import type { INode, INodeParameters, INodePropertyOptions } from 'n8n-workflow';
import { createPinia, setActivePinia } from 'pinia';
import { effectScope, shallowRef } from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import { withTestWorldValues } from '@/features/agents/utils/testWorldValues';
import { useTestWorldValues } from './useTestWorldValues';

vi.mock('@n8n/rest-api-client/api/nodeTypes', () => ({ getResourceLocatorResults: vi.fn() }));

const nodeType = 'n8n-nodes-base.slackTool';
const channels: ResourceLocatorRequestDto = {
	path: 'parameters.channelId',
	nodeTypeAndVersion: { name: nodeType, version: 2.3 },
	currentNodeParameters: {},
	methodName: 'getChannels',
};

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
	let form: ReturnType<typeof useTestWorldValues>;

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
		form = scope.run(() => useTestWorldValues(shallowRef(tool), node))!;
		return form;
	};
	const listTestChannels = () =>
		form.onTestWorldList('parameters.channelId', [{ name: 'general', value: 'C1' }]);
	const listTestTeam = (name: unknown, value: unknown) =>
		form.onTestWorldList('parameters.teamId', [{ name, value } as INodePropertyOptions]);
	const listRealChannels = async (
		results: INodePropertyOptions[],
		request: ResourceLocatorRequestDto = channels,
	) => {
		vi.mocked(nodeTypesApi.getResourceLocatorResults).mockResolvedValueOnce({ results });
		await useNodeTypesStore().getResourceLocatorResults(request);
	};

	beforeEach(() => setActivePinia(createPinia()));

	afterEach(() => scope.stop());

	it('marks a value picked from a test world list until the user picks another value', () => {
		const { testWorldValues, message } = open(savedTool({}));
		listTestChannels();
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

	it('marks each value of a multiple choice, also in a repeated group', () => {
		const { testWorldValues, message, onTestWorldList } = open(savedTool({}));
		onTestWorldList('parameters.filters.rules[1].teams', [
			{ name: 'Engineering', value: 'team-1' },
			{ name: 'Design', value: 'team-2' },
		]);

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
	])('saves the mark of a list item with %s', (_case, label, name) => {
		const { testWorldValues } = open(savedTool({}));
		listTestTeam(label, 'team-9');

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
	])('does not mark a list value that is %s', (_case, value) => {
		const { testWorldValues } = open(savedTool({}));
		listTestTeam('Odd', value);

		setParameters({ teamId: value as string });

		expect(testWorldValues.value).toEqual([]);
	});

	it.each<[string, INodeParameters]>([
		['typed as an ID', { channelId: channel('C1', 'id') }],
		['set by an expression', { channelId: channel('={{ "C1" }}') }],
		['typed as an expression', { channelId: '=C1' }],
		['of another parameter', { threadId: channel('C1') }],
		['that the test world does not list', { channelId: channel('C2') }],
	])('does not mark a value %s', (_case, parameters) => {
		const { testWorldValues } = open(savedTool({}));
		listTestChannels();

		setParameters(parameters);

		expect(testWorldValues.value).toEqual([]);
	});

	it('does not mark a saved real value that the test world lists too', () => {
		const { testWorldValues } = open(savedTool({ channelId: channel('C1') }));
		listTestChannels();

		setParameters({ channelId: channel('C1'), text: 'Hello' });
		setParameters({ channelId: channel('C2') });
		setParameters({ channelId: channel('C1') });

		expect(testWorldValues.value).toEqual([]);
	});

	it('does not mark a default value that the test world lists too', () => {
		const { testWorldValues } = open(savedTool({}));
		setParameters({ channelId: 'C1' });
		listTestChannels();

		setParameters({ channelId: 'C1', text: 'Hello' });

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
		await listRealChannels([{ name: 'random', value: 'C2' }]);
		await listRealChannels([{ name: 'general', value: 'C1' }], {
			...channels,
			nodeTypeAndVersion: { name: 'n8n-nodes-base.discordTool', version: 2 },
		});
		expect(testWorldValues.value).toEqual([general]);

		await listRealChannels([{ name: 'general', value: 'C1' }]);
		expect(testWorldValues.value).toEqual([]);
	});

	it('keeps a picked document marked by its URL, until the real list has it', async () => {
		const url = 'https://docs.example.com/d/D1';
		const picked = { ...channel('D1'), cachedResultName: 'Budget', cachedResultUrl: url };
		const { testWorldValues } = open(savedTool({}));
		form.onTestWorldList('parameters.documentId', [{ name: 'Budget', value: 'D1' }]);
		setParameters({ documentId: picked });

		setParameters({ documentId: channel(url, 'url') });
		const marks = [{ path: 'documentId', value: url, name: 'Budget' }];
		expect(testWorldValues.value).toEqual(marks);
		scope.stop();

		expect(
			open(savedTool({ documentId: channel(url, 'url') }, marks)).testWorldValues.value,
		).toEqual(marks);
		await listRealChannels([{ name: 'Budget', value: 'D1', url } as INodePropertyOptions], {
			...channels,
			path: 'parameters.documentId',
		});
		expect(form.testWorldValues.value).toEqual([]);
	});

	it('keeps a saved test world value marked through a switch to an expression and back', () => {
		const { testWorldValues } = open(savedTool({ channelId: channel('C1') }, [general]));

		// The switch puts `=` before the value. It is still the ID of the test world.
		setParameters({ channelId: channel('=C1') });
		expect(testWorldValues.value).toEqual([general]);

		setParameters({ channelId: channel("={{ $('Other').item.json.id }}") });
		expect(testWorldValues.value).toEqual([]);

		setParameters({ channelId: channel('C1') });
		expect(testWorldValues.value).toEqual([general]);
	});

	it('marks a value that the user typed first and then picked from the test world list', () => {
		const { testWorldValues } = open(savedTool({}));
		setParameters({ channelId: channel('C1', 'id') });
		setParameters({ channelId: channel('C1') });
		listTestChannels();
		expect(testWorldValues.value).toEqual([]);

		setParameters({ channelId: { ...channel('C1'), cachedResultName: 'general' } });

		expect(testWorldValues.value).toEqual([general]);
	});

	it('keeps the mark when a list loads in a test chat, because that list is not real', async () => {
		const { testWorldValues } = open(savedTool({ channelId: channel('C1') }, [general]));
		const results = [{ name: 'general', value: 'C1' }];
		useNodeTypesStore().setParameterListSource({
			getOptions: async () => results,
			getResourceLocatorResults: async () => ({ results }),
			getResourceMapperFields: async () => ({ fields: [] }),
		});

		await useNodeTypesStore().getResourceLocatorResults(channels);

		expect(testWorldValues.value).toEqual([general]);
	});
});
