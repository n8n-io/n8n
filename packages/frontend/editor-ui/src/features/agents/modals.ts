import type { ModalDefinition } from '@n8n/frontend-module-sdk';

import {
	AGENT_VERSION_METADATA_MODAL_KEY,
	AGENT_CONFIRMATION_MODAL_KEY,
	AGENT_DESCRIPTION_MODAL_KEY,
	AGENT_GUARDRAIL_MODAL_KEY,
	AGENT_JSON_IMPORT_MODAL_KEY,
	AGENT_SKILL_MODAL_KEY,
	AGENT_COLLECTION_PICKER_MODAL_KEY,
	AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY,
	AGENT_SUB_AGENTS_MODAL_KEY,
	AGENT_TASK_MODAL_KEY,
	AGENT_TOOLS_MODAL_KEY,
	AGENT_TOOL_CONFIG_MODAL_KEY,
	AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
	AGENT_VECTOR_STORES_MODAL_KEY,
	AGENT_DUPLICATE_MODAL_KEY,
	AGENT_MODEL_COMPARISON_MODAL_KEY,
} from './constants';

export const AGENTS_MODALS: ModalDefinition[] = [
	{
		key: AGENT_MODEL_COMPARISON_MODAL_KEY,
		component: async () => await import('./components/AgentModelComparisonModal.vue'),
		initialState: {
			open: false,
			data: { projectId: '', agentId: '' },
		},
	},
	{
		key: AGENT_VERSION_METADATA_MODAL_KEY,
		component: async () => await import('./components/AgentVersionMetadataModal.vue'),
		initialState: { open: false },
	},
	{
		key: AGENT_TOOLS_MODAL_KEY,
		component: async () => await import('./components/AgentToolsConnectionModalWrapper.vue'),
		initialState: {
			open: false,
			data: {
				tools: [],
				mcpServers: [],
				projectId: '',
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_TOOL_CONFIG_MODAL_KEY,
		component: async () => await import('./components/AgentToolConfigModal.vue'),
		initialState: {
			open: false,
			data: {
				kind: 'node',
				toolRef: null,
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_GUARDRAIL_MODAL_KEY,
		component: async () => await import('./components/AgentGuardrailModalHost.vue'),
		initialState: {
			open: false,
			data: {
				guardrail: null,
				getGuardrails: () => [],
				getTools: () => [],
				onUpdateGuardrails: () => {},
				onExit: () => {},
			},
		},
	},
	{
		key: AGENT_SKILL_MODAL_KEY,
		component: async () => await import('./components/AgentSkillModal.vue'),
		initialState: {
			open: false,
			data: {
				projectId: '',
				agentId: '',
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_COLLECTION_PICKER_MODAL_KEY,
		component: async () => await import('./components/AgentCollectionPickerModal.vue'),
		initialState: {
			open: false,
			data: {
				target: 'mcp_server',
				projectId: '',
				listCollections: async () => [],
				getAttachedCollectionIds: () => [],
				onAttach: async () => false,
				onDetach: async () => false,
			},
		},
	},
	{
		key: AGENT_KNOWLEDGE_FILE_VIEWER_MODAL_KEY,
		component: async () => await import('./components/AgentKnowledgeFileViewerModal.vue'),
		initialState: {
			open: false,
			data: {
				source: 'mcp_server',
				file: { id: '', fileName: '', mimeType: '', fileSizeBytes: 0 },
				loadContent: async () => ({ content: '', truncated: false }),
			},
		},
	},
	{
		key: AGENT_TASK_MODAL_KEY,
		component: async () => await import('./components/AgentTaskModal.vue'),
		initialState: {
			open: false,
			data: {
				projectId: '',
				agentId: '',
				isPublished: false,
				onSaved: () => {},
			},
		},
	},
	{
		key: AGENT_SUB_AGENTS_MODAL_KEY,
		component: async () => await import('./components/AgentSubAgentsModal.vue'),
		initialState: {
			open: false,
			data: {
				agents: [],
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_VECTOR_STORES_MODAL_KEY,
		component: async () => await import('./components/AgentVectorStoresModal.vue'),
		initialState: {
			open: false,
			data: {
				projectId: '',
				agentId: '',
				existingNames: [],
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_JSON_IMPORT_MODAL_KEY,
		component: async () => await import('./components/AgentJsonImportModal.vue'),
		initialState: {
			open: false,
			data: {
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_DESCRIPTION_MODAL_KEY,
		component: async () => await import('./components/AgentDescriptionModal.vue'),
		initialState: {
			open: false,
			data: {
				agentName: '',
				description: '',
				onConfirm: () => {},
			},
		},
	},
	{
		key: AGENT_CONFIRMATION_MODAL_KEY,
		component: async () => await import('./components/AgentConfirmationModal.vue'),
		initialState: { open: false },
	},
	{
		key: AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
		component: async () => await import('./components/AgentUnpublishedWorkflowsModal.vue'),
		initialState: {
			open: false,
			data: {
				workflows: [],
			},
		},
	},
	{
		key: AGENT_DUPLICATE_MODAL_KEY,
		component: async () => await import('./components/AgentDuplicateModal.vue'),
		initialState: {
			open: false,
			data: {
				projectId: '',
				agentId: '',
				name: '',
				existingNames: [],
				onConfirm: () => {},
			},
		},
	},
];
