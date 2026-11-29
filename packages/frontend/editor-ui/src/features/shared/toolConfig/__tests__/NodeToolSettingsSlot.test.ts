import {
	componentRegistry,
	type SlotNodeToolSettingsInstance,
	type SlotNodeToolSettingsProps,
} from '@n8n/frontend-module-sdk';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import type { INode, INodeTypeDescription } from 'n8n-workflow';
import { computed, defineComponent, h, inject, nextTick, ref, type Ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import { registerComponentSlots } from '@/app/componentSlots.manifest';
import {
	ParameterInputModalContextKey,
	ResourceMapperRefreshEmptySchemaKey,
	ResourceMapperSchemaAutoRefreshKey,
} from '@/app/constants/injectionKeys';
import { CUSTOM_API_CALL_KEY } from '@/app/constants/parameters';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import useEnvironmentsStore from '@/features/settings/environments.ee/environments.store';
import NodeToolSettingsSlot from '@/features/shared/toolConfig/NodeToolSettingsSlot.vue';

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

const BASE_NODE: INode = {
	id: 'node-1',
	name: 'Slack',
	type: 'n8n-nodes-base.slackTool',
	typeVersion: 2.2,
	position: [0, 0],
	parameters: {},
};

const SLACK_NODE_TYPE: INodeTypeDescription = {
	displayName: 'Slack Tool',
	name: 'n8n-nodes-base.slackTool',
	group: ['transform'],
	version: 2.2,
	description: 'Send messages to Slack',
	defaults: { name: 'Slack' },
	inputs: [],
	outputs: ['ai_tool'],
	properties: [
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			options: [
				{ name: 'Post', value: 'post' },
				{ name: 'Send and Wait', value: 'sendAndWait' },
				{ name: 'Custom API Call', value: CUSTOM_API_CALL_KEY },
			],
			default: 'post',
			noDataExpression: true,
		},
	],
	credentials: [{ name: 'slackApi', required: false }],
};

describe('NodeToolSettingsSlot', () => {
	let capturedProps: Record<string, unknown> = {};
	let injectedRefreshEmpty = false;
	let injectedAutoRefresh = true;
	let injectedModalContext: { openDialogs: Ref<Set<string>>; appendTo: string } | undefined;
	let stubHandleChangeName: ReturnType<typeof vi.fn>;
	let stubEmit: ((event: string, ...args: unknown[]) => void) | null = null;
	const stubNode = ref<INode>(BASE_NODE);
	const stubNodeTypeDescription = ref<INodeTypeDescription | null>(SLACK_NODE_TYPE);

	const NodeToolSettingsContentStub = defineComponent({
		name: 'NodeToolSettingsContent',
		props: [
			'initialNode',
			'existingToolNames',
			'hideAskAssistant',
			'projectId',
			'forAgent',
			'hiddenOperations',
			'hiddenParameters',
			'parameterIssues',
			'fromAiDisabledParameters',
			'syncNodeToNdv',
			'readOnly',
		],
		emits: ['update:valid', 'update:node-name', 'update:node'],
		setup(props, { emit, expose }) {
			capturedProps = { ...props };
			injectedAutoRefresh = inject(ResourceMapperSchemaAutoRefreshKey, true);
			injectedRefreshEmpty = inject(ResourceMapperRefreshEmptySchemaKey, false);
			injectedModalContext = inject(ParameterInputModalContextKey, undefined);
			stubEmit = emit;

			expose({
				node: stubNode,
				nodeTypeDescription: stubNodeTypeDescription,
				handleChangeName: stubHandleChangeName,
			});

			return {};
		},
		template: '<div data-test-id="stub-content"><slot name="commonSettings" /></div>',
	});

	const renderSlot = createComponentRenderer(NodeToolSettingsSlot, {
		global: {
			stubs: {
				NodeToolSettingsContent: NodeToolSettingsContentStub,
			},
		},
	});

	beforeEach(() => {
		vi.clearAllMocks();
		capturedProps = {};
		injectedRefreshEmpty = false;
		injectedAutoRefresh = true;
		injectedModalContext = undefined;
		stubHandleChangeName = vi.fn();
		stubEmit = null;
		stubNode.value = BASE_NODE;
		stubNodeTypeDescription.value = SLACK_NODE_TYPE;

		createTestingPinia({ stubActions: false });
	});

	it('applies the agent builder defaults and resource mapper injection keys', () => {
		renderSlot({ props: { initialNode: BASE_NODE } });

		expect(capturedProps.forAgent).toBe(true);
		expect(capturedProps.syncNodeToNdv).toBe(true);
		expect(capturedProps.hiddenOperations).toEqual(
			expect.arrayContaining(['sendAndWait', 'dispatchAndWait', CUSTOM_API_CALL_KEY]),
		);
		expect(injectedAutoRefresh).toBe(false);
		expect(injectedRefreshEmpty).toBe(true);
	});

	it('forwards explicit prop overrides, slots, and fallthrough attributes', () => {
		const { container, getByText } = renderSlot({
			props: {
				initialNode: BASE_NODE,
				existingToolNames: ['Existing'],
				hideAskAssistant: true,
				projectId: 'project-1',
				forAgent: false,
				hiddenOperations: ['customOp'],
				hiddenParameters: ['include'],
				parameterIssues: { url: ['Invalid'] },
				fromAiDisabledParameters: ['url'],
				syncNodeToNdv: false,
				readOnly: true,
			},
			attrs: {
				'data-test-id': 'custom-slot-host',
			},
			slots: {
				commonSettings: '<span>Extra settings</span>',
			},
		});

		expect(capturedProps).toMatchObject({
			initialNode: BASE_NODE,
			existingToolNames: ['Existing'],
			hideAskAssistant: true,
			projectId: 'project-1',
			forAgent: false,
			hiddenOperations: ['customOp'],
			hiddenParameters: ['include'],
			parameterIssues: { url: ['Invalid'] },
			fromAiDisabledParameters: ['url'],
			syncNodeToNdv: false,
			readOnly: true,
		});
		expect(getByText('Extra settings')).toBeInTheDocument();
		expect(container.querySelector('[data-test-id="custom-slot-host"]')).toBeInTheDocument();
	});

	it('forwards node, name, and validity events from NodeToolSettingsContent', () => {
		const { emitted } = renderSlot({ props: { initialNode: BASE_NODE } });
		const updatedNode: INode = { ...BASE_NODE, name: 'Post to Slack' };

		stubEmit?.('update:valid', true);
		stubEmit?.('update:node-name', 'Post to Slack');
		stubEmit?.('update:node', updatedNode);

		expect(emitted()['update:valid']).toEqual([[true]]);
		expect(emitted()['update:node-name']).toEqual([['Post to Slack']]);
		expect(emitted()['update:node']).toEqual([[updatedNode]]);
	});

	it('exposes getNode, getNodeTypeDescription, and handleChangeName on a template ref', () => {
		const slotRef = ref<SlotNodeToolSettingsInstance | null>(null);
		const Host = defineComponent({
			setup() {
				return () =>
					h(NodeToolSettingsSlot, {
						ref: slotRef,
						initialNode: BASE_NODE,
					});
			},
		});

		createComponentRenderer(Host, {
			global: { stubs: { NodeToolSettingsContent: NodeToolSettingsContentStub } },
		})();

		expect(slotRef.value?.getNode()).toEqual(BASE_NODE);
		expect(slotRef.value?.getNodeTypeDescription()).toEqual(SLACK_NODE_TYPE);

		slotRef.value?.handleChangeName('Renamed Tool');
		expect(stubHandleChangeName).toHaveBeenCalledWith('Renamed Tool');
	});

	it('provides ParameterInputModalContextKey and reports open parameter dialogs', async () => {
		const { emitted } = renderSlot({ props: { initialNode: BASE_NODE } });

		expect(injectedModalContext).toBeDefined();
		expect(injectedModalContext?.appendTo).toBe('body');
		expect(emitted()['update:nested-dialog-open']).toEqual([[false]]);

		injectedModalContext?.openDialogs.value.add('expression-1');
		await nextTick();
		expect(emitted()['update:nested-dialog-open']).toEqual([[false], [true]]);

		injectedModalContext?.openDialogs.value.delete('expression-1');
		await nextTick();
		expect(emitted()['update:nested-dialog-open']).toEqual([[false], [true], [false]]);
	});

	it('reports when the credential edit modal opens and closes', async () => {
		const { emitted } = renderSlot({ props: { initialNode: BASE_NODE } });
		const uiStore = useUIStore();

		expect(emitted()['update:nested-dialog-open']).toEqual([[false]]);

		uiStore.openModal(CREDENTIAL_EDIT_MODAL_KEY);
		await nextTick();
		expect(emitted()['update:nested-dialog-open']).toEqual([[false], [true]]);

		uiStore.closeModal(CREDENTIAL_EDIT_MODAL_KEY);
		await nextTick();
		expect(emitted()['update:nested-dialog-open']).toEqual([[false], [true], [false]]);
	});

	it('reuses an ancestor ParameterInputModalContextKey instead of replacing it', async () => {
		const ancestorDialogs = ref(new Set<string>());
		const { emitted } = renderSlot({
			props: { initialNode: BASE_NODE },
			global: {
				provide: {
					[ParameterInputModalContextKey as symbol]: {
						openDialogs: ancestorDialogs,
						appendTo: 'body',
					},
				},
			},
		});

		expect(injectedModalContext?.openDialogs).toBe(ancestorDialogs);

		ancestorDialogs.value.add('text-edit-1');
		await nextTick();
		expect(emitted()['update:nested-dialog-open']).toEqual([[false], [true]]);
	});

	it('emits false for nested-dialog-open on unmount when a dialog is open', async () => {
		const onNestedDialogOpen = vi.fn();
		const { unmount } = renderSlot({
			props: {
				initialNode: BASE_NODE,
				'onUpdate:nested-dialog-open': onNestedDialogOpen,
			},
		});

		injectedModalContext?.openDialogs.value.add('expression-1');
		await nextTick();
		expect(onNestedDialogOpen.mock.calls).toEqual([[false], [true]]);

		unmount();
		expect(onNestedDialogOpen.mock.calls).toEqual([[false], [true], [false]]);
	});
});

describe('node-tool-settings slot, composed', () => {
	let nodeTypesStore: ReturnType<typeof mockedStore<typeof useNodeTypesStore>>;
	let credentialsStore: ReturnType<typeof mockedStore<typeof useCredentialsStore>>;
	let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
	let environmentsStore: ReturnType<typeof mockedStore<typeof useEnvironmentsStore>>;

	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia({ stubActions: false });

		nodeTypesStore = mockedStore(useNodeTypesStore);
		credentialsStore = mockedStore(useCredentialsStore);
		projectsStore = mockedStore(useProjectsStore);
		environmentsStore = mockedStore(useEnvironmentsStore);

		nodeTypesStore.getNodeType = vi.fn().mockReturnValue(SLACK_NODE_TYPE);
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

		componentRegistry.clear();
		registerComponentSlots();
	});

	afterEach(() => {
		componentRegistry.clear();
	});

	it('renders the real node tool settings panel through componentRegistry', async () => {
		const latestNode = ref<INode | null>(null);
		const latestValid = ref<boolean | null>(null);
		const latestName = ref('');
		const panelRef = ref<SlotNodeToolSettingsInstance | null>(null);

		const ModuleHost = defineComponent({
			setup() {
				const NodeToolSettings = computed(() => componentRegistry.get('node-tool-settings'));
				const slotProps: SlotNodeToolSettingsProps = {
					initialNode: BASE_NODE,
					projectId: 'project-42',
				};

				return () =>
					NodeToolSettings.value
						? h(NodeToolSettings.value, {
								...slotProps,
								ref: panelRef,
								'data-test-id': 'module-node-tool-panel',
								'onUpdate:node': (node: INode) => {
									latestNode.value = node;
								},
								'onUpdate:valid': (valid: boolean) => {
									latestValid.value = valid;
								},
								'onUpdate:node-name': (name: string) => {
									latestName.value = name;
								},
							})
						: null;
			},
		});

		const { findByTestId, findAllByTestId } = createComponentRenderer(ModuleHost, {
			global: {
				stubs: {
					ParameterInputList: {
						template:
							'<div data-test-id="parameter-input-list">{{ JSON.stringify(parameters) }}<slot /></div>',
						props: ['parameters', 'nodeValues', 'isReadOnly', 'hideDelete', 'node', 'path'],
					},
					NodeCredentials: {
						template: '<div data-test-id="node-credentials" :data-for-agent="forAgent" />',
						props: ['node', 'readonly', 'showAll', 'hideIssues', 'forAgent', 'projectId'],
					},
				},
			},
		})();

		const panel = await findByTestId('module-node-tool-panel');
		await flushPromises();

		expect(panel).toBeInTheDocument();
		const paramsLists = await findAllByTestId('parameter-input-list');
		const paramsText = paramsLists[0]?.textContent ?? '';
		expect(paramsText).toContain('"value":"post"');
		expect(paramsText).not.toContain('sendAndWait');
		expect(paramsText).not.toContain(CUSTOM_API_CALL_KEY);

		await waitFor(() => {
			expect(credentialsStore.fetchUsableCredentials).toHaveBeenCalledWith({
				projectId: 'project-42',
				forAgent: true,
			});
		});

		expect(latestNode.value?.parameters).toEqual({ operation: 'post' });
		expect(latestValid.value).toBe(true);
		expect(latestName.value).toBe('Slack');

		panelRef.value?.handleChangeName('Post to Slack');
		await nextTick();
		expect(latestName.value).toBe('Post to Slack');
		expect(panelRef.value?.getNode()?.name).toBe('Post to Slack');
		expect(panelRef.value?.getNodeTypeDescription()?.name).toBe('n8n-nodes-base.slackTool');
	});
});
