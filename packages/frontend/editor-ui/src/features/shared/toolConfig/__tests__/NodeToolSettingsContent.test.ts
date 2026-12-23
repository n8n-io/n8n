import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@/__tests__/utils';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import useEnvironmentsStore from '@/features/settings/environments.ee/environments.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { ToolConfigCredentialSelectedKey } from '@/app/constants';
import { createWorkflowDocumentId } from '@/app/stores/workflowDocument.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import NodeToolSettingsContent from '../NodeToolSettingsContent.vue';
import { NodeHelpers, type INode, type INodeTypeDescription } from 'n8n-workflow';
import { waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import userEvent from '@testing-library/user-event';
import { defineComponent, inject, type PropType } from 'vue';

vi.mock('@n8n/i18n', () => {
	const i18n = {
		baseText: (key: string) => key,
		nodeText: () => ({
			topParameterPanel: () => '',
			inputLabelDisplayName: (parameter: { displayName: string }) => parameter.displayName,
			inputLabelDescription: (parameter: { description?: string }) => parameter.description,
			placeholder: (parameter: { placeholder?: string }) => parameter.placeholder,
			hint: (parameter: { hint?: string }) => parameter.hint,
			optionsOptionName: (parameter: { name: string }) => parameter.name,
			// Real ParameterInput renders option dropdowns via this getter; the base
			// i18n instance falls back to the option's own name, so mirror that here.
			optionsOptionDisplayName: (_parameter: unknown, option: { name: string }) => option.name,
			optionsOptionDescription: (parameter: { description?: string }) => parameter.description,
			collectionOptionName: (parameter: { displayName: string }) => parameter.displayName,
			credentialsSelectAuthDisplayName: (parameter: { displayName: string }) =>
				parameter.displayName,
			credentialsSelectAuthDescription: (parameter: { description?: string }) =>
				parameter.description,
		}),
	};
	return {
		useI18n: () => i18n,
		i18n,
		i18nInstance: { install: vi.fn() },
	};
});

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn(), resolve: vi.fn(() => ({ href: '' })) }),
	useRoute: () => ({ params: {}, query: {} }),
	RouterLink: { template: '<a><slot /></a>' },
}));

const MOCK_NODE_TYPE: INodeTypeDescription = {
	displayName: 'Test Tool',
	name: 'n8n-nodes-base.testTool',
	group: ['transform'],
	version: 1,
	description: 'A test tool',
	defaults: { name: 'Test Tool' },
	inputs: ['main'],
	outputs: ['main'],
	properties: [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			options: [
				{ name: 'Contact', value: 'contact' },
				{ name: 'Deal', value: 'deal' },
			],
			default: 'contact',
			noDataExpression: true,
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			options: [
				{ name: 'Create', value: 'create' },
				{ name: 'Get', value: 'get' },
			],
			default: 'create',
			noDataExpression: true,
		},
		{
			displayName: 'Name Field',
			name: 'nameField',
			type: 'string',
			default: '',
			required: true,
		},
	],
	credentials: [{ name: 'testApi', required: true }],
};

const MOCK_NODE_TYPE_NO_PARAMS: INodeTypeDescription = {
	...MOCK_NODE_TYPE,
	name: 'n8n-nodes-base.noParamsTool',
	displayName: 'No Params Tool',
	defaults: { name: 'No Params Tool' },
	properties: [
		{
			displayName: 'Info',
			name: 'notice',
			type: 'notice',
			default: '',
		},
	],
	credentials: undefined,
};

function createMockNode(overrides: Partial<INode> = {}): INode {
	return {
		id: 'test-node-id',
		name: 'Test Tool',
		type: 'n8n-nodes-base.testTool',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			resource: 'contact',
			operation: 'create',
			nameField: '',
		},
		...overrides,
	};
}

const renderComponent = createComponentRenderer(NodeToolSettingsContent, {
	global: {
		stubs: {
			ParameterInputList: {
				template:
					'<div data-test-id="parameter-input-list" :data-read-only="isReadOnly">{{ JSON.stringify(parameters) }}<slot /></div>',
				props: ['parameters', 'nodeValues', 'isReadOnly', 'hideDelete', 'node', 'path'],
			},
			NodeCredentials: {
				template: '<div data-test-id="node-credentials" :data-read-only="readonly" />',
				props: ['node', 'readonly', 'showAll', 'hideIssues'],
			},
		},
	},
});

describe('NodeToolSettingsContent', () => {
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
	let environmentsStore: ReturnType<typeof mockedStore<typeof useEnvironmentsStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

	beforeEach(() => {
		vi.clearAllMocks();

		createTestingPinia({ stubActions: false });

		nodeTypesStore = mockedStore(useNodeTypesStore);
		credentialsStore = mockedStore(useCredentialsStore);
		projectsStore = mockedStore(useProjectsStore);
		environmentsStore = mockedStore(useEnvironmentsStore);
		settingsStore = mockedStore(useSettingsStore);

		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(MOCK_NODE_TYPE);
		// The node types are in the store by default. The node types tests below empty it.
		nodeTypesStore.hasNodeTypes = true;
		nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockResolvedValue(undefined);
		environmentsStore.variablesAsObject = {};
		credentialsStore.allCredentials = [];
		credentialsStore.setCredentials = vi.fn();
		credentialsStore.fetchCredentialTypes = vi.fn().mockResolvedValue(undefined);
		credentialsStore.fetchUsableCredentials = vi.fn().mockResolvedValue(undefined);
		projectsStore.personalProject = { id: 'personal-project', name: 'Personal' } as never;
		projectsStore.setCurrentProject = vi.fn();
		projectsStore.fetchAndSetProject = vi.fn().mockResolvedValue(undefined);
	});

	it('should hide resource and operation options listed in hiddenOperations', () => {
		const nodeTypeWithHiddenOptions: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Row', value: 'row' },
						{ name: 'Custom API Call', value: '__CUSTOM_API_CALL__' },
					],
					default: 'row',
					noDataExpression: true,
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [
						{ name: 'Create', value: 'create' },
						{ name: 'Send and Wait', value: 'sendAndWait' },
					],
					default: 'sendAndWait',
					noDataExpression: true,
				},
			],
		};
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(nodeTypeWithHiddenOptions);

		const { getAllByTestId } = renderComponent({
			props: {
				initialNode: createMockNode({ parameters: {} }),
				hiddenOperations: ['sendAndWait', '__CUSTOM_API_CALL__'],
			},
		});

		const renderedParameters = getAllByTestId('parameter-input-list')
			.map((element) => element.textContent ?? '')
			.join('');
		expect(renderedParameters).toContain('"value":"row"');
		expect(renderedParameters).toContain('create');
		expect(renderedParameters).not.toContain('sendAndWait');
		expect(renderedParameters).not.toContain('__CUSTOM_API_CALL__');
	});

	it('hides host-owned parameters and keeps unrelated parameters visible', () => {
		const { getAllByTestId } = renderComponent({
			props: {
				initialNode: createMockNode(),
				hiddenParameters: ['resource'],
			},
		});

		const renderedParameters = getAllByTestId('parameter-input-list')
			.map((element) => element.textContent ?? '')
			.join('');
		expect(renderedParameters).not.toContain('"name":"resource"');
		expect(renderedParameters).toContain('"name":"operation"');
		expect(renderedParameters).toContain('"name":"nameField"');
	});

	it('uses the node type description for the version of the node', () => {
		// The latest version shows the team as a resource locator. Version 1 shows it as a
		// list that loads its options. The form must show the fields of the saved version.
		const versionOne: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			version: [1, 1.1],
			properties: [
				{
					displayName: 'Team Name or ID',
					name: 'teamId',
					type: 'options',
					typeOptions: { loadOptionsMethod: 'getTeams' },
					default: '',
				},
			],
		};
		const versionTwo: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			version: 2,
			properties: [
				{
					displayName: 'Team',
					name: 'teamId',
					type: 'resourceLocator',
					default: { mode: 'list', value: '' },
					modes: [{ displayName: 'From List', name: 'list', type: 'list' }],
				},
			],
		};
		nodeTypesStore.getNodeType = vi.fn((_name: string, version?: number) =>
			version === 1 || version === 1.1 ? versionOne : versionTwo,
		);

		const { getAllByTestId } = renderComponent({
			props: {
				initialNode: createMockNode({ typeVersion: 1.1, parameters: { teamId: 'team-1' } }),
			},
		});

		const renderedParameters = getAllByTestId('parameter-input-list')
			.map((element) => element.textContent ?? '')
			.join('');
		expect(renderedParameters).toContain('"loadOptionsMethod":"getTeams"');
		expect(renderedParameters).not.toContain('resourceLocator');
	});

	it('should hide settings tab when there are no settings', () => {
		const { queryByText } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		expect(queryByText('nodeSettings.parameters')).toBeFalsy();
		expect(queryByText('nodeSettings.settings')).toBeFalsy();
	});

	it('should render tabs for parameters and settings when node type has settings', () => {
		const nodeTypeWithSettings: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			properties: [
				...MOCK_NODE_TYPE.properties,
				{
					displayName: 'Custom Setting',
					name: 'customSetting',
					type: 'boolean',
					default: false,
					isNodeSetting: true,
				},
			],
		};
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(nodeTypeWithSettings);

		const { getByText } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		expect(getByText('nodeSettings.parameters')).toBeTruthy();
		expect(getByText('nodeSettings.settings')).toBeTruthy();
	});

	it('shows the selected pane when the host supplies the tab bar', async () => {
		const initialNode = createMockNode();
		settingsStore.isOtelCustomSpanAttributesEnabled = true;
		const { getAllByTestId, queryByRole, rerender } = renderComponent({
			props: { initialNode, activeTab: 'settings' },
		});
		const [parameters, settings] = getAllByTestId('parameter-input-list');

		expect(queryByRole('tablist')).not.toBeInTheDocument();
		expect(parameters).not.toBeVisible();
		expect(settings).toBeVisible();
		await rerender({ initialNode, activeTab: 'params' });
		expect(parameters).toBeVisible();
		expect(settings).not.toBeVisible();
	});

	it('should render ParameterInputList when node is provided', () => {
		const { getAllByTestId } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		expect(getAllByTestId('parameter-input-list').length).toBeGreaterThan(0);
	});

	it('syncs parameter changes to the scoped NDV when enabled', async () => {
		const initialNode = createMockNode();
		const { rerender } = renderComponent({
			props: { initialNode, syncNodeToNdv: true },
		});
		const toolNdvStore = useNDVStore(createWorkflowDocumentId('', 'node-tool-workflow'));

		expect(toolNdvStore.activeNode?.parameters).toEqual(initialNode.parameters);

		const updatedNode = createMockNode({
			parameters: { ...initialNode.parameters, nameField: 'updated-value' },
		});
		await rerender({ initialNode: updatedNode });

		await waitFor(() =>
			expect(toolNdvStore.activeNode?.parameters).toEqual(updatedNode.parameters),
		);
	});

	it('should render NodeCredentials inside the parameters tab', () => {
		const { getByTestId } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		expect(getByTestId('node-credentials')).toBeTruthy();
	});

	it('locks parameters and credentials when read-only', () => {
		const { getAllByTestId, getByTestId } = renderComponent({
			props: { initialNode: createMockNode(), readOnly: true },
		});

		for (const list of getAllByTestId('parameter-input-list')) {
			expect(list).toHaveAttribute('data-read-only', 'true');
		}
		expect(getByTestId('node-credentials')).toHaveAttribute('data-read-only', 'true');
	});

	it('leaves parameters and credentials editable by default', () => {
		const { getAllByTestId, getByTestId } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		for (const list of getAllByTestId('parameter-input-list')) {
			expect(list).toHaveAttribute('data-read-only', 'false');
		}
		expect(getByTestId('node-credentials')).toHaveAttribute('data-read-only', 'false');
	});

	it('should show no-parameters notice when all params are notice type', () => {
		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(MOCK_NODE_TYPE_NO_PARAMS);

		const { getByText } = renderComponent({
			props: {
				initialNode: createMockNode({
					type: 'n8n-nodes-base.noParamsTool',
					parameters: {},
				}),
			},
		});

		expect(getByText('nodeSettings.thisNodeDoesNotHaveAnyParameters')).toBeTruthy();
	});

	it('should emit update:valid on mount', async () => {
		const { emitted } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		await waitFor(() => {
			expect(emitted('update:valid')).toBeDefined();
		});
	});

	it('should emit update:node-name on mount when node has a name', async () => {
		const { emitted } = renderComponent({
			props: { initialNode: createMockNode({ name: 'My Tool' }) },
		});

		await waitFor(() => {
			expect(emitted('update:node-name')).toBeDefined();
			const nameEmissions = emitted('update:node-name') as string[][];
			expect(nameEmissions[0][0]).toBe('My Tool');
		});
	});

	it('should set personal project on mount and clear on unmount', async () => {
		const { unmount } = renderComponent({
			props: { initialNode: createMockNode() },
		});

		await waitFor(() => {
			expect(projectsStore.setCurrentProject).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'personal-project' }),
			);
		});

		unmount();

		expect(projectsStore.setCurrentProject).toHaveBeenCalledWith(null);
	});

	it('should fetch credentials on mount when none are loaded', async () => {
		credentialsStore.allCredentials = [];

		renderComponent({
			props: { initialNode: createMockNode() },
		});

		await waitFor(() => {
			expect(credentialsStore.fetchCredentialTypes).toHaveBeenCalledWith(false);
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'personal-project',
			});
		});
	});

	it('falls back to the personal project when the provided project id is empty', async () => {
		// useAgentScopeProjectId resolves to '' before project state has loaded on
		// first open; the empty string must not suppress the credential fetch.
		renderComponent({
			props: { initialNode: createMockNode(), projectId: '' },
		});

		await waitFor(() => {
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'personal-project',
			});
		});
	});

	it('loads the personal project when the id is empty and it is not yet available', async () => {
		projectsStore.personalProject = null as never;
		projectsStore.getPersonalProject = vi.fn().mockImplementation(() => {
			projectsStore.personalProject = { id: 'personal-project', name: 'Personal' } as never;
		});

		renderComponent({
			props: { initialNode: createMockNode(), projectId: '' },
		});

		await waitFor(() => {
			expect(projectsStore.getPersonalProject).toHaveBeenCalled();
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'personal-project',
			});
		});
	});

	it('reloads personal project credentials when the shared store is already populated', async () => {
		credentialsStore.allCredentials = [
			{
				id: 'team-cred',
				name: 'Team credential',
				type: 'testApi',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
				isManaged: false,
				data: '',
			},
		];

		renderComponent({
			props: { initialNode: createMockNode() },
		});

		await waitFor(() => {
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'personal-project',
			});
		});
		// The refetch REPLACES the store on resolve; clearing it up front would
		// blank every credential-driven control still visible behind the modal.
		expect(credentialsStore.setCredentials).not.toHaveBeenCalledWith([]);
	});

	it('fetches workflow-scoped credentials for the provided project even when the shared store is already populated', async () => {
		credentialsStore.allCredentials = [
			{
				id: 'personal-cred',
				name: 'Personal credential',
				type: 'testApi',
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
				isManaged: false,
				data: '',
			},
		];

		renderComponent({
			props: { initialNode: createMockNode(), projectId: 'team-project' },
		});

		await waitFor(() => {
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'team-project',
			});
		});
		expect(credentialsStore.setCredentials).not.toHaveBeenCalledWith([]);
	});

	describe('makeUniqueName', () => {
		it('should add suffix when auto-generated name conflicts with existing tools', () => {
			// The component auto-renames based on resource/operation, producing "Create contact"
			const { emitted } = renderComponent({
				props: {
					initialNode: createMockNode({ name: 'Test Tool' }),
					existingToolNames: ['Create contact'],
				},
			});

			const nameEmissions = emitted('update:node-name') as string[][];
			expect(nameEmissions).toBeDefined();
			const emittedName = nameEmissions[0][0];
			expect(emittedName).toBe('Create contact (1)');
		});

		it('should increment suffix when multiple conflicts exist', () => {
			const { emitted } = renderComponent({
				props: {
					initialNode: createMockNode({ name: 'Test Tool' }),
					existingToolNames: ['Create contact', 'Create contact (1)'],
				},
			});

			const nameEmissions = emitted('update:node-name') as string[][];
			expect(nameEmissions).toBeDefined();
			const emittedName = nameEmissions[0][0];
			expect(emittedName).toBe('Create contact (2)');
		});

		it('should not add suffix when name is unique', () => {
			// User-edited name that doesn't match default — won't be auto-renamed
			const { emitted } = renderComponent({
				props: {
					initialNode: createMockNode({ name: 'My Unique Tool' }),
					existingToolNames: ['Other Tool'],
				},
			});

			const nameEmissions = emitted('update:node-name') as string[][];
			expect(nameEmissions).toBeDefined();
			expect(nameEmissions[0][0]).toBe('My Unique Tool');
		});
	});

	describe('validity', () => {
		it('should emit valid=true when node has name and no issues', async () => {
			const simpleNodeType: INodeTypeDescription = {
				...MOCK_NODE_TYPE,
				properties: [
					{
						displayName: 'Name Field',
						name: 'nameField',
						type: 'string',
						default: '',
					},
				],
				credentials: undefined,
			};
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(simpleNodeType);

			const { emitted } = renderComponent({
				props: {
					initialNode: createMockNode({ parameters: { nameField: 'test' } }),
				},
			});

			await waitFor(() => {
				const validEmissions = emitted('update:valid') as boolean[][];
				expect(validEmissions).toBeDefined();
				// The last emission should be true (valid)
				const lastEmission = validEmissions[validEmissions.length - 1];
				expect(lastEmission[0]).toBe(true);
			});
		});

		it('emits valid=false when an agent tool keeps a credential the agent scope excludes', async () => {
			const simpleNodeType: INodeTypeDescription = {
				...MOCK_NODE_TYPE,
				properties: [],
				credentials: undefined,
			};
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(simpleNodeType);
			credentialsStore.getUsableCredentialById = vi.fn().mockReturnValue(undefined);

			const { emitted } = renderComponent({
				props: {
					forAgent: true,
					initialNode: createMockNode({
						parameters: {},
						credentials: { testApi: { id: 'personal-cred', name: 'Personal' } },
					}),
				},
			});

			await waitFor(() => {
				const validEmissions = emitted('update:valid') as boolean[][];
				expect(validEmissions[validEmissions.length - 1][0]).toBe(false);
			});
		});

		it('should emit valid=false when node has parameter issues', async () => {
			vi.spyOn(NodeHelpers, 'getNodeParametersIssues').mockReturnValue({
				parameters: { nameField: ['Parameter "nameField" is required'] },
			});

			const { emitted } = renderComponent({
				props: { initialNode: createMockNode() },
			});

			await waitFor(() => {
				const validEmissions = emitted('update:valid') as boolean[][];
				expect(validEmissions).toBeDefined();
				const lastEmission = validEmissions[validEmissions.length - 1];
				expect(lastEmission[0]).toBe(false);
			});

			vi.restoreAllMocks();
		});

		it('applies credentials from ToolConfigCredentialSelectedKey onto the local node', async () => {
			const httpLikeNodeType: INodeTypeDescription = {
				...MOCK_NODE_TYPE,
				properties: [
					{
						displayName: 'Name Field',
						name: 'nameField',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'Generic Credential Type', value: 'genericCredentialType' },
						],
						default: 'none',
					},
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						displayOptions: {
							show: { authentication: ['genericCredentialType'] },
						},
					},
				],
				// Non-empty credentials array is required for getNodeCredentialIssues to
				// evaluate generic auth (HTTP Request declares httpSslAuth the same way).
				credentials: [
					{
						name: 'httpSslAuth',
						required: true,
						displayOptions: { show: { provideSslCertificates: [true] } },
					},
				],
			};
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(httpLikeNodeType);
			credentialsStore.getCredentialTypeByName = vi.fn().mockReturnValue({
				name: 'httpHeaderAuth',
				displayName: 'Header Auth',
			});

			const toolName = 'HTTP Tool';
			const ParameterInputListStub = defineComponent({
				props: {
					node: { type: Object as PropType<INode | null>, default: null },
				},
				setup() {
					const onCredentialSelected = inject(ToolConfigCredentialSelectedKey, undefined);
					return { onCredentialSelected };
				},
				template: `
					<div data-test-id="parameter-input-list">
						<slot />
						<button
							data-test-id="simulate-credential-selected"
							@click="onCredentialSelected?.({
								name: node?.name ?? '',
								properties: {
									credentials: { httpHeaderAuth: { id: 'cred-1', name: 'Darwin Webhook Auth' } },
								},
							})"
						/>
					</div>
				`,
			});

			const renderWithCredentialSelect = createComponentRenderer(NodeToolSettingsContent, {
				global: {
					stubs: {
						ParameterInputList: ParameterInputListStub,
						NodeCredentials: {
							template: '<div data-test-id="node-credentials" />',
							props: ['node', 'readonly', 'showAll', 'hideIssues'],
						},
					},
				},
			});

			const { emitted, getAllByTestId } = renderWithCredentialSelect({
				props: {
					initialNode: createMockNode({
						name: toolName,
						parameters: {
							nameField: 'test',
							authentication: 'genericCredentialType',
							genericAuthType: 'httpHeaderAuth',
						},
					}),
				},
			});

			await waitFor(() => {
				const validEmissions = emitted('update:valid') as boolean[][];
				expect(validEmissions.at(-1)?.[0]).toBe(false);
			});

			// Params + settings tabs each render ParameterInputList.
			getAllByTestId('simulate-credential-selected')[0].click();

			await waitFor(() => {
				const validEmissions = emitted('update:valid') as boolean[][];
				expect(validEmissions.at(-1)?.[0]).toBe(true);

				const nodeEmissions = emitted('update:node') as INode[][];
				const latestNode = nodeEmissions.at(-1)?.[0];
				expect(latestNode?.credentials?.httpHeaderAuth).toEqual({
					id: 'cred-1',
					name: 'Darwin Webhook Auth',
				});
			});
		});
	});

	describe('customTelemetryTags', () => {
		it('should show settings tab when canUseOtelCustomSpanAttributes is true', () => {
			settingsStore.isOtelCustomSpanAttributesEnabled = true;

			const { getByText } = renderComponent({
				props: { initialNode: createMockNode() },
			});

			expect(getByText('nodeSettings.settings')).toBeTruthy();
		});

		it('should not show settings tab from otel alone when canUseOtelCustomSpanAttributes is false', () => {
			settingsStore.isOtelCustomSpanAttributesEnabled = false;

			const { queryByText } = renderComponent({
				props: { initialNode: createMockNode() },
			});

			expect(queryByText('nodeSettings.settings')).toBeFalsy();
		});
	});

	describe('initialNode watcher', () => {
		it('should initialize parameters with defaults from node type', () => {
			const getNodeParametersSpy = vi.spyOn(NodeHelpers, 'getNodeParameters').mockReturnValue({
				resource: 'contact',
				operation: 'create',
				nameField: 'default-value',
			});

			renderComponent({
				props: { initialNode: createMockNode() },
			});

			expect(getNodeParametersSpy).toHaveBeenCalled();

			vi.restoreAllMocks();
		});

		it('should emit updated name when initialNode changes', async () => {
			const node = createMockNode({ name: 'First Tool' });
			const { emitted, rerender } = renderComponent({
				props: { initialNode: node },
			});

			await rerender({ initialNode: createMockNode({ name: 'Second Tool' }) });

			await waitFor(() => {
				const nameEmissions = emitted('update:node-name') as string[][];
				const lastEmission = nameEmissions[nameEmissions.length - 1];
				expect(lastEmission[0]).toBe('Second Tool');
			});
		});
	});

	describe('node types that load after the component mounts', () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		const lastNode = (emitted: () => Record<string, unknown[]>) =>
			(emitted()['update:node'] as INode[][]).at(-1)?.[0];

		it('shows a loading state, then fills the default parameters once the node types load', async () => {
			nodeTypesStore.hasNodeTypes = false;
			const { promise, resolve } = Promise.withResolvers<void>();
			nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockReturnValue(promise);
			const getNodeParametersSpy = vi.spyOn(NodeHelpers, 'getNodeParameters');

			const { emitted, getByTestId, queryByTestId } = renderComponent({
				props: { initialNode: createMockNode({ parameters: {} }) },
			});
			await flushPromises();

			expect(getByTestId('tool-settings-loading')).toBeInTheDocument();
			expect(queryByTestId('parameter-input-list')).not.toBeInTheDocument();
			expect(getNodeParametersSpy).not.toHaveBeenCalled();

			resolve();
			await flushPromises();

			expect(queryByTestId('tool-settings-loading')).not.toBeInTheDocument();
			expect(lastNode(emitted)?.parameters).toEqual({
				resource: 'contact',
				operation: 'create',
				nameField: '',
			});
			expect(getNodeParametersSpy).toHaveBeenCalledTimes(1);
		});

		it('reports the form as invalid until the node types load', async () => {
			nodeTypesStore.hasNodeTypes = false;
			const { promise, resolve } = Promise.withResolvers<void>();
			nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockReturnValue(promise);
			// A node type with no required parameters or credentials, so only the load decides.
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(MOCK_NODE_TYPE_NO_PARAMS);

			const { emitted } = renderComponent({
				props: {
					initialNode: createMockNode({
						name: 'No Params Tool',
						type: MOCK_NODE_TYPE_NO_PARAMS.name,
						parameters: {},
					}),
				},
			});
			await flushPromises();

			expect((emitted()['update:valid'] as boolean[][]).at(-1)?.[0]).toBe(false);

			resolve();
			await flushPromises();

			expect((emitted()['update:valid'] as boolean[][]).at(-1)?.[0]).toBe(true);
		});

		it('shows the form when the node types fail to load', async () => {
			nodeTypesStore.hasNodeTypes = false;
			nodeTypesStore.loadNodeTypesIfNotLoaded = vi.fn().mockRejectedValue(new Error('node types'));

			const { queryByTestId, queryAllByTestId } = renderComponent({
				props: { initialNode: createMockNode() },
			});
			await flushPromises();

			expect(queryByTestId('tool-settings-loading')).not.toBeInTheDocument();
			expect(queryAllByTestId('parameter-input-list').length).toBeGreaterThan(0);
		});
	});

	describe('dependent parameter reset', () => {
		// Node type whose operation options depend on the selected resource.
		const RESOURCE_DEPENDENT_NODE_TYPE: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Contact', value: 'contact' },
						{ name: 'Deal', value: 'deal' },
					],
					default: 'contact',
					noDataExpression: true,
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['contact'] } },
					options: [
						{ name: 'Create', value: 'create' },
						{ name: 'Get', value: 'get' },
					],
					default: 'create',
					noDataExpression: true,
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['deal'] } },
					options: [
						{ name: 'Close', value: 'close' },
						{ name: 'Reopen', value: 'reopen' },
					],
					default: 'close',
					noDataExpression: true,
				},
			],
		};

		const renderWithEmittingList = createComponentRenderer(NodeToolSettingsContent, {
			global: {
				stubs: {
					ParameterInputList: defineComponent({
						emits: ['value-changed'],
						template: `
							<div data-test-id="parameter-input-list">
								<slot />
								<button
									data-test-id="change-resource"
									@click="$emit('value-changed', { name: 'resource', value: 'deal' })"
								/>
							</div>
						`,
					}),
					NodeCredentials: {
						template: '<div data-test-id="node-credentials" />',
						props: ['node', 'readonly', 'showAll', 'hideIssues'],
					},
				},
			},
		});

		it('resets a stale operation to the new resource default when resource changes', async () => {
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(RESOURCE_DEPENDENT_NODE_TYPE);

			const { emitted, getAllByTestId } = renderWithEmittingList({
				props: {
					initialNode: createMockNode({
						name: 'My Tool',
						parameters: { resource: 'contact', operation: 'get' },
					}),
				},
			});

			getAllByTestId('change-resource')[0].click();

			await waitFor(() => {
				const nodeEmissions = emitted('update:node') as INode[][];
				const latest = nodeEmissions.at(-1)?.[0];
				expect(latest?.parameters.resource).toBe('deal');
				// `get` is not valid for the `deal` resource, so it resets to `close`.
				expect(latest?.parameters.operation).toBe('close');
			});
		});
	});

	describe('same-named parameters of different value shapes', () => {
		const show = (operation: string) => ({ show: { operation: [operation] } });
		const SAME_NAME_NODE_TYPE: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			properties: [
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					options: [
						{ name: 'Create', value: 'create' },
						{ name: 'Get', value: 'get' },
					],
					default: 'get',
					noDataExpression: true,
				},
				{
					displayName: 'Channel',
					name: 'channelId',
					type: 'resourceLocator',
					default: { mode: 'id', value: '' },
					modes: [{ displayName: 'ID', name: 'id', type: 'string' }],
					displayOptions: show('get'),
				},
				{
					displayName: 'Channel',
					name: 'channelId',
					type: 'string',
					default: '',
					displayOptions: show('create'),
				},
			],
		};

		const renderWithOperationSwitch = createComponentRenderer(NodeToolSettingsContent, {
			global: {
				stubs: {
					ParameterInputList: defineComponent({
						emits: ['value-changed'],
						template: `
							<div data-test-id="parameter-input-list">
								<button
									data-test-id="to-create"
									@click="$emit('value-changed', { name: 'operation', value: 'create' })"
								/>
							</div>
						`,
					}),
					NodeCredentials: {
						template: '<div data-test-id="node-credentials" />',
						props: ['node', 'readonly', 'showAll', 'hideIssues'],
					},
				},
			},
		});

		it('does not carry a resource locator into a same-named string parameter', async () => {
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(SAME_NAME_NODE_TYPE);
			const picked = { __rl: true, mode: 'id', value: 'C0123' };

			const { emitted, getAllByTestId } = renderWithOperationSwitch({
				props: {
					initialNode: createMockNode({
						name: 'My Tool',
						parameters: { operation: 'get', channelId: picked },
					}),
				},
			});
			const latestParameters = () => (emitted('update:node') as INode[][]).at(-1)?.[0].parameters;

			getAllByTestId('to-create')[0].click();
			await waitFor(() => expect(latestParameters()?.channelId).toBe(''));
		});
	});

	describe('AI gateway action filtering (integration)', () => {
		// The standalone tool-config form renders ParameterInputList with the
		// default empty path root, so the top-level resource/operation params
		// arrive at ParameterInput as bare `resource`/`operation`. This exercises the
		// REAL ParameterInputList + ParameterInput + useAiGatewayStore path end to
		// end, so the gateway filter that hides unsupported actions is proven, not
		// stubbed away.
		const GATEWAY_NODE_TYPE: INodeTypeDescription = {
			...MOCK_NODE_TYPE,
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Record', value: 'record' },
						{ name: 'Base', value: 'base' },
					],
					default: 'record',
					noDataExpression: true,
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['record'] } },
					options: [
						{ name: 'Create', value: 'create' },
						{ name: 'Delete', value: 'delete' },
					],
					default: 'create',
					noDataExpression: true,
				},
			],
			credentials: [{ name: 'testApi', required: true }],
		};

		// A node whose credential is minted by the gateway. The store's
		// isActionOptionVisible only filters when such a credential is present.
		const managedNode = () =>
			createMockNode({
				parameters: { resource: 'record', operation: 'create' },
				credentials: {
					testApi: { id: null, name: 'Gateway credits', __aiGatewayManaged: true },
				},
			});

		const renderWithRealParameterList = createComponentRenderer(NodeToolSettingsContent, {
			global: {
				stubs: {
					// Leave ParameterInputList (and ParameterInput) real so the gateway
					// filter runs; only stub the credential picker, which is not the
					// subject here and drags in extra fetch machinery.
					NodeCredentials: {
						template: '<div data-test-id="node-credentials" />',
						props: ['node', 'readonly', 'showAll', 'hideIssues'],
					},
				},
			},
		});

		function optionHeadlines(root: Element): string[] {
			return Array.from(root.querySelectorAll('.list-option .option-headline')).map(
				(el) => el.textContent?.trim() ?? '',
			);
		}

		it('hides gateway-unsupported resource and operation options end to end', async () => {
			nodeTypesStore.getNodeType = vi.fn().mockReturnValue(GATEWAY_NODE_TYPE);

			// `base` resource and `delete` operation are unsupported by the gateway.
			const aiGatewayStore = useAiGatewayStore();
			aiGatewayStore.config = {
				nodes: [],
				credentialTypes: ['testApi'],
				providerConfig: {},
				supportedActions: {
					'n8n-nodes-base.testTool': { record: ['create'] },
				},
			};

			const { container, baseElement } = renderWithRealParameterList({
				props: { initialNode: managedNode() },
			});

			// The params tab renders the resource select first, then the operation
			// select (nameField is a text input with no `.select-trigger`).
			const triggers = () =>
				Array.from(container.querySelectorAll('.select-trigger')) as HTMLElement[];
			await waitFor(() => expect(triggers().length).toBeGreaterThanOrEqual(2));

			// Resource dropdown: `Base` is filtered out, `Record` (current value) stays.
			await userEvent.click(triggers()[0]);
			await waitFor(() => expect(optionHeadlines(baseElement).length).toBeGreaterThan(0));
			let resourceOptions = optionHeadlines(baseElement);
			expect(resourceOptions).toContain('Record');
			expect(resourceOptions).not.toContain('Base');

			// Close the resource dropdown before opening the next one.
			await userEvent.click(triggers()[0]);

			// Operation dropdown: `Delete` is filtered out, `Create` (current value) stays.
			await userEvent.click(triggers()[1]);
			await waitFor(() =>
				expect(optionHeadlines(baseElement)).toEqual(expect.arrayContaining(['Create'])),
			);
			const operationOptions = optionHeadlines(baseElement);
			expect(operationOptions).toContain('Create');
			expect(operationOptions).not.toContain('Delete');
		});
	});
});
