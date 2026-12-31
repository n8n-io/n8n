import type { AgentHitlContext } from '../components/agent-hitl.types';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { computed, ref, type Ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';

import { useUIStore } from '@/app/stores/ui.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import {
	AGENT_TOOLS_MODAL_KEY,
	AGENT_SKILL_MODAL_KEY,
	AGENT_TOOL_CONFIG_MODAL_KEY,
} from '../constants';
import { useAgentCapabilitiesActions } from '../composables/useAgentCapabilitiesActions';
import type { AutosaveResult } from '../composables/useAgentConfigAutosave';
import {
	createAgentSkill,
	getSkillDetail,
	getNewSkillName,
	updateAgentSkill,
} from '../composables/useAgentApi';
import {
	SKILL_NAME_TAKEN_MESSAGE,
	type AgentToolGuardrailConfig,
	type SkillDetail,
	type SkillListItem,
	type SkillTelemetryContext,
	type SkillVersionDetail,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { saveSkill } from '@/features/settings/context/skills.api';
import type {
	AgentJsonConfig,
	AgentJsonMcpServerConfig,
	AgentJsonToolConfig,
	AgentJsonToolRef,
	AgentResource,
	AgentSkill,
	WorkflowToolRef,
} from '../types';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

const { showErrorSpy, showMessageSpy } = vi.hoisted(() => ({
	showErrorSpy: vi.fn(),
	showMessageSpy: vi.fn(),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorSpy, showMessage: showMessageSpy }),
}));

vi.mock('@/features/settings/context/skills.api', () => ({ saveSkill: vi.fn() }));

vi.mock('../composables/useAgentApi', () => ({
	createAgentSkill: vi.fn(),
	getSkillDetail: vi.fn(),
	getNewSkillName: vi.fn(),
	updateAgentSkill: vi.fn(),
}));

const { hasScopeSpy } = vi.hoisted(() => ({
	hasScopeSpy: vi.fn(() => false),
}));
vi.mock('@n8n/stores/rbac.store', () => ({
	useRBACStore: () => ({ hasScope: hasScopeSpy }),
}));

function makeConfig(overrides: Partial<AgentJsonConfig> = {}): AgentJsonConfig {
	return {
		name: 'Inline Agent',
		model: 'openai/gpt-5',
		instructions: '',
		tools: [],
		mcpServers: [],
		...overrides,
	};
}

function setup(
	overrides: {
		supportsToolApproval?: boolean;
		ensureAgentPersisted?: () => Promise<void>;
		flushConfigSave?: () => Promise<AutosaveResult>;
		beforeAgentMutation?: () => Promise<void>;
		refreshAgentAfterMutation?: (projectId: string, agentId: string) => Promise<boolean>;
		agent?: Ref<AgentResource | null>;
		agentId?: Ref<string>;
		projectId?: Ref<string>;
		canEditAgent?: Ref<boolean>;
	} = {},
) {
	setActivePinia(createTestingPinia({ stubActions: false }));
	const uiStore = useUIStore();

	// Tool guardrails ride the approvals module: on by default so the wiring
	// tests exercise it. Individual tests stub the module check for the
	// off-case, before the gate computed's first read.
	vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(true);

	const localConfig = ref<AgentJsonConfig | null>(makeConfig());
	const scheduleConfigUpdate = vi.fn();
	const scheduleSkillSave = vi.fn();
	const agentId = overrides.agentId ?? ref('inline:node-1');
	const projectId = overrides.projectId ?? ref('project-1');

	const actions = useAgentCapabilitiesActions({
		localConfig,
		agent: ref<AgentResource | null>(null),
		projectId: computed(() => projectId.value),
		agentId: computed(() => agentId.value),
		connectedTriggers: ref([]),
		scheduleConfigUpdate,
		scheduleSkillSave,
		...overrides,
	});

	return {
		uiStore,
		actions,
		scheduleConfigUpdate,
		scheduleSkillSave,
		localConfig,
		agentId,
		projectId,
	};
}

type ToolsModalData = {
	tools: NonNullable<AgentJsonConfig['tools']>;
	supportsToolApproval?: boolean;
	approvalContext?: AgentHitlContext;
	takeWorkflowToolDraft: () => { original?: WorkflowToolRef; draft: WorkflowToolRef } | undefined;
	onWorkflowPublishHelpAccepted: (draft: WorkflowToolRef, original?: WorkflowToolRef) => void;
	onConfirm: (payload: {
		tools?: AgentJsonConfig['tools'];
		mcpServers?: AgentJsonMcpServerConfig[];
		renamedTool?: { from: string; to: string };
	}) => void;
};

describe('useAgentCapabilitiesActions — tools modal host seam', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	const workflowTool: WorkflowToolRef = {
		type: 'workflow',
		workflow: 'Send report',
		workflowId: 'wf-1',
	};
	const workflowToolDraft: WorkflowToolRef = {
		...workflowTool,
		name: 'Send weekly report',
		description: 'Use for weekly reports.',
		allOutputs: true,
		requireApproval: true,
	};

	it('restores a workflow draft once in Add workflow after opening Add tool', () => {
		const { uiStore, actions, scheduleConfigUpdate } = setup();
		const modalData = () =>
			uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;

		actions.onOpenAddToolModal('workflows');
		modalData().onWorkflowPublishHelpAccepted(workflowToolDraft);
		uiStore.closeModal(AGENT_TOOLS_MODAL_KEY);

		actions.onOpenAddToolModal();
		expect(modalData().takeWorkflowToolDraft()).toBeUndefined();
		uiStore.closeModal(AGENT_TOOLS_MODAL_KEY);

		actions.onOpenAddToolModal('workflows');
		expect(modalData().takeWorkflowToolDraft()).toEqual({ draft: workflowToolDraft });
		expect(modalData().takeWorkflowToolDraft()).toBeUndefined();
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
	});

	it('restores the edits when the same configured workflow tool is reopened', () => {
		const { uiStore, actions, localConfig, scheduleConfigUpdate } = setup();
		const otherTool = { ...workflowTool, workflowId: 'wf-2', name: 'Other tool' };
		localConfig.value = makeConfig({ tools: [workflowTool, otherTool] });
		const modalData = () =>
			uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as {
				draftToolRef?: WorkflowToolRef;
				onWorkflowPublishHelpAccepted: (draft: WorkflowToolRef) => void;
				onConfirm: (tool: WorkflowToolRef) => void;
			};

		actions.onOpenToolFromList(0);
		modalData().onWorkflowPublishHelpAccepted(workflowToolDraft);
		uiStore.closeModal(AGENT_TOOL_CONFIG_MODAL_KEY);

		actions.onOpenToolFromList(1);
		expect(modalData().draftToolRef).toBeUndefined();
		uiStore.closeModal(AGENT_TOOL_CONFIG_MODAL_KEY);

		actions.onOpenToolFromList(0);
		expect(modalData().draftToolRef).toEqual(workflowToolDraft);
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
		modalData().onConfirm(workflowToolDraft);
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ tools: [workflowToolDraft, otherTool] });
	});

	it('discards workflow tool drafts when switching Agents', () => {
		const agentId = ref('first-agent');
		const { uiStore, actions } = setup({ agentId });
		const modalData = () =>
			uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;

		actions.onOpenAddToolModal('workflows');
		modalData().onWorkflowPublishHelpAccepted(workflowToolDraft);
		uiStore.closeModal(AGENT_TOOLS_MODAL_KEY);
		agentId.value = 'second-agent';

		actions.onOpenAddToolModal('workflows');
		expect(modalData().takeWorkflowToolDraft()).toBeUndefined();
	});

	it('routes an MCP-server confirm from the tools modal into the config update', () => {
		const { uiStore, actions, scheduleConfigUpdate } = setup();

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		const mcpServer: AgentJsonMcpServerConfig = {
			name: 'github',
			url: 'https://mcp.example.com',
			transport: 'streamableHttp',
			authentication: 'none',
			toolPermissions: {
				categories: { read: 'always_allow', write: 'require_approval' },
			},
		};
		modalData.onConfirm({ tools: [], mcpServers: [mcpServer] });

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ tools: [], mcpServers: [mcpServer] });
	});

	it('offers HITL configuration without an instance feature flag', () => {
		const { uiStore, actions, localConfig } = setup({ agentId: ref('saved-agent') });
		actions.onOpenAddToolModal();
		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		expect(modalData.approvalContext?.getConfig()).toBe(localConfig.value);
	});

	it('prepares the Agent before review channel setup and refreshes the same target', async () => {
		const beforeAgentMutation = vi.fn().mockResolvedValue(undefined);
		const ensureAgentPersisted = vi.fn().mockResolvedValue(undefined);
		const refreshAgentAfterMutation = vi.fn().mockResolvedValue(true);
		const agentId = ref('saved-agent');
		const { uiStore, actions } = setup({
			agentId,
			beforeAgentMutation,
			ensureAgentPersisted,
			refreshAgentAfterMutation,
		});
		actions.onOpenAddToolModal();
		const data = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		await data.approvalContext?.ensureAgentPersisted?.();
		expect(beforeAgentMutation.mock.invocationCallOrder[0]).toBeLessThan(
			ensureAgentPersisted.mock.invocationCallOrder[0],
		);
		await data.approvalContext?.onChannelsChanged?.();
		expect(refreshAgentAfterMutation).toHaveBeenCalledWith('project-1', 'saved-agent');
		agentId.value = 'another-agent';
		await data.approvalContext?.onChannelsChanged?.();
		expect(refreshAgentAfterMutation).toHaveBeenCalledOnce();
	});

	it('saves HITL tool attachments and keeps the open picker on the current tool config', () => {
		const { uiStore, actions, localConfig, scheduleConfigUpdate } = setup({
			agentId: ref('saved-agent'),
		});
		localConfig.value = makeConfig({ tools: [{ type: 'custom', id: 'send' }] });
		actions.onOpenAddToolModal();
		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		const configuration = {
			id: 'approval',
			name: 'Review',
			method: 'workflow',
			workflowId: 'wf',
		} as const;
		modalData.approvalContext?.saveConfiguration(configuration, ['tool:custom:send']);
		const tools: NonNullable<AgentJsonConfig['tools']> = [
			{
				type: 'custom',
				id: 'send',
				requireApproval: true,
				approvalRoute: { type: 'configuration', configurationIds: ['approval'] },
			},
		];
		expect(scheduleConfigUpdate).toHaveBeenCalledWith(
			expect.objectContaining({ hitlConfigurations: [configuration], tools }),
		);
		localConfig.value = makeConfig({ tools: [...tools] });
		expect(modalData.tools).toEqual(tools);
	});

	it('forwards the host approval capability into the tools modal data', () => {
		const { uiStore, actions } = setup({ supportsToolApproval: false });

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		expect(modalData.supportsToolApproval).toBe(false);
	});

	it('drops a late confirm when the host identity changed', () => {
		const hostId = ref('inline:node-1');
		setActivePinia(createTestingPinia({ stubActions: false }));
		const uiStore = useUIStore();
		const scheduleConfigUpdate = vi.fn();

		const actions = useAgentCapabilitiesActions({
			localConfig: ref<AgentJsonConfig | null>(makeConfig()),
			agent: ref<AgentResource | null>(null),
			projectId: computed(() => 'project-1'),
			agentId: computed(() => hostId.value),
			connectedTriggers: ref([]),
			scheduleConfigUpdate,
			scheduleSkillSave: vi.fn(),
		});

		actions.onOpenAddToolModal();
		hostId.value = 'inline:node-2';

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		modalData.onConfirm({ tools: [], mcpServers: [] });

		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
	});

	it('wires tool guardrails into the tools modal with live reads and a config-level commit', () => {
		const { uiStore, actions, scheduleConfigUpdate, localConfig } = setup();
		const savedGuardrail = {
			kind: 'keywords',
			id: 'g1',
			stage: 'before',
			keywords: ['secret'],
			tools: [{ type: 'node', name: 'HTTP Request' }],
		} satisfies AgentToolGuardrailConfig;
		localConfig.value = makeConfig({
			config: {
				guardrails: {
					budget: { enabled: true, monthlyBudgetUsd: 10 },
					tools: [savedGuardrail],
				},
			},
		});

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY]
			.data as unknown as ToolsModalData & {
			guardrails?: {
				getGuardrails: () => unknown[];
				getTools: () => unknown[];
				onUpdateGuardrails: (tools: unknown[]) => void;
			};
		};
		expect(modalData.guardrails?.getGuardrails()).toEqual([savedGuardrail]);
		expect(modalData.guardrails?.getTools()).toEqual(localConfig.value?.tools);

		const next = [{ ...savedGuardrail, id: 'g2' }];
		modalData.guardrails?.onUpdateGuardrails(next);
		// The commit keeps the rest of the guardrails config (e.g. the budget).
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			config: {
				guardrails: {
					budget: { enabled: true, monthlyBudgetUsd: 10 },
					tools: next,
				},
			},
		});
	});

	it('withholds the guardrails wiring while the approvals module is off', () => {
		const { uiStore, actions, localConfig } = setup();
		// The gate computed has no reactive deps while the action is mocked,
		// so the stub must be in place before the first read.
		vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(false);
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as AgentJsonToolConfig;
		localConfig.value = makeConfig({ tools: [nodeTool] });

		actions.onOpenAddToolModal();
		expect(
			(uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as { guardrails?: unknown })
				.guardrails,
		).toBeUndefined();

		actions.onOpenToolFromList({ kind: 'tool', toolType: 'node', id: 'HTTP Request' });
		expect(
			(uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as { guardrails?: unknown })
				.guardrails,
		).toBeUndefined();
	});

	it('withholds the guardrail review context while the human-review module is off', () => {
		const { uiStore, actions } = setup();
		// The gate computed has no reactive deps while the action is mocked,
		// so the stub must be in place before the first read.
		vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(false);

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY]
			.data as unknown as ToolsModalData & {
			guardrails?: { getApprovalContext?: () => unknown };
		};
		// With the module off, the add-reviewer flow must not offer a context:
		// entries the Human-review panel cannot manage must not be created.
		expect(modalData.guardrails?.getApprovalContext?.()).toBeUndefined();
	});

	it('provides the guardrail review context while the human-review module is on', () => {
		const { uiStore, actions } = setup();
		vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(true);

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY]
			.data as unknown as ToolsModalData & {
			guardrails?: { getApprovalContext?: () => unknown };
		};
		expect(modalData.guardrails?.getApprovalContext?.()).toMatchObject({
			agentId: 'inline:node-1',
		});
	});

	it('drops a late guardrail update when the host identity changed', () => {
		const hostId = ref('inline:node-1');
		setActivePinia(createTestingPinia({ stubActions: false }));
		const uiStore = useUIStore();
		vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(true);
		const scheduleConfigUpdate = vi.fn();

		const actions = useAgentCapabilitiesActions({
			localConfig: ref<AgentJsonConfig | null>(makeConfig()),
			agent: ref<AgentResource | null>(null),
			projectId: computed(() => 'project-1'),
			agentId: computed(() => hostId.value),
			connectedTriggers: ref([]),
			scheduleConfigUpdate,
			scheduleSkillSave: vi.fn(),
		});

		actions.onOpenAddToolModal();
		hostId.value = 'inline:node-2';

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY]
			.data as unknown as ToolsModalData & {
			guardrails?: { onUpdateGuardrails: (tools: unknown[]) => void };
		};
		modalData.guardrails?.onUpdateGuardrails([]);

		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
	});

	it('wires tool guardrails into the edit-tool modal for a node tool', () => {
		const { uiStore, actions, localConfig } = setup();
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as AgentJsonToolConfig;
		localConfig.value = makeConfig({ tools: [nodeTool] });

		actions.onOpenToolFromList({ kind: 'tool', toolType: 'node', id: 'HTTP Request' });

		const data = uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as {
			guardrails?: unknown;
		};
		expect(data.guardrails).toBeDefined();
	});

	it('locks the guardrails wiring when the user has no write access', () => {
		const { uiStore, actions, localConfig } = setup({ canEditAgent: ref(false) });
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as AgentJsonToolConfig;
		localConfig.value = makeConfig({ tools: [nodeTool] });

		actions.onOpenToolFromList({ kind: 'tool', toolType: 'node', id: 'HTTP Request' });

		const data = uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as {
			guardrails?: { disabled?: () => boolean };
		};
		expect(data.guardrails?.disabled?.()).toBe(true);
	});

	it('keeps the guardrail lock live and drops the write when access is lost mid-modal', () => {
		const canEditAgent = ref(true);
		const { uiStore, actions, localConfig, scheduleConfigUpdate } = setup({ canEditAgent });
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as AgentJsonToolConfig;
		localConfig.value = makeConfig({ tools: [nodeTool] });

		actions.onOpenToolFromList({ kind: 'tool', toolType: 'node', id: 'HTTP Request' });

		const data = uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as {
			guardrails?: { disabled?: () => boolean; onUpdateGuardrails: (tools: never[]) => void };
		};
		// Writable when the modal opens: the section stays enabled and a write goes through.
		expect(data.guardrails?.disabled?.()).toBe(false);
		data.guardrails?.onUpdateGuardrails([]);
		expect(scheduleConfigUpdate).toHaveBeenCalledTimes(1);

		// A lock, archive, or in-flight write that starts after the modal opened
		// locks the chips and stops the save, not only the UI.
		scheduleConfigUpdate.mockClear();
		canEditAgent.value = false;
		expect(data.guardrails?.disabled?.()).toBe(true);
		data.guardrails?.onUpdateGuardrails([]);
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
	});

	it('gives inline agents no guardrails wiring: their config carries no guardrails', () => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		const uiStore = useUIStore();
		vi.spyOn(useSettingsStore(), 'isAgentModuleActive').mockReturnValue(true);

		const actions = useAgentCapabilitiesActions({
			localConfig: ref<AgentJsonConfig | null>(makeConfig()),
			agent: ref<AgentResource | null>(null),
			projectId: computed(() => 'project-1'),
			agentId: computed(() => 'inline:node-1'),
			connectedTriggers: ref([]),
			scheduleConfigUpdate: vi.fn(),
			scheduleSkillSave: vi.fn(),
			// The inline seam: its presence marks the host as an inline agent.
			localSkills: {
				bodies: computed(() => ({})),
				createSkill: vi.fn(),
				updateSkill: vi.fn(),
			},
		});

		actions.onOpenAddToolModal();

		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as {
			guardrails?: unknown;
		};
		expect(modalData.guardrails).toBeUndefined();
	});

	it('follows a node-tool rename from the edit-tool modal into its guardrail refs', () => {
		const { uiStore, actions, scheduleConfigUpdate, localConfig } = setup();
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as Extract<AgentJsonToolRef, { type: 'node' }>;
		localConfig.value = makeConfig({
			tools: [nodeTool],
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							keywords: ['secret'],
							tools: [{ type: 'node', name: 'HTTP Request' }],
						},
					],
				},
			},
		});

		actions.onOpenToolFromList({ kind: 'tool', toolType: 'node', id: 'HTTP Request' });
		const modalData = uiStore.modalsById[AGENT_TOOL_CONFIG_MODAL_KEY].data as unknown as {
			onConfirm: (tool: AgentJsonToolRef) => void;
		};
		modalData.onConfirm({ ...nodeTool, name: 'Fetch data' });

		const renameCall = scheduleConfigUpdate.mock.calls.find(
			([update]) => 'config' in (update as object),
		);
		expect(renameCall?.[0]).toEqual({
			config: {
				guardrails: {
					tools: [
						expect.objectContaining({ id: 'g1', tools: [{ type: 'node', name: 'Fetch data' }] }),
					],
				},
			},
		});
	});

	it('follows a node-tool rename from the tools-modal confirm into its guardrail refs', () => {
		const { uiStore, actions, scheduleConfigUpdate, localConfig } = setup();
		const nodeTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as Extract<AgentJsonToolRef, { type: 'node' }>;
		localConfig.value = makeConfig({
			tools: [nodeTool],
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							keywords: ['secret'],
							tools: [{ type: 'node', name: 'HTTP Request' }],
						},
					],
				},
			},
		});

		actions.onOpenAddToolModal();
		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		const updated = {
			...nodeTool,
			name: 'Fetch data',
			node: { ...nodeTool.node, nodeParameters: { url: 'https://example.com/updated' } },
		};
		modalData.onConfirm({
			tools: [updated],
			renamedTool: { from: nodeTool.name, to: updated.name },
		});

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			tools: [updated],
		});
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			config: {
				guardrails: {
					tools: [
						expect.objectContaining({ id: 'g1', tools: [{ type: 'node', name: 'Fetch data' }] }),
					],
				},
			},
		});
	});

	it('does not retarget guardrails when the tools-modal confirm removes a leading node tool', () => {
		const { uiStore, actions, scheduleConfigUpdate, localConfig } = setup();
		const httpRequestTool = {
			type: 'node',
			name: 'HTTP Request',
			node: {
				nodeType: 'n8n-nodes-base.httpRequest',
				nodeTypeVersion: 4.2,
				nodeParameters: { url: 'https://api.example.com' },
			},
		} as Extract<AgentJsonToolRef, { type: 'node' }>;
		const slackTool = {
			type: 'node',
			name: 'Slack',
			node: {
				nodeType: 'n8n-nodes-base.slack',
				nodeTypeVersion: 2.1,
				nodeParameters: { channel: '#alerts' },
			},
		} as Extract<AgentJsonToolRef, { type: 'node' }>;
		localConfig.value = makeConfig({
			tools: [httpRequestTool, slackTool],
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							keywords: ['secret'],
							tools: [{ type: 'node', name: 'HTTP Request' }],
						},
					],
				},
			},
		});

		actions.onOpenAddToolModal();
		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		// Removing the first tool shifts Slack into its slot; that is not a rename.
		modalData.onConfirm({ tools: [slackTool] });

		expect(scheduleConfigUpdate).toHaveBeenCalledTimes(1);
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ tools: [slackTool] });
		expect(scheduleConfigUpdate.mock.calls.some(([update]) => 'config' in (update as object))).toBe(
			false,
		);
	});

	it('does not retarget guardrails when the confirm removes one of two identical node tools', () => {
		const { uiStore, actions, scheduleConfigUpdate, localConfig } = setup();
		const node = {
			nodeType: 'n8n-nodes-base.slack',
			nodeTypeVersion: 2.1,
			nodeParameters: { channel: '#alerts' },
		};
		const firstSlack = { type: 'node', name: 'Slack', node } as Extract<
			AgentJsonToolRef,
			{ type: 'node' }
		>;
		const secondSlack = { type: 'node', name: 'Slack (2)', node } as Extract<
			AgentJsonToolRef,
			{ type: 'node' }
		>;
		localConfig.value = makeConfig({
			tools: [firstSlack, secondSlack],
			config: {
				guardrails: {
					tools: [
						{
							kind: 'keywords',
							id: 'g1',
							stage: 'before',
							keywords: ['secret'],
							tools: [{ type: 'node', name: 'Slack' }],
						},
					],
				},
			},
		});

		actions.onOpenAddToolModal();
		const modalData = uiStore.modalsById[AGENT_TOOLS_MODAL_KEY].data as unknown as ToolsModalData;
		// The two tools share node type and parameters; the shift after the
		// removal must not read as a rename of Slack to Slack (2).
		modalData.onConfirm({ tools: [secondSlack] });

		expect(scheduleConfigUpdate).toHaveBeenCalledTimes(1);
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ tools: [secondSlack] });
		expect(scheduleConfigUpdate.mock.calls.some(([update]) => 'config' in (update as object))).toBe(
			false,
		);
	});
});

type SkillModalData = {
	skillId?: string;
	skill?: AgentSkill;
	existingSkillNames?: string[];
	skillRefsEnabled?: boolean;
	outdated?: boolean;
	onUseLatestVersion?: (skillId: string) => void;
	agentVersions?: { draft: number; published: number | null; pinned: boolean; latest: number };
	onUseVersion?: (skillId: string, version: SkillVersionDetail) => void;
	getAttachedSkills?: () => Array<{ id: string; name: string }>;
	canCreateInstanceSkills?: boolean;
	getDefaultName?: (availableTo: string) => Promise<string>;
	onConfirm: (payload: {
		id?: string;
		skill: AgentSkill;
		availableTo?: 'project' | 'instance';
		method?: 'manual' | 'upload';
		telemetry?: SkillTelemetryContext;
		baseSkillHash?: string;
	}) => unknown;
	onAttach?: (skill: SkillListItem) => Promise<void>;
	onRemove?: (skillId: string) => void;
	onMove?: (destination: string) => Promise<unknown>;
};

describe('useAgentCapabilitiesActions — localSkills host seam', () => {
	const triage: AgentSkill = {
		name: 'Triage',
		description: 'Triage incoming requests',
		instructions: 'Categorize the request and route it.',
	};

	function setupLocal(
		options: {
			hostId?: ReturnType<typeof ref<string>>;
			skillRefs?: AgentJsonConfig['skills'];
			bodies?: Record<string, AgentSkill>;
			tools?: AgentJsonConfig['tools'];
			mcpServers?: AgentJsonConfig['mcpServers'];
		} = {},
	) {
		setActivePinia(createTestingPinia({ stubActions: false }));
		const uiStore = useUIStore();
		const hostId = options.hostId ?? ref('inline:node-1');

		const localConfig = ref<AgentJsonConfig | null>(
			makeConfig({
				skills: options.skillRefs ?? [{ type: 'skill', id: 'skill_triage' }],
				...(options.tools ? { tools: options.tools } : {}),
				...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
			}),
		);
		const scheduleConfigUpdate = vi.fn();
		const createSkill = vi.fn();
		const updateSkill = vi.fn();

		const actions = useAgentCapabilitiesActions({
			localConfig,
			agent: ref<AgentResource | null>(null),
			projectId: computed(() => 'project-1'),
			agentId: computed(() => hostId.value ?? ''),
			connectedTriggers: ref([]),
			scheduleConfigUpdate,
			scheduleSkillSave: vi.fn(),
			localSkills: {
				bodies: computed(() => options.bodies ?? { skill_triage: triage }),
				createSkill,
				updateSkill,
			},
		});

		return { uiStore, actions, scheduleConfigUpdate, createSkill, updateSkill, hostId };
	}

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('waits for the unsaved agent to be persisted before opening the skill modal', async () => {
		let releasePersist: () => void = () => {};
		const persisted = new Promise<void>((resolve) => {
			releasePersist = resolve;
		});
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions } = setup({ ensureAgentPersisted: async () => await persisted });

		void actions.onOpenAddSkillModal();
		await flushPromises();

		// The agent does not exist yet, so the skill endpoints would 404.
		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.data).toBeUndefined();

		releasePersist();
		await flushPromises();

		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();

		expect(createAgentSkill).toHaveBeenCalled();
	});

	it('records the created skill hash so a follow-up edit is checked against it', async () => {
		const agent = ref<AgentResource | null>({
			id: 'inline:node-1',
			skills: {},
			skillHashes: {},
		} as unknown as AgentResource);
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions } = setup({ agent });

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();

		expect(agent.value?.skillHashes).toEqual({ skill_new: 'hash-new' });
	});

	it('flushes pending edits and refreshes the config before applying a created skill ref', async () => {
		const agent = ref<AgentResource | null>({
			id: 'inline:node-1',
			skills: {},
			skillHashes: {},
		} as unknown as AgentResource);
		const beforeAgentMutation = vi.fn().mockResolvedValue(undefined);
		const refreshAgentAfterMutation = vi.fn().mockResolvedValue(true);
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions, localConfig, scheduleConfigUpdate } = setup({
			agent,
			beforeAgentMutation,
			refreshAgentAfterMutation,
		});

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();

		expect(beforeAgentMutation).toHaveBeenCalledOnce();
		expect(beforeAgentMutation.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(createAgentSkill).mock.invocationCallOrder[0],
		);
		expect(refreshAgentAfterMutation).toHaveBeenCalledWith('project-1', 'inline:node-1');
		expect(localConfig.value?.skills).toEqual([{ type: 'skill', id: 'skill_new' }]);
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
		expect(showMessageSpy).not.toHaveBeenCalled();
	});

	it('does not apply a created skill ref after the active agent changes during refresh', async () => {
		let releaseRefresh: (refreshed: boolean) => void = () => {};
		const refresh = new Promise<boolean>((resolve) => {
			releaseRefresh = resolve;
		});
		const agentId = ref('inline:node-1');
		const agent = ref<AgentResource | null>({
			id: 'inline:node-1',
			skills: {},
			skillHashes: {},
		} as unknown as AgentResource);
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions, localConfig } = setup({
			agent,
			agentId,
			refreshAgentAfterMutation: async () => await refresh,
		});

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();
		agentId.value = 'inline:node-2';
		agent.value = { id: 'inline:node-2', skills: {} } as unknown as AgentResource;
		localConfig.value = makeConfig();
		releaseRefresh(true);
		await flushPromises();

		expect(localConfig.value.skills).toBeUndefined();
		expect(agent.value.skills).toEqual({});
	});

	it('does not apply a created skill ref after the active project changes during refresh', async () => {
		let releaseRefresh: (refreshed: boolean) => void = () => {};
		const refresh = new Promise<boolean>((resolve) => {
			releaseRefresh = resolve;
		});
		const projectId = ref('project-1');
		const agent = ref<AgentResource | null>({
			id: 'inline:node-1',
			skills: {},
			skillHashes: {},
		} as unknown as AgentResource);
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions, localConfig } = setup({
			agent,
			projectId,
			refreshAgentAfterMutation: async () => await refresh,
		});

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();
		projectId.value = 'project-2';
		agent.value = { id: 'inline:node-1', skills: {} } as unknown as AgentResource;
		localConfig.value = makeConfig();
		releaseRefresh(true);
		await flushPromises();

		expect(localConfig.value.skills).toBeUndefined();
		expect(agent.value.skills).toEqual({});
	});

	it('reports a refresh failure without applying a created skill ref to stale config', async () => {
		const agent = ref<AgentResource | null>({
			id: 'inline:node-1',
			skills: {},
			skillHashes: {},
		} as unknown as AgentResource);
		const refreshError = new Error('refresh failed');
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: { ...triage, name: 'New Skill' },
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { uiStore, actions, localConfig } = setup({
			agent,
			refreshAgentAfterMutation: async () => await Promise.reject(refreshError),
		});

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });
		await flushPromises();

		expect(showErrorSpy).toHaveBeenCalledWith(refreshError, 'agents.builder.loadError');
		expect(localConfig.value?.skills).toBeUndefined();
	});

	it('does not open the skill modal when persisting the agent fails', async () => {
		const { uiStore, actions } = setup({
			ensureAgentPersisted: async () => await Promise.reject(new Error('create failed')),
		});

		void actions.onOpenAddSkillModal();
		await flushPromises();

		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.data).toBeUndefined();
		expect(createAgentSkill).not.toHaveBeenCalled();
	});

	it('joins applied skills against the seam bodies instead of the agent entity', () => {
		const { actions } = setupLocal();

		expect(actions.appliedSkills.value).toEqual([{ id: 'skill_triage', skill: triage }]);
	});

	it('routes an add-skill confirm to createSkill without a REST call', async () => {
		const { uiStore, actions, createSkill } = setupLocal();

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: 'New Skill' } });

		expect(createSkill).toHaveBeenCalledWith(expect.objectContaining({ name: 'New Skill' }));
		expect(createAgentSkill).not.toHaveBeenCalled();
	});

	it('rejects an add whose name duplicates an applied skill (case-insensitive, trimmed)', async () => {
		const { uiStore, actions, createSkill } = setupLocal();

		await actions.onOpenAddSkillModal();
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ skill: { ...triage, name: ' TRIAGE ' } });

		expect(createSkill).not.toHaveBeenCalled();
		expect(showMessageSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'error',
				title: 'agents.builder.skills.duplicateName.error',
			}),
		);
	});

	it("rejects an edit that takes another applied skill's name", () => {
		const { uiStore, actions, updateSkill } = setupLocal({
			skillRefs: [
				{ type: 'skill', id: 'skill_triage' },
				{ type: 'skill', id: 'skill_escalate' },
			],
			bodies: { skill_triage: triage, skill_escalate: { ...triage, name: 'Escalate' } },
		});

		actions.onOpenSkillFromList('skill_escalate');
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ id: 'skill_escalate', skill: { ...triage, name: 'triage' } });

		expect(updateSkill).not.toHaveBeenCalled();
		expect(showMessageSpy).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'error',
				title: 'agents.builder.skills.duplicateName.error',
			}),
		);
	});

	it('passes applied skill names into the modal, excluding the edited skill', async () => {
		const { uiStore, actions } = setupLocal({
			skillRefs: [
				{ type: 'skill', id: 'skill_triage' },
				{ type: 'skill', id: 'skill_escalate' },
			],
			bodies: { skill_triage: triage, skill_escalate: { ...triage, name: 'Escalate' } },
		});

		await actions.onOpenAddSkillModal();
		const addData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(addData.existingSkillNames).toEqual(['Triage', 'Escalate']);

		actions.onOpenSkillFromList('skill_escalate');
		const editData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(editData.existingSkillNames).toEqual(['Triage']);
	});

	it("allows an edit that keeps the skill's own name", () => {
		const { uiStore, actions, updateSkill } = setupLocal();

		actions.onOpenSkillFromList('skill_triage');
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ id: 'skill_triage', skill: { ...triage, description: 'Updated' } });

		expect(updateSkill).toHaveBeenCalledWith(
			'skill_triage',
			expect.objectContaining({ description: 'Updated' }),
		);
	});

	it('routes an edit confirm to updateSkill', () => {
		const { uiStore, actions, updateSkill } = setupLocal();

		actions.onOpenSkillFromList('skill_triage');
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onConfirm({ id: 'skill_triage', skill: { ...triage, name: 'Renamed' } });

		expect(updateSkill).toHaveBeenCalledWith(
			'skill_triage',
			expect.objectContaining({ name: 'Renamed' }),
		);
	});

	it('drops a late skill confirm when the host identity changed', async () => {
		const hostId = ref('inline:node-1');
		const { uiStore, actions, createSkill, updateSkill } = setupLocal({ hostId });

		await actions.onOpenAddSkillModal();
		hostId.value = 'inline:node-2';
		const addData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		addData.onConfirm({ skill: triage });
		expect(createSkill).not.toHaveBeenCalled();

		hostId.value = 'inline:node-1';
		actions.onOpenSkillFromList('skill_triage');
		hostId.value = 'inline:node-2';
		const editData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		editData.onConfirm({ id: 'skill_triage', skill: triage });
		expect(updateSkill).not.toHaveBeenCalled();
	});

	it("removes a skill by dropping only the ref — body pruning is the host funnel's job", () => {
		const { actions, scheduleConfigUpdate } = setupLocal();

		actions.onRemoveSkill('skill_triage');

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ skills: [] });
	});

	it('drops a late remove from the skill modal when the host identity changed', () => {
		const hostId = ref('inline:node-1');
		const { uiStore, actions, scheduleConfigUpdate } = setupLocal({ hostId });

		actions.onOpenSkillFromList('skill_triage');
		hostId.value = 'inline:node-2';
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		modalData.onRemove?.('skill_triage');
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();

		hostId.value = 'inline:node-1';
		modalData.onRemove?.('skill_triage');
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ skills: [] });
	});

	it('skips malformed skill refs and resolves bodies by own key only', () => {
		const { actions } = setupLocal({
			skillRefs: [
				null,
				{ type: 'skill', id: 42 },
				{ type: 'skill', id: 'constructor' },
			] as unknown as AgentJsonConfig['skills'],
			bodies: {},
		});

		expect(actions.appliedSkills.value).toEqual([
			{ id: 'constructor', skill: { name: 'constructor', description: '', instructions: '' } },
		]);
	});

	it('treats a non-array skills value as no applied skills', () => {
		const { actions } = setupLocal({
			skillRefs: {} as unknown as AgentJsonConfig['skills'],
		});

		expect(actions.appliedSkills.value).toEqual([]);
	});
});

describe('useAgentCapabilitiesActions — skill refs', () => {
	const supportTone: AgentSkill = {
		name: 'Support tone',
		description: 'Use for support replies',
		instructions: 'Be kind.',
	};
	const sqlHelper: AgentSkill = {
		name: 'SQL helper',
		description: 'Use for SQL questions',
		instructions: 'Write SQL.',
	};

	function makeDetail(id: string, skill: AgentSkill): SkillDetail {
		return {
			id,
			name: skill.name,
			description: skill.description,
			scope: 'instance',
			projectId: null,
			projectName: null,
			projectType: null,
			source: 'ui',
			createdBy: null,
			latestVersion: 1,
			availableToAssistant: false,
			usedByAgents: 0,
			availableToMCP: false,
			canEdit: false,
			canDelete: false,
			canStopSyncing: false,
			syncState: null,
			sourceId: null,
			createdAt: '2026-10-01T00:00:00.000Z',
			updatedAt: '2026-10-01T00:00:00.000Z',
			skill,
			skillHash: `hash-${id}`,
			usedBy: { drafts: [], pins: [], hiddenAgents: 0 },
			syncedFrom: null,
		};
	}

	async function setupHub({
		flushConfigSave,
		beforeAgentMutation,
		refreshAgentAfterMutation,
	}: {
		flushConfigSave?: () => Promise<AutosaveResult>;
		beforeAgentMutation?: () => Promise<void>;
		refreshAgentAfterMutation?: (projectId: string, agentId: string) => Promise<boolean>;
	} = {}) {
		const agent = ref<AgentResource | null>({
			id: 'agent-1',
			skills: { tone: supportTone },
			skillHashes: { tone: 'hash-tone' },
		} as unknown as AgentResource);
		const result = setup({
			agent,
			agentId: ref('agent-1'),
			flushConfigSave,
			beforeAgentMutation,
			refreshAgentAfterMutation,
		});
		result.localConfig.value = makeConfig({ skills: [{ type: 'skill', id: 'tone' }] });
		await result.actions.onOpenAddSkillModal();
		const modalData = result.uiStore.modalsById[AGENT_SKILL_MODAL_KEY]
			.data as unknown as SkillModalData;
		return { ...result, agent, modalData };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		hasScopeSpy.mockReturnValue(false);
	});

	it('saves a new agent before it opens the picker', async () => {
		let releasePersist: () => void = () => {};
		const persisted = new Promise<void>((resolve) => {
			releasePersist = resolve;
		});
		const { uiStore, actions } = setup({ ensureAgentPersisted: async () => await persisted });

		void actions.onOpenAddSkillModal();
		await flushPromises();
		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.open).toBeFalsy();

		releasePersist();
		await flushPromises();
		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY].open).toBe(true);
	});

	it('reports a failed agent save and keeps the picker closed', async () => {
		const error = new Error('create failed');
		const { uiStore, actions } = setup({
			ensureAgentPersisted: async () => await Promise.reject(error),
		});

		await actions.onOpenAddSkillModal();

		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.open).toBeFalsy();
		expect(showErrorSpy).toHaveBeenCalledWith(error, 'agents.builder.skills.picker.loadError');
	});

	it('opens the add modal with the picker data', async () => {
		hasScopeSpy.mockReturnValue(true);
		const { modalData } = await setupHub();

		expect(modalData.skillRefsEnabled).toBe(true);
		expect(modalData.getAttachedSkills?.()).toEqual([{ id: 'tone', name: supportTone.name }]);
		expect(modalData.canCreateInstanceSkills).toBe(true);
		expect(hasScopeSpy).toHaveBeenCalledWith('skill:create');
	});

	it.each([
		['project', { scope: 'project', projectId: 'project-1' }],
		['instance', { scope: 'instance' }],
	])(
		'asks the server for a default name where "available to" %s puts the skill',
		async (availableTo, target) => {
			vi.mocked(getNewSkillName).mockResolvedValue('New skill 3');
			const { modalData } = await setupHub();

			await expect(modalData.getDefaultName?.(availableTo)).resolves.toBe('New skill 3');
			expect(getNewSkillName).toHaveBeenCalledWith(expect.anything(), {
				...target,
				name: 'agents.builder.skills.defaultName',
			});
		},
	);

	describe('move from the editor', () => {
		async function openSaved() {
			const result = await setupHub();
			result.actions.onOpenSkillFromList('tone');
			const data = result.uiStore.modalsById[AGENT_SKILL_MODAL_KEY]
				.data as unknown as SkillModalData;
			return { ...result, data };
		}

		it('changes only the target, without the skill content', async () => {
			vi.mocked(updateAgentSkill).mockResolvedValue({} as never);
			const { data } = await openSaved();

			await expect(data.onMove?.('instance')).resolves.toEqual({ moved: true });
			expect(updateAgentSkill).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'agent-1',
				'tone',
				{},
				undefined,
				'instance',
			);
		});

		it('gives the reason when the destination already has the name', async () => {
			vi.mocked(updateAgentSkill).mockRejectedValue(
				new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
			);
			const { data } = await openSaved();

			await expect(data.onMove?.('instance')).resolves.toEqual({
				moved: false,
				reason: 'settings.context.skills.moveSkill.nameTaken',
			});
			expect(showErrorSpy).not.toHaveBeenCalled();
		});

		it('reports another failure and does not move', async () => {
			const error = new Error('boom');
			vi.mocked(updateAgentSkill).mockRejectedValue(error);
			const { data } = await openSaved();

			await expect(data.onMove?.('project')).resolves.toEqual({ moved: false });
			expect(showErrorSpy).toHaveBeenCalledWith(error, 'agents.builder.skills.move.error');
		});
	});

	it('keeps the modal open with the error on the name when the name is taken', async () => {
		vi.mocked(createAgentSkill).mockRejectedValue(
			new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
		);
		const { modalData } = await setupHub();

		const result = await modalData.onConfirm({ skill: sqlHelper, availableTo: 'project' });

		expect(result).toEqual({
			saved: false,
			nameError: 'settings.context.skills.error.nameTaken',
		});
		expect(showErrorSpy).not.toHaveBeenCalled();
	});

	it('returns the created skill id to the modal', async () => {
		vi.mocked(createAgentSkill).mockResolvedValue({
			id: 'skill_new',
			skill: sqlHelper,
			skillHash: 'hash-new',
			versionId: 'v2',
		});
		const { modalData } = await setupHub();

		const result = await modalData.onConfirm({ skill: sqlHelper, availableTo: 'project' });

		expect(result).toEqual({ saved: true, skillId: 'skill_new' });
	});

	it.each(['latest', 'pinned', 'unattached'] as const)(
		'saves a shared skill and updates only drafts that follow it (%s)',
		async (attachment) => {
			const events: string[] = [];
			const updated = { ...sqlHelper, instructions: 'Write safer SQL.' };
			const beforeAgentMutation = vi.fn(async () => {
				events.push('flush');
			});
			vi.mocked(saveSkill).mockImplementation(async () => {
				events.push('save');
				return {
					id: 'sql',
					versionId: 'skill-version-2',
					version: 2,
					created: true,
					skill: updated,
					skillHash: 'hash-new',
				};
			});
			const refreshAgentAfterMutation = vi.fn(async () => {
				events.push('refresh');
				return true;
			});
			const { modalData, agent, localConfig, actions } = await setupHub({
				beforeAgentMutation,
				refreshAgentAfterMutation,
			});

			if (attachment !== 'unattached') {
				localConfig.value = makeConfig({
					skills: [
						{
							type: 'skill',
							id: 'sql',
							...(attachment === 'pinned' ? { versionId: 'v1' } : {}),
						},
					],
				});
				if (!agent.value) throw new Error('Expected an agent');
				agent.value.skills = { sql: sqlHelper };
				agent.value.skillHashes = { sql: 'hash-old' };
			}
			const result = await modalData.onConfirm({
				id: 'sql',
				skill: updated,
				baseSkillHash: 'hash-old',
			});

			expect(events).toEqual(['flush', 'save', 'refresh']);
			expect(saveSkill).toHaveBeenCalledWith(expect.anything(), 'sql', {
				...updated,
				references: [],
				baseSkillHash: 'hash-old',
			});
			expect(result).toEqual({ saved: true, skillId: 'sql', skillHash: 'hash-new' });
			if (attachment === 'unattached') {
				expect(agent.value?.skills.sql).toBeUndefined();
				expect(actions.appliedSkills.value).toEqual([{ id: 'tone', skill: supportTone }]);
			} else if (attachment === 'pinned') {
				expect(actions.appliedSkills.value).toEqual([{ id: 'sql', skill: sqlHelper }]);
				expect(agent.value?.skillHashes?.sql).toBe('hash-old');
			} else {
				expect(actions.appliedSkills.value).toEqual([{ id: 'sql', skill: updated }]);
				expect(agent.value?.skillHashes?.sql).toBe('hash-new');
			}
			expect(createAgentSkill).not.toHaveBeenCalled();
		},
	);

	it('does not save or refresh a preview when flushing agent edits fails', async () => {
		const updated = { ...sqlHelper, instructions: 'Write safer SQL.' };
		const beforeAgentMutation = vi.fn().mockRejectedValue(new Error('flush failed'));
		const refreshAgentAfterMutation = vi.fn().mockResolvedValue(true);
		vi.mocked(saveSkill).mockResolvedValue({
			id: 'sql',
			versionId: 'skill-version-2',
			version: 2,
			created: true,
			skill: updated,
			skillHash: 'hash-new',
		});
		const { modalData, agent } = await setupHub({
			beforeAgentMutation,
			refreshAgentAfterMutation,
		});

		const result = await modalData.onConfirm({
			id: 'sql',
			skill: updated,
			baseSkillHash: 'hash-old',
		});

		expect(result).toEqual({ saved: false });
		expect(saveSkill).not.toHaveBeenCalled();
		expect(refreshAgentAfterMutation).not.toHaveBeenCalled();
		expect(agent.value?.skills.sql).toBeUndefined();
		expect(showErrorSpy).not.toHaveBeenCalled();
		expect(showMessageSpy).not.toHaveBeenCalled();
	});

	it('drops a preview save when the agent changes during the flush', async () => {
		let releaseFlush: () => void = () => {};
		const flushing = new Promise<void>((resolve) => {
			releaseFlush = resolve;
		});
		const beforeAgentMutation = vi.fn(async () => await flushing);
		const refreshAgentAfterMutation = vi.fn().mockResolvedValue(true);
		const updated = { ...sqlHelper, instructions: 'Write safer SQL.' };
		vi.mocked(saveSkill).mockResolvedValue({
			id: 'sql',
			versionId: 'skill-version-2',
			version: 2,
			created: true,
			skill: updated,
			skillHash: 'hash-new',
		});
		const { modalData, agentId } = await setupHub({
			beforeAgentMutation,
			refreshAgentAfterMutation,
		});

		const confirming = Promise.resolve(
			modalData.onConfirm({ id: 'sql', skill: updated, baseSkillHash: 'hash-old' }),
		);
		await flushPromises();
		agentId.value = 'agent-2';
		releaseFlush();

		await expect(confirming).resolves.toBeUndefined();
		expect(saveSkill).not.toHaveBeenCalled();
		expect(refreshAgentAfterMutation).not.toHaveBeenCalled();
	});

	it('keeps the modal open and reports any other failed create', async () => {
		const error = new Error('Network down');
		vi.mocked(createAgentSkill).mockRejectedValue(error);
		const { modalData } = await setupHub();

		const result = await modalData.onConfirm({ skill: sqlHelper, availableTo: 'project' });

		expect(result).toEqual({ saved: false });
		expect(showErrorSpy).toHaveBeenCalledWith(error, 'agents.builder.skills.create.error');
	});

	it('attaches a skill as a ref through the config save, without a copy', async () => {
		vi.mocked(getSkillDetail).mockResolvedValue(makeDetail('sql', sqlHelper));
		const { modalData, scheduleConfigUpdate, agent } = await setupHub();

		await modalData.onAttach?.({ id: 'sql', name: 'SQL helper' } as SkillListItem);
		await flushPromises();

		expect(getSkillDetail).toHaveBeenCalledWith(expect.anything(), 'sql');
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			skills: [
				{ type: 'skill', id: 'tone' },
				{ type: 'skill', id: 'sql' },
			],
		});
		expect(agent.value?.skills.sql).toEqual(sqlHelper);
		expect(agent.value?.skillHashes?.sql).toBe('hash-sql');
		expect(createAgentSkill).not.toHaveBeenCalled();
	});

	it('undoes an attach when the config save fails', async () => {
		vi.mocked(getSkillDetail).mockResolvedValue(makeDetail('sql', sqlHelper));
		const { modalData, scheduleConfigUpdate, agent } = await setupHub({
			flushConfigSave: async () => await Promise.reject(new Error('refused')),
		});

		await modalData.onAttach?.({ id: 'sql', name: 'SQL helper' } as SkillListItem);
		await flushPromises();

		expect(scheduleConfigUpdate).toHaveBeenLastCalledWith({
			skills: [{ type: 'skill', id: 'tone' }],
		});
		expect(agent.value?.skills.sql).toBeUndefined();
		expect(agent.value?.skillHashes?.sql).toBeUndefined();
		expect(agent.value?.skills.tone).toEqual(supportTone);
	});

	it('keeps the attachment and pin from the server after an attach conflict', async () => {
		const flushConfigSave = vi.fn<() => Promise<AutosaveResult>>();
		const { modalData, scheduleConfigUpdate, agent, localConfig } = await setupHub({
			flushConfigSave,
		});
		vi.mocked(getSkillDetail).mockResolvedValue(makeDetail('sql', sqlHelper));
		const pinned = { ...sqlHelper, instructions: 'Use the version saved by another editor.' };
		const serverConfig = makeConfig({
			skills: [{ type: 'skill', id: 'sql', versionId: 'remote-pin' }],
		});
		flushConfigSave.mockImplementationOnce(async () => {
			localConfig.value = serverConfig;
			if (!agent.value) throw new Error('Expected an agent');
			agent.value.skills = { sql: pinned };
			agent.value.skillHashes = { sql: 'remote-hash' };
			return 'stale' as const;
		});

		await modalData.onAttach?.(makeDetail('sql', sqlHelper));

		expect(agent.value?.skills.sql).toEqual(pinned);
		expect(agent.value?.skillHashes?.sql).toBe('remote-hash');
		expect(localConfig.value?.skills).toEqual(serverConfig.skills);
		expect(scheduleConfigUpdate).toHaveBeenCalledTimes(1);
	});

	it('keeps an attach when the config save succeeds', async () => {
		vi.mocked(getSkillDetail).mockResolvedValue(makeDetail('sql', sqlHelper));
		const { modalData, scheduleConfigUpdate, agent } = await setupHub({
			flushConfigSave: async () => await Promise.resolve(undefined),
		});

		await modalData.onAttach?.({ id: 'sql', name: 'SQL helper' } as SkillListItem);
		await flushPromises();

		expect(scheduleConfigUpdate).toHaveBeenCalledTimes(1);
		expect(agent.value?.skills.sql).toEqual(sqlHelper);
	});

	it('refuses to attach a skill whose name is hard to tell apart from an attached one', async () => {
		vi.mocked(getSkillDetail).mockResolvedValue(
			makeDetail('tone-2', { ...supportTone, name: 'support_tone' }),
		);
		const { modalData, scheduleConfigUpdate } = await setupHub();

		await modalData.onAttach?.({ id: 'tone-2', name: 'support_tone' } as SkillListItem);
		await flushPromises();

		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
		expect(showMessageSpy).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'agents.builder.skills.duplicateName.error' }),
		);
	});

	it('reports an attach failure and leaves the config alone', async () => {
		vi.mocked(getSkillDetail).mockRejectedValue(new Error('Not found'));
		const { modalData, scheduleConfigUpdate } = await setupHub();

		await modalData.onAttach?.({ id: 'sql', name: 'SQL helper' } as SkillListItem);
		await flushPromises();

		expect(showErrorSpy).toHaveBeenCalledWith(
			expect.any(Error),
			'agents.builder.skills.attach.error',
		);
		expect(scheduleConfigUpdate).not.toHaveBeenCalled();
	});

	it.each(['project', 'instance'] as const)(
		'creates a skill for the %s through the agent endpoint',
		async (availableTo) => {
			vi.mocked(createAgentSkill).mockResolvedValue({
				id: 'sql',
				skill: sqlHelper,
				skillHash: 'hash-sql',
				versionId: 'v2',
			});
			const { modalData } = await setupHub();

			const telemetry = {
				navigation_source: 'agent_picker' as const,
				flow_id: 'b23b6134-b7a7-4912-a635-6d38cbbe0ae8',
				add_entry_point: 'agent_picker' as const,
			};
			modalData.onConfirm({ skill: sqlHelper, availableTo, method: 'upload', telemetry });
			await flushPromises();

			expect(createAgentSkill).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'agent-1',
				sqlHelper,
				availableTo,
				'upload',
				telemetry,
			);
		},
	);

	it('detaches a skill by dropping its ref only', async () => {
		const { actions, scheduleConfigUpdate } = await setupHub();

		actions.onRemoveSkill('tone');

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ skills: [] });
	});

	it('detaches a skill from the picker preview by dropping its ref only', async () => {
		const { modalData, scheduleConfigUpdate } = await setupHub();

		modalData.onRemove?.('tone');

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ skills: [] });
	});

	it.each([true, false])(
		'reattaches the correct version after a shared edit (pinned %s)',
		async (pinned) => {
			const updated = { ...supportTone, instructions: 'Keep replies brief.' };
			vi.mocked(saveSkill).mockResolvedValue({
				id: 'tone',
				versionId: 'v2',
				version: 2,
				created: true,
				skill: updated,
				skillHash: 'hash-new',
			});
			const { actions, modalData, localConfig, agent, scheduleConfigUpdate } = await setupHub();
			scheduleConfigUpdate.mockImplementation((updates: Partial<AgentJsonConfig>) => {
				if (localConfig.value) localConfig.value = { ...localConfig.value, ...updates };
			});
			localConfig.value = makeConfig({
				skills: [{ type: 'skill', id: 'tone', ...(pinned ? { versionId: 'v1' } : {}) }],
			});
			if (!agent.value) throw new Error('Expected an agent');
			agent.value.skillVersions = { tone: { draft: 1, published: 1, latest: 1, pinned } };

			actions.onRemoveSkill('tone');
			await modalData.onConfirm({ id: 'tone', skill: updated, baseSkillHash: 'hash-tone' });
			await modalData.onAttach?.({ id: 'tone', name: updated.name } as SkillListItem);

			expect(actions.appliedSkills.value).toEqual([
				{ id: 'tone', skill: pinned ? supportTone : updated },
			]);
			expect(agent.value.skillHashes?.tone).toBe(pinned ? 'hash-tone' : 'hash-new');
			expect(agent.value.outdatedSkillIds).toEqual(pinned ? ['tone'] : []);
			expect(agent.value.skillVersions?.tone).toEqual({
				draft: pinned ? 1 : 2,
				published: 1,
				latest: 2,
				pinned,
			});
		},
	);

	it.each(['rejected', 'skipped', 'stale', 'outdated'] as const)(
		'restores a detached skill with its pin on retry when the first save was %s',
		async (result) => {
			const before = { ...sqlHelper, name: 'Before' };
			const after = { ...sqlHelper, name: 'After' };
			const pinned = { ...supportTone, instructions: 'Use the pinned tone.' };
			const latest = { ...supportTone, instructions: 'Use the latest tone.' };
			const beforeRef = { type: 'skill' as const, id: 'before' };
			const pinnedRef = { type: 'skill' as const, id: 'tone', versionId: 'version-1' };
			const afterRef = { type: 'skill' as const, id: 'after' };
			const versions = { draft: 1, published: 2, latest: 3, pinned: true };
			const flushConfigSave = vi.fn<() => Promise<AutosaveResult>>().mockResolvedValue(undefined);
			const { actions, modalData, localConfig, agent, scheduleConfigUpdate } = await setupHub({
				flushConfigSave,
			});
			scheduleConfigUpdate.mockImplementation((updates: Partial<AgentJsonConfig>) => {
				if (localConfig.value) localConfig.value = { ...localConfig.value, ...updates };
			});
			localConfig.value = makeConfig({ skills: [beforeRef, pinnedRef, afterRef] });
			agent.value = {
				...agent.value,
				skills: { before, tone: pinned, after },
				skillHashes: { before: 'hash-before', tone: 'hash-pinned', after: 'hash-after' },
				outdatedSkillIds: ['tone'],
				skillVersions: { tone: versions },
			} as unknown as AgentResource;
			vi.mocked(getSkillDetail).mockResolvedValue({
				...makeDetail('tone', latest),
				skillHash: 'hash-latest',
			});

			actions.onRemoveSkill('tone');
			// The host can prune the detached body and its metadata after the ref update.
			agent.value = {
				...agent.value,
				skills: { before, after },
				skillHashes: { before: 'hash-before', after: 'hash-after' },
				outdatedSkillIds: [],
				skillVersions: {},
			} as unknown as AgentResource;

			flushConfigSave.mockImplementationOnce(async () => {
				if (result === 'rejected') throw new Error('refused');
				// A conflict reloads the server draft before the save returns.
				if (result === 'stale') localConfig.value = makeConfig({ skills: [beforeRef, afterRef] });
				return result;
			});
			await modalData.onAttach?.({ id: 'tone', name: pinned.name } as SkillListItem);
			expect(localConfig.value?.skills).toEqual([beforeRef, afterRef]);
			await modalData.onAttach?.({ id: 'tone', name: pinned.name } as SkillListItem);

			expect(getSkillDetail).not.toHaveBeenCalled();
			expect(flushConfigSave).toHaveBeenCalledTimes(2);
			expect(localConfig.value?.skills).toEqual([beforeRef, pinnedRef, afterRef]);
			expect(agent.value?.skills.tone).toEqual(pinned);
			expect(agent.value?.skillHashes?.tone).toBe('hash-pinned');
			expect(agent.value?.outdatedSkillIds).toEqual(['tone']);
			expect(agent.value?.skillVersions?.tone).toEqual(versions);
		},
	);

	it.each(['agentId', 'projectId'] as const)(
		'clears a detached skill snapshot when %s changes',
		async (changed) => {
			const pinned = { ...supportTone, instructions: 'Use the pinned tone.' };
			const latest = { ...supportTone, instructions: 'Use the latest tone.' };
			const { actions, localConfig, agent, agentId, projectId, scheduleConfigUpdate, uiStore } =
				await setupHub();
			scheduleConfigUpdate.mockImplementation((updates: Partial<AgentJsonConfig>) => {
				if (localConfig.value) localConfig.value = { ...localConfig.value, ...updates };
			});
			localConfig.value = makeConfig({
				skills: [{ type: 'skill', id: 'tone', versionId: 'version-1' }],
			});
			agent.value = {
				...agent.value,
				skills: { tone: pinned },
				skillHashes: { tone: 'hash-pinned' },
			} as unknown as AgentResource;
			actions.onRemoveSkill('tone');

			if (changed === 'agentId') agentId.value = 'agent-2';
			else projectId.value = 'project-2';
			agent.value = {
				...agent.value,
				id: changed === 'agentId' ? 'agent-2' : 'agent-1',
				skills: {},
				skillHashes: {},
			} as unknown as AgentResource;
			localConfig.value = makeConfig();
			vi.mocked(getSkillDetail).mockResolvedValue({
				...makeDetail('tone', latest),
				skillHash: 'hash-latest',
			});
			await actions.onOpenAddSkillModal();
			const newModal = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;

			await newModal.onAttach?.({ id: 'tone', name: latest.name } as SkillListItem);

			expect(getSkillDetail).toHaveBeenCalledOnce();
			expect(localConfig.value?.skills).toEqual([{ type: 'skill', id: 'tone' }]);
			expect(agent.value?.skills.tone).toEqual(latest);
			expect(agent.value?.skillHashes?.tone).toBe('hash-latest');
		},
	);

	it('provides the attachment callbacks when an attached skill editor opens', async () => {
		vi.mocked(getSkillDetail).mockResolvedValue(makeDetail('tone', supportTone));
		const { actions, uiStore, localConfig, scheduleConfigUpdate } = await setupHub();
		actions.onOpenSkillFromList('tone');
		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;

		expect(modalData.getAttachedSkills?.()).toEqual([{ id: 'tone', name: supportTone.name }]);
		localConfig.value = makeConfig({ skills: [] });
		await modalData.onAttach?.({ id: 'tone', name: supportTone.name } as SkillListItem);

		expect(getSkillDetail).toHaveBeenCalledWith(expect.anything(), 'tone');
		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			skills: [{ type: 'skill', id: 'tone' }],
		});
	});

	it('marks a skill on an older version when the edit modal opens', async () => {
		const { actions, uiStore, agent } = await setupHub();
		agent.value = { ...agent.value, outdatedSkillIds: ['tone'] } as unknown as AgentResource;

		actions.onOpenSkillFromList('tone');

		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(modalData.outdated).toBe(true);
	});

	it('unpins the skill and saves before it opens the latest version in the editor', async () => {
		const latest: AgentSkill = { ...supportTone, instructions: 'Be kind and brief.' };
		vi.mocked(getSkillDetail).mockResolvedValue({
			...makeDetail('tone', latest),
			skillHash: 'hash-latest',
		});
		const agent = ref<AgentResource | null>({
			id: 'agent-1',
			skills: { tone: supportTone },
			skillHashes: { tone: 'hash-tone' },
			outdatedSkillIds: ['tone'],
		} as unknown as AgentResource);
		const events: string[] = [];
		const beforeAgentMutation = vi.fn(async () => {
			events.push('flush');
		});
		const { actions, uiStore, localConfig, scheduleConfigUpdate } = setup({
			agent,
			agentId: ref('agent-1'),
			beforeAgentMutation,
		});
		scheduleConfigUpdate.mockImplementation(() => events.push('config'));
		localConfig.value = makeConfig({
			skills: [{ type: 'skill', id: 'tone', versionId: 'v1' }],
		});
		actions.onOpenSkillFromList('tone');
		const outdatedData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY]
			.data as unknown as SkillModalData;

		outdatedData.onUseLatestVersion?.('tone');
		await flushPromises();

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({ skills: [{ type: 'skill', id: 'tone' }] });
		expect(events).toEqual(['config', 'flush']);
		expect(agent.value?.skills.tone).toEqual(latest);
		expect(agent.value?.skillHashes?.tone).toBe('hash-latest');
		expect(agent.value?.outdatedSkillIds).toEqual([]);
		const editData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(editData.skill).toEqual(latest);
		expect(editData.outdated).toBe(false);
	});

	it('pins the draft to a saved version and reopens the editor on it', async () => {
		const older: AgentSkill = { ...supportTone, instructions: 'Be brief.' };
		const agent = ref<AgentResource | null>({
			id: 'agent-1',
			skills: { tone: supportTone },
			skillHashes: { tone: 'hash-tone' },
			skillVersions: { tone: { draft: 3, published: 2, latest: 3, pinned: false } },
		} as unknown as AgentResource);
		const { actions, uiStore, localConfig, scheduleConfigUpdate } = setup({
			agent,
			agentId: ref('agent-1'),
		});
		localConfig.value = makeConfig({ skills: [{ type: 'skill', id: 'tone' }] });
		actions.onOpenSkillFromList('tone');
		const data = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(data.agentVersions).toEqual({ draft: 3, published: 2, latest: 3, pinned: false });

		data.onUseVersion?.('tone', {
			id: 'version-1',
			version: 1,
			createdBy: null,
			createdAt: '2026-10-20T00:00:00.000Z',
			versionNote: null,
			skill: older,
		});
		await flushPromises();

		expect(scheduleConfigUpdate).toHaveBeenCalledWith({
			skills: [{ type: 'skill', id: 'tone', versionId: 'version-1' }],
		});
		expect(agent.value?.skills.tone).toEqual(older);
		expect(agent.value?.skillVersions?.tone).toEqual({
			draft: 1,
			published: 2,
			latest: 3,
			pinned: true,
		});
		const reopened = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(reopened.agentVersions?.pinned).toBe(true);
	});

	it('does not open the editor again when the user closed it during the save', async () => {
		const latest: AgentSkill = { ...supportTone, instructions: 'Be kind and brief.' };
		vi.mocked(getSkillDetail).mockResolvedValue({
			...makeDetail('tone', latest),
			skillHash: 'hash-latest',
		});
		let finishSave: (result: AutosaveResult) => void = () => {};
		const save = new Promise<AutosaveResult>((resolve) => {
			finishSave = resolve;
		});
		const agent = ref<AgentResource | null>({
			id: 'agent-1',
			skills: { tone: supportTone },
			skillHashes: { tone: 'hash-tone' },
			skillVersions: { tone: { draft: 1, published: 2, latest: 3, pinned: true } },
		} as unknown as AgentResource);
		const { actions, uiStore, localConfig } = setup({
			agent,
			agentId: ref('agent-1'),
			flushConfigSave: async () => await save,
		});
		localConfig.value = makeConfig({ skills: [{ type: 'skill', id: 'tone', versionId: 'v1' }] });
		actions.onOpenSkillFromList('tone');
		const data = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;

		data.onUseLatestVersion?.('tone');
		await flushPromises();
		uiStore.closeModal(AGENT_SKILL_MODAL_KEY);
		finishSave(undefined);
		await flushPromises();

		expect(agent.value?.skillVersions?.tone?.pinned).toBe(false);
		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.open).toBe(false);
		expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY]?.data).toBe(data);
	});

	describe('when the agent refuses the config save', () => {
		function setupPinned(
			outcome: AutosaveResult | Promise<AutosaveResult> = Promise.reject(new Error('refused')),
		) {
			const agent = ref<AgentResource | null>({
				id: 'agent-1',
				skills: { tone: supportTone },
				skillHashes: { tone: 'hash-tone' },
				skillVersions: { tone: { draft: 3, published: 2, latest: 3, pinned: false } },
			} as unknown as AgentResource);
			const result = setup({
				agent,
				agentId: ref('agent-1'),
				flushConfigSave: async () => await outcome,
			});
			result.localConfig.value = makeConfig({ skills: [{ type: 'skill', id: 'tone' }] });
			result.actions.onOpenSkillFromList('tone');
			const data = result.uiStore.modalsById[AGENT_SKILL_MODAL_KEY]
				.data as unknown as SkillModalData;
			return { ...result, agent, data };
		}

		it('puts back the version the agent ran and does not reopen the editor on a pin', async () => {
			const { agent, data, scheduleConfigUpdate, uiStore } = setupPinned();

			data.onUseVersion?.('tone', {
				id: 'version-1',
				version: 1,
				createdBy: null,
				createdAt: '2026-10-20T00:00:00.000Z',
				versionNote: null,
				skill: { ...supportTone, instructions: 'Be brief.' },
			});
			await flushPromises();

			// The refused ref is gone, so later saves do not send it again.
			expect(scheduleConfigUpdate).toHaveBeenLastCalledWith({
				skills: [{ type: 'skill', id: 'tone' }],
			});
			expect(agent.value?.skills.tone).toEqual(supportTone);
			expect(agent.value?.skillVersions?.tone).toEqual({
				draft: 3,
				published: 2,
				latest: 3,
				pinned: false,
			});
			// A reopen would replace the modal data.
			expect(uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data).toBe(data);
		});

		it('puts back the pin when Use latest is refused', async () => {
			const latest: AgentSkill = { ...supportTone, instructions: 'Be kind and brief.' };
			vi.mocked(getSkillDetail).mockResolvedValue({
				...makeDetail('tone', latest),
				skillHash: 'hash-latest',
			});
			const { agent, data, scheduleConfigUpdate, localConfig } = setupPinned();
			agent.value = {
				...agent.value,
				outdatedSkillIds: ['tone'],
				skillVersions: { tone: { draft: 1, published: 1, latest: 3, pinned: true } },
			} as unknown as AgentResource;
			localConfig.value = makeConfig({
				skills: [{ type: 'skill', id: 'tone', versionId: 'version-1' }],
			});

			data.onUseLatestVersion?.('tone');
			await flushPromises();

			expect(scheduleConfigUpdate).toHaveBeenLastCalledWith({
				skills: [{ type: 'skill', id: 'tone', versionId: 'version-1' }],
			});
			expect(agent.value?.skills.tone).toEqual(supportTone);
			expect(agent.value?.skillHashes?.tone).toBe('hash-tone');
			// The pin and its markers come back too.
			expect(agent.value?.skillVersions?.tone).toEqual({
				draft: 1,
				published: 1,
				latest: 3,
				pinned: true,
			});
			expect(agent.value?.outdatedSkillIds).toEqual(['tone']);
		});

		it('puts back the version when the save resolves without persisting', async () => {
			const { agent, data, scheduleConfigUpdate } = setupPinned('skipped');

			data.onUseVersion?.('tone', {
				id: 'version-1',
				version: 1,
				createdBy: null,
				createdAt: '2026-10-20T00:00:00.000Z',
				versionNote: null,
				skill: { ...supportTone, instructions: 'Be brief.' },
			});
			await flushPromises();

			expect(scheduleConfigUpdate).toHaveBeenLastCalledWith({
				skills: [{ type: 'skill', id: 'tone' }],
			});
			expect(agent.value?.skillVersions?.tone?.pinned).toBe(false);
		});

		it('keeps edits to other skills made while the save ran', async () => {
			let refuse: (reason: Error) => void = () => {};
			const { agent, data, localConfig, scheduleConfigUpdate } = setupPinned(
				new Promise<AutosaveResult>((_resolve, reject) => (refuse = reject)),
			);
			localConfig.value = makeConfig({
				skills: [
					{ type: 'skill', id: 'tone' },
					{ type: 'skill', id: 'sql' },
				],
			});

			data.onUseVersion?.('tone', {
				id: 'version-1',
				version: 1,
				createdBy: null,
				createdAt: '2026-10-20T00:00:00.000Z',
				versionNote: null,
				skill: { ...supportTone, instructions: 'Be brief.' },
			});
			await flushPromises();
			// The user detaches another skill while the save runs.
			localConfig.value = makeConfig({
				skills: [{ type: 'skill', id: 'tone', versionId: 'version-1' }],
			});
			agent.value = {
				...agent.value,
				skills: { ...agent.value?.skills, extra: sqlHelper },
			} as unknown as AgentResource;
			refuse(new Error('refused'));
			await flushPromises();

			expect(scheduleConfigUpdate).toHaveBeenLastCalledWith({
				skills: [{ type: 'skill', id: 'tone' }],
			});
			expect(agent.value?.skills.extra).toEqual(sqlHelper);
		});
	});

	async function openEdit() {
		const result = await setupHub();
		result.actions.onOpenSkillFromList('tone');
		const editData = result.uiStore.modalsById[AGENT_SKILL_MODAL_KEY]
			.data as unknown as SkillModalData;
		return { ...result, editData };
	}

	it('saves a detached skill from the agent editor and restores the new content on reattachment', async () => {
		const { editData, localConfig, scheduleConfigUpdate, agent, scheduleSkillSave } =
			await openEdit();
		scheduleConfigUpdate.mockImplementation((updates: Partial<AgentJsonConfig>) => {
			if (localConfig.value) localConfig.value = { ...localConfig.value, ...updates };
		});
		const updated = { ...supportTone, instructions: 'Be concise.' };
		vi.mocked(saveSkill).mockResolvedValueOnce({
			id: 'tone',
			versionId: 'version-2',
			version: 2,
			created: true,
			skill: updated,
			skillHash: 'hash-new',
		});

		editData.onRemove?.('tone');
		const result = await editData.onConfirm({
			id: 'tone',
			skill: updated,
			baseSkillHash: 'hash-tone',
		});

		expect(result).toEqual({ saved: true, skillId: 'tone', skillHash: 'hash-new' });
		expect(scheduleSkillSave).not.toHaveBeenCalled();
		expect(localConfig.value?.skills).toEqual([]);
		await editData.onAttach?.(makeDetail('tone', supportTone));
		expect(agent.value?.skills.tone).toEqual(updated);
		expect(agent.value?.skillHashes?.tone).toBe('hash-new');
	});

	it('keeps a detached edit open if the shared skill changed after the agent loaded', async () => {
		const { editData, localConfig, agent } = await openEdit();
		editData.onRemove?.('tone');
		localConfig.value = makeConfig({ skills: [] });
		if (!agent.value) throw new Error('Expected an agent');
		agent.value.skillHashes = {};
		vi.mocked(saveSkill).mockRejectedValueOnce(
			new ResponseError('Skill changed', { httpStatusCode: 409 }),
		);

		const result = await editData.onConfirm({
			id: 'tone',
			skill: supportTone,
			baseSkillHash: 'newer-shared-hash',
		});

		expect(saveSkill).toHaveBeenCalledWith(
			expect.anything(),
			'tone',
			expect.objectContaining({ baseSkillHash: 'hash-tone' }),
		);
		expect(result).toEqual({ saved: false });
	});

	it('saves the content and the target of an edited skill in one skill save', async () => {
		const { editData, scheduleSkillSave } = await openEdit();

		editData.onConfirm({ id: 'tone', skill: supportTone, availableTo: 'instance' });

		expect(scheduleSkillSave).toHaveBeenCalledWith({
			skillId: 'tone',
			skill: supportTone,
			baseSkillHash: 'hash-tone',
			availableTo: 'instance',
		});
	});

	it('saves no target when the edit keeps it', async () => {
		const kept = await openEdit();
		kept.editData.onConfirm({ id: 'tone', skill: supportTone });

		expect(kept.scheduleSkillSave).toHaveBeenCalledWith({
			skillId: 'tone',
			skill: supportTone,
			baseSkillHash: 'hash-tone',
		});
	});

	it('tells the edit modal to check the edit permission', async () => {
		const { actions, uiStore } = await setupHub();

		actions.onOpenSkillFromList('tone');

		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(modalData.skillId).toBe('tone');
		expect(modalData.skillRefsEnabled).toBe(true);
	});

	it('never enables skill refs for a host that keeps its own skill bodies', async () => {
		const localConfig = ref<AgentJsonConfig | null>(makeConfig());
		setActivePinia(createTestingPinia({ stubActions: false }));
		const uiStore = useUIStore();
		const actions = useAgentCapabilitiesActions({
			localConfig,
			agent: ref<AgentResource | null>(null),
			projectId: computed(() => 'project-1'),
			agentId: computed(() => 'inline:node-1'),
			connectedTriggers: ref([]),
			scheduleConfigUpdate: vi.fn(),
			scheduleSkillSave: vi.fn(),
			localSkills: { bodies: computed(() => ({})), createSkill: vi.fn(), updateSkill: vi.fn() },
		});

		await actions.onOpenAddSkillModal();

		const modalData = uiStore.modalsById[AGENT_SKILL_MODAL_KEY].data as unknown as SkillModalData;
		expect(modalData.skillRefsEnabled).toBe(false);
	});
});
