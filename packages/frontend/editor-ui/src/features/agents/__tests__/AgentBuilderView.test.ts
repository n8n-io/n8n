/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment -- test-only patterns: @vue/test-utils is a transitive devDep and private-state reads */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick, ref, computed, reactive, type Component } from 'vue';
import { createWebHistory, type RouterHistory } from 'vue-router';
import { createPinia, setActivePinia } from 'pinia';
import {
	AGENT_SAFE_TESTING_FLAG,
	MAX_AGENT_FILE_SIZE_BYTES,
	MAX_AGENT_FILES_PER_UPLOAD,
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	type PushMessage,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { unsavedAgentIds } from '../composables/useCreateAgent';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nMarkdownEditor,
	N8nResizeWrapper,
	N8nSegmentControl,
	N8nToggle,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { AGENT_PROMPT_INSPIRATION_TIMING } from '@/app/constants/durations';
import {
	AGENT_SETUP_HEADER_EXPERIMENT,
	AGENTS_INVOCATION_STEP_EXPERIMENT,
} from '@/app/constants/experiments';
import { usePostHog } from '@/app/stores/posthog.store';
import type { persistPendingAgent } from '@/features/ai/instanceAi/instanceAi.memory.api';
import {
	forgetAssistantAgentThread,
	rememberAssistantAgentThread,
} from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads';
import type { AgentTestHandoffParams } from '@/features/ai/instanceAi/composables/useInstanceAiAgentTestHandoff';
import type {
	AgentJsonConfig,
	AgentJsonSkillRef,
	AgentJsonToolRef,
	AgentFixWithAssistantEvent,
	CustomToolEntry,
} from '../types';
import { getRandomAgentPersonalisationGradient } from '@n8n/api-types';
import {
	agentsEventBus,
	type AgentCredentialHelpRequest,
	type AgentWorkflowPublishHelpRequest,
} from '../agents.eventBus';
import AgentMarkdownChunk from '../components/AgentMarkdownChunk.vue';
import type { SetupTask } from '../components/AgentSetupTasks/agentSetupTasks.registry';
import { AGENT_TEMPLATES, AGENT_TEMPLATE_SUGGESTIONS_VERSION } from '../agentTemplates';
import {
	AGENT_CONFIG_WRITE_KEY,
	OPEN_AGENT_PREVIEW_KEY,
	type AgentConfigWrite,
} from '@/features/agents/components/agentBuilderInjectionKeys';
import {
	AGENT_BUILDER_VIEW,
	AGENT_CONFIRMATION_MODAL_KEY,
	AGENT_PREVIEW_VIEW,
	AGENT_SESSION_DETAIL_VIEW,
	NEW_SESSION_PARAM,
	OPEN_PREVIEW_PARAM,
	AGENT_TOOL_CONFIG_MODAL_KEY,
	AGENT_TASK_MODAL_KEY,
	AGENT_SUB_AGENTS_MODAL_KEY,
	AGENT_TOOLS_MODAL_KEY,
	AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
	PENDING_ASSISTANT_HANDOFF_STATE,
} from '../constants';

const setupHeaderVariant = ref<string | boolean>();
vi.mock('@/experiments/agentSetupHeader/useAgentSetupHeaderExperiment', () => ({
	useAgentSetupHeaderExperiment: () => ({
		isEnabled: computed(() => setupHeaderVariant.value === AGENT_SETUP_HEADER_EXPERIMENT.variant),
	}),
}));

const fullWidthAiPanelEnabled = ref(false);
vi.mock(
	'@/experiments/agentBuilderFullWidthAiPanel/useAgentBuilderFullWidthAiPanelExperiment',
	() => ({
		useAgentBuilderFullWidthAiPanelExperiment: () => ({
			isEnabled: computed(() => fullWidthAiPanelEnabled.value),
		}),
	}),
);

const builderExperimentMock = reactive({
	layout: { chatWidth: 'current', testChat: 'dock' },
	enrollment: undefined as unknown,
});
const trackExperimentExposure = vi.fn();
vi.mock('@/experiments/agentBuilder/stores/agentBuilder.store', () => ({
	useAgentBuilderExperimentStore: () => ({
		...builderExperimentMock,
		get isEnabled() {
			return builderExperimentMock.enrollment !== undefined;
		},
		trackExposure: trackExperimentExposure,
	}),
}));
const routerPush = vi.fn();
const routerReplace = vi.fn();
let routerHistory: RouterHistory | undefined;
const routeQuery = reactive<Record<string, string | undefined>>({});
const routeParams = reactive({ projectId: 'p1', agentId: 'a1' });
// A single reactive `route` (rather than a fresh plain object per `useRoute()`
// call) so mutating `.name` — e.g. to the standalone preview route — reacts
// like `params`/`query` mutations already do.
const routeState = reactive({
	name: AGENT_BUILDER_VIEW as string,
	params: routeParams,
	query: routeQuery,
});
type RouteGuard = (to: { params: Record<string, string> }) => unknown;
const routeGuards: { leave?: RouteGuard; update?: RouteGuard } = {};
const openModalWithDataMock = vi.fn();
const closeModalMock = vi.fn();
const modalsByIdMock: Record<string, { open: boolean }> = {};
const showMessageMock = vi.fn();
const showErrorMock = vi.fn();
const pushConnectMock = vi.fn();
const pushSendMock = vi.fn();
const pushListeners = new Set<(event: PushMessage) => void>();
const handoffMock = vi.fn();
const setPrefillMock = vi.fn();
const submitSuggestionMock = vi.fn();
const clearBudgetStopsMock = vi.fn();
const trackMock = vi.fn();
let createObjectURLSpy: ReturnType<typeof vi.spyOn> | undefined;
let revokeObjectURLSpy: ReturnType<typeof vi.spyOn> | undefined;
let anchorClickSpy: ReturnType<typeof vi.spyOn> | undefined;
const {
	fetchUsableCredentialsMock,
	fetchAllCredentialsMock,
	fetchCredentialTypesMock,
	loadNodeTypesIfNotLoadedMock,
	setCredentialsMock,
	agentPermissionsMock,
} = vi.hoisted(() => ({
	loadNodeTypesIfNotLoadedMock: vi.fn(),
	fetchUsableCredentialsMock: vi.fn().mockResolvedValue(undefined),
	fetchAllCredentialsMock: vi.fn().mockResolvedValue(undefined),
	fetchCredentialTypesMock: vi.fn().mockResolvedValue(undefined),
	setCredentialsMock: vi.fn(),
	agentPermissionsMock: {
		canCreate: { value: true },
		canExecute: { value: true },
		canUpdate: { value: true },
		canDelete: { value: false },
		canPublish: { value: true },
		canUnpublish: { value: true },
	},
}));
vi.mock('vue-router', async (importOriginal) => ({
	createWebHistory: (await importOriginal<typeof import('vue-router')>()).createWebHistory,
	useRouter: () => ({
		push: routerPush,
		replace: routerReplace,
		resolve: () => ({ href: '#' }),
		options: { history: routerHistory },
	}),
	useRoute: () => routeState,
	onBeforeRouteLeave: (guard: RouteGuard) => {
		routeGuards.leave = guard;
	},
	onBeforeRouteUpdate: (guard: RouteGuard) => {
		routeGuards.update = guard;
	},
	RouterLink: { template: '<a><slot/></a>' },
}));

const rootStoreMock = {
	restApiContext: { baseUrl: 'http://localhost:5678' },
	pushRef: 'tab-1' as string,
};

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => rootStoreMock,
}));

const usersStoreMock = {
	currentUserId: 'user-1' as string,
	usersById: {} as Record<string, unknown>,
};

vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => usersStoreMock,
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		personalProject: { id: 'p1' },
		currentProject: { id: 'p1', name: 'My project' },
		myProjects: [{ id: 'p1', name: 'My project' }],
	}),
}));

vi.mock('@/features/credentials/credentials.store', () => ({
	useCredentialsStore: () => ({
		allCredentials: [],
		getCredentialsByType: () => [],
		getUsableCredentialByType: () => [],
		fetchAllCredentials: fetchAllCredentialsMock,
		fetchUsableCredentials: fetchUsableCredentialsMock,
		fetchCredentialTypes: fetchCredentialTypesMock,
		setCredentials: setCredentialsMock,
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: vi.fn() }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: showMessageMock }),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		openModalWithData: openModalWithDataMock,
		closeModal: closeModalMock,
		modalsById: modalsByIdMock,
	}),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		pushConnect: pushConnectMock,
		pushDisconnect: vi.fn(),
		send: pushSendMock,
		clearQueue: vi.fn(),
		addEventListener: (listener: (event: PushMessage) => void) => {
			pushListeners.add(listener);
			return () => pushListeners.delete(listener);
		},
	}),
}));

const updateAgentMock = vi.fn();
const updateAgentSkillMock = vi.fn();
const createAgentSkillMock = vi.fn();
const createAgentTaskMock = vi.fn().mockResolvedValue({ id: 'task-1' });
const getIntegrationStatusMock = vi.fn();
const publishAgentMock = vi.fn();
const getAgentMock = vi.fn();
const createAgentMock = vi.fn();
const updateConfigMock = vi.fn();
const fetchConfigMock = vi.fn();
const repointConfigMock = vi.fn();
const deleteAgentMock = vi.fn().mockResolvedValue(undefined);
const archiveAgentMock = vi.fn();
const listAgentFilesMock = vi.fn().mockResolvedValue([]);
const uploadAgentFilesMock = vi.fn().mockResolvedValue([]);
const warmAgentKnowledgeSandboxMock = vi.fn().mockResolvedValue({ accepted: true });
const getAgentConfigValidationMock = vi.fn().mockResolvedValue({ status: 'valid', issues: [] });
const getAgentWriteLockMock = vi.fn().mockResolvedValue(null);
interface SessionThread {
	id: string;
	projectId?: string;
	agentId?: string;
	agentName?: string;
	canContinueInPreview?: boolean;
	parentThreadId?: string | null;
	parentAgentId?: string | null;
	taskId?: string | null;
	createdAt?: string;
	updatedAt: string;
	title?: string | null;
	firstMessage?: string | null;
	sessionNumber?: number;
	emoji?: string | null;
	totalPromptTokens?: number;
	totalCompletionTokens?: number;
	totalCost?: number;
	totalDuration?: number;
	failureSummary?: null;
	status?: 'running' | 'succeeded' | 'error' | 'cancelled' | 'interrupted' | 'awaiting';
	source?: string | null;
}
const sessionThreads = reactive<SessionThread[]>([]);
const fetchedSessionThreads: SessionThread[] = [];
const previewSessionThreads = reactive<SessionThread[]>([]);
const fetchedPreviewThreads: SessionThread[] = [];
const previewSessionsLoading = ref(false);

async function fetchSessionThreads(projectId: string, agentId: string) {
	const normalize = (thread: SessionThread) => ({
		projectId,
		agentId,
		canContinueInPreview: true,
		...thread,
	});
	const history = fetchedSessionThreads.map(normalize);
	sessionThreads.splice(0, sessionThreads.length, ...history);
	const preview = fetchedPreviewThreads.length
		? fetchedPreviewThreads.map(normalize)
		: history.filter((thread) => thread.canContinueInPreview);
	previewSessionThreads.splice(0, previewSessionThreads.length, ...preview);
}
const fetchSessionThreadsMock = vi.fn(fetchSessionThreads);
const getSessionThreadDetailMock = vi.fn().mockRejectedValue({ httpStatusCode: 404 });
const upsertSessionThreadMock = vi.fn((thread: (typeof sessionThreads)[number]) => {
	const index = sessionThreads.findIndex(({ id }) => id === thread.id);
	if (index === -1) sessionThreads.push(thread);
	else sessionThreads.splice(index, 1, thread);
	previewSessionThreads.splice(
		0,
		previewSessionThreads.length,
		...previewSessionThreads.filter(({ id }) => id !== thread.id),
	);
	if (thread.canContinueInPreview) {
		previewSessionThreads.push(thread);
		previewSessionThreads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}
});
const resetSessionStoreMock = vi.fn(() => {
	sessionThreads.length = 0;
	previewSessionThreads.length = 0;
});
const startSessionAutoRefreshMock = vi.fn();
const stopSessionAutoRefreshMock = vi.fn();
const getAgentTasksMock = vi.fn().mockResolvedValue([]);

const commitAgentTestRunActionsMock = vi.fn();

vi.mock('../composables/useAgentApi', () => ({
	getAgent: getAgentMock,
	getAgentTasks: getAgentTasksMock,
	createAgent: createAgentMock,
	moveAgent: vi.fn(),
	createAgentTask: createAgentTaskMock,
	updateAgent: updateAgentMock,
	updateAgentSkill: updateAgentSkillMock,
	createAgentSkill: createAgentSkillMock,
	deleteAgent: deleteAgentMock,
	archiveAgent: archiveAgentMock,
	publishAgent: publishAgentMock,
	commitAgentTestRunActions: commitAgentTestRunActionsMock,
	getIntegrationStatus: getIntegrationStatusMock,
	getModelCatalog: vi.fn().mockResolvedValue({}),
	getAgentConfigValidation: getAgentConfigValidationMock,
	getAgentWriteLock: getAgentWriteLockMock,
}));

vi.mock('../composables/useKnowledgeApi', () => ({
	listAgentFiles: listAgentFilesMock,
	uploadAgentFiles: uploadAgentFilesMock,
	deleteAgentFile: vi.fn(),
	warmAgentKnowledgeSandbox: warmAgentKnowledgeSandboxMock,
}));

const generateDraftCasesMock = vi.fn();
vi.mock('../agentEvals.api', () => ({
	getDatasets: vi.fn().mockResolvedValue([]),
	generateDraftCases: (...args: unknown[]) => generateDraftCasesMock(...args),
}));

const agentEvalsFlagMock = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/features/ai/evaluation.ee/composables/useAgentEvalsFlag', () => ({
	useAgentEvalsFlag: () => ({
		get value() {
			return agentEvalsFlagMock.enabled;
		},
	}),
}));

const n8nChatFlag = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentsN8nChatFlag', () => ({
	useAgentsN8nChatFlag: () => n8nChatFlag,
}));

const builderTelemetryMock = vi.hoisted(() => ({
	fetchInitialTriggersBaseline: vi.fn().mockResolvedValue(null),
	trackTriggerAdded: vi.fn(),
	trackOpenedToolFromList: vi.fn(),
	trackOpenedSkillFromList: vi.fn(),
	trackOpenedAddSkillModal: vi.fn(),
	trackOpenedKnowledgeTab: vi.fn(),
	trackStartedFileUpload: vi.fn(),
	trackStartedVectorStoreSetup: vi.fn(),
	trackRejectedFileUpload: vi.fn(),
}));

vi.mock('../composables/useAgentBuilderTelemetry', () => ({
	useAgentBuilderTelemetry: () => builderTelemetryMock,
}));

vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => agentPermissionsMock,
}));

const favoritesStoreMock = vi.hoisted(() => ({
	isFavorite: vi.fn(() => false),
	toggleFavorite: vi.fn().mockResolvedValue(undefined),
	renameFavorite: vi.fn(),
	removeFavoriteLocally: vi.fn(),
}));

vi.mock('@/app/stores/favorites.store', () => ({
	useFavoritesStore: () => favoritesStoreMock,
}));

// Real ref so the view's `watch(config, ...)` fires and populates `localConfig`.
// Tests that need an unbuilt agent flip this to empty instructions before render.
interface TestAgentConfig {
	name: string;
	instructions: string;
	model?: string;
	credential?: string;
	tools?: AgentJsonToolRef[];
	tasks?: AgentJsonConfig['tasks'];
	subAgents?: AgentJsonConfig['subAgents'];
	skills?: AgentJsonSkillRef[];
	integrations?: AgentJsonConfig['integrations'];
	tasks?: AgentJsonConfig['tasks'];
	personalisation?: AgentJsonConfig['personalisation'];
	config?: AgentJsonConfig['config'];
}

const defaultLlmConfig = {
	model: 'anthropic/claude-sonnet-5-5',
	credential: 'cred-anthropic',
} as const;

function testPersonalisation(): AgentJsonConfig['personalisation'] {
	return {
		icon: 'bot',
		gradient: {
			from: '#111111',
			to: '#222222',
			angle: 135,
			fromStop: 0,
			toStop: 100,
		},
	};
}

function withDefaultLlm(config: TestAgentConfig | null): TestAgentConfig | null {
	return config ? { ...defaultLlmConfig, personalisation: testPersonalisation(), ...config } : null;
}

const mockConfig = ref<TestAgentConfig | null>(
	withDefaultLlm({
		name: 'Agent One',
		instructions: 'You are a helpful assistant.',
	}),
);
const mockConfigHash = ref<string | null | undefined>('hash-1');
// Stash the "desired config" separately so the fetchConfig mock can restore
// the ref after `initialize()` clears `localConfig` and re-fetches. Without
// this, the view's `localConfig = null` reset sticks — the config ref hasn't
// changed, so the `watch(config, ...)` listener doesn't re-fire.
let intendedConfig: TestAgentConfig | null = {
	name: 'Agent One',
	...defaultLlmConfig,
	instructions: 'You are a helpful assistant.',
};

function makeAgentResponse(overrides: Record<string, unknown> = {}) {
	return {
		id: 'a1',
		projectId: 'p1',
		name: 'Agent One',
		tools: {},
		skills: {},
		skillHashes: {},
		updatedAt: '2026-01-01T00:00:00Z',
		activeVersionId: null,
		activeVersion: null,
		versionId: 'v1',
		isRunnable: true,
		...overrides,
	};
}

function makeCreationResponse(config?: TestAgentConfig, overrides: Record<string, unknown> = {}) {
	return {
		...makeAgentResponse(),
		config: config ?? withDefaultLlm({ name: 'Agent One', instructions: '' }),
		configHash: 'hash-1',
		adopted: false,
		...overrides,
	};
}

vi.mock('../composables/useAgentConfig', () => ({
	useAgentConfig: () => ({
		config: mockConfig,
		configHash: mockConfigHash,
		fetchConfig: fetchConfigMock.mockImplementation(async () => {
			// Mimic the real composable: re-publish the fetched config by touching
			// the ref, which triggers watchers even when the shape is unchanged.
			mockConfig.value = withDefaultLlm(intendedConfig);
			mockConfigHash.value = 'hash-1';
		}),
		updateConfig: updateConfigMock,
		repoint: repointConfigMock,
		acceptCreation: (
			_projectId: string,
			_agentId: string,
			created: { configHash: string | null },
		) => {
			mockConfigHash.value = created.configHash;
			return false;
		},
	}),
}));

vi.mock('../agentSessions.store', () => ({
	useAgentSessionsStore: () => ({
		threads: sessionThreads,
		previewThreads: previewSessionThreads,
		attentionFlags: [],
		autoRefresh: true,
		nextCursor: null,
		filters: { status: 'all', origin: 'all', startDate: '', endDate: '' },
		get previewLoading() {
			return previewSessionsLoading.value;
		},
		loading: false,
		fetchThreads: fetchSessionThreadsMock,
		getThreadDetail: getSessionThreadDetailMock,
		upsertThread: upsertSessionThreadMock,
		startAutoRefresh: startSessionAutoRefreshMock,
		stopAutoRefresh: stopSessionAutoRefreshMock,
		reset: resetSessionStoreMock,
	}),
}));

vi.mock('../composables/useAgentIntegrationsCatalog', () => ({
	useAgentIntegrationsCatalog: () => ({
		catalog: { value: [] },
		ensureLoaded: vi.fn().mockResolvedValue([]),
	}),
}));

vi.mock('../composables/useProjectAgentsList', () => ({
	useProjectAgentsList: () => ({
		list: { value: [] },
		ensureLoaded: vi.fn().mockResolvedValue([]),
		refresh: vi.fn(),
	}),
	upsertProjectAgentsListCache: vi.fn(),
	removeProjectAgentFromListCache: vi.fn(),
}));

const instanceAiAvailableRef = ref(true);
const instanceAiReadyRef = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => computed(() => instanceAiAvailableRef.value),
	useInstanceAiReady: () => computed(() => instanceAiReadyRef.value),
}));

const persistPendingAgentMock = vi.fn();
vi.mock('@/features/ai/instanceAi/instanceAi.memory.api', () => ({
	persistPendingAgent: (...args: unknown[]) => persistPendingAgentMock(...args),
}));

function baseTextFn(
	key: string,
	options?: { adjustToNumber?: number; interpolate?: Record<string, string | number> },
) {
	const map: Record<string, string> = {
		'agents.builder.preview.button': 'Test agent',
		'agents.builder.preview.close.ariaLabel': 'Hide test',
		'projects.menu.personal': 'Personal',
		'agents.new.defaultName': 'New Agent',
		'agents.builder.templates.morningNewsBrief.placeholder':
			'Build me an agent for daily news briefs',
		'agents.builder.templates.processIncomingEmails.placeholder':
			'Build me an agent to manage incoming emails',
		'agents.builder.templates.qualifyNewLeads.placeholder':
			'Build me an agent to qualify new leads',
		'agents.builder.templates.proposeMeetingTimes.placeholder':
			'Build me an agent to suggest meeting times',
		'agents.builder.templates.morningNewsBrief.label': 'Morning news brief',
		'agents.builder.templates.processIncomingEmails.label': 'Process incoming emails',
		'agents.builder.templates.qualifyNewLeads.label': 'Qualify new leads',
		'agents.builder.templates.proposeMeetingTimes.label': 'Propose meeting times',
		'agents.builder.templates.morningNewsBrief.description':
			"Sends a daily summary of today's top headlines.",
		'agents.builder.templates.processIncomingEmails.description':
			'Reads new emails and updates your calendar or sheet.',
		'agents.builder.templates.qualifyNewLeads.description':
			'Scores and routes new leads from your CRM.',
		'agents.builder.templates.proposeMeetingTimes.description':
			'Finds open calendar slots and suggests meeting times.',
	};
	if (key === 'agents.builder.externalUpdate.time') {
		const minutes = options?.adjustToNumber ?? 0;
		if (minutes === 0) return 'just now';
		if (minutes === 1) return '1 minute ago';
		return `${minutes} minutes ago`;
	}
	if (key.startsWith('agents.builder.externalUpdate.') && options?.interpolate?.time) {
		return `${key} ${String(options.interpolate.time)}`;
	}
	if (key === 'agents.builder.preview.fixWithAssistantPrompt.template') {
		return `Review these failed tool calls, identify the root cause, fix the agent, and verify the change.

${String(options?.interpolate?.diagnostics ?? '')}
`;
	}
	if (key === 'agents.builder.templates.prompt') {
		return `Build ${String(options?.interpolate?.name ?? '')} agent to ${String(options?.interpolate?.description ?? '')}`;
	}
	if (key === 'agents.toolConfig.workflow.target.notPublished.prompt') {
		return `Publish the "${String(options?.interpolate?.name ?? '')}" workflow (ID: ${String(options?.interpolate?.id ?? '')}) so this agent can call it.`;
	}
	return map[key] ?? key;
}

const { baseTextMock } = vi.hoisted(() => ({
	baseTextMock: vi.fn(
		(
			key: string,
			_options?: { adjustToNumber?: number; interpolate?: Record<string, string | number> },
		) => key,
	),
}));

baseTextMock.mockImplementation(baseTextFn);

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: baseTextMock }),
	i18n: { baseText: baseTextMock },
}));

/** Shared stubs used by both mount helpers. */
async function renderView({
	knowledgeBaseEnabled = false,
	waitForAsyncSetup = true,
	props,
	seedStores,
	stubs,
	onBuilderUpdated,
}: {
	knowledgeBaseEnabled?: boolean;
	waitForAsyncSetup?: boolean;
	props?: Record<string, unknown>;
	/** Runs against the fresh pinia before mount, for state the view reads on setup. */
	seedStores?: () => void;
	stubs?: Record<string, Component | boolean>;
	onBuilderUpdated?: () => void;
} = {}) {
	const pinia = createPinia();
	setActivePinia(pinia);
	const { useSettingsStore } = await import('@n8n/stores/settings.store');
	const settingsStore = useSettingsStore();
	settingsStore.settings = { activeModules: knowledgeBaseEnabled ? ['agents'] : [] } as never;
	settingsStore.moduleSettings = {
		agents: {
			modules: [],
			knowledgeBaseEnabled,
			proxyEnabled: false,
		},
	};
	const { useNodeTypesStore } = await import('@/app/stores/nodeTypes.store');
	loadNodeTypesIfNotLoadedMock.mockResolvedValue(undefined);
	useNodeTypesStore().loadNodeTypesIfNotLoaded = loadNodeTypesIfNotLoadedMock;
	seedStores?.();
	const wrapper = mount(AgentBuilderView, {
		props: { builderLayout: { chatWidth: 'current', testChat: 'dock' }, ...props },
		global: {
			plugins: [pinia],
			mixins: onBuilderUpdated
				? [
						{
							updated() {
								if (
									this.$options.name === 'AgentBuilderView' ||
									this.$options.__name === 'AgentBuilderView'
								)
									onBuilderUpdated();
							},
						},
					]
				: [],
			stubs: { ...commonStubs, ...stubs },
		},
	});
	mountedWrappers.push(wrapper);
	if (waitForAsyncSetup) await flushPromises();
	return wrapper;
}

const mountedWrappers: Array<ReturnType<typeof mount>> = [];

// Unmount every view mounted by the test and drain its async tail. Without
// this, a still-mounted view's pending debounce timers and in-flight save
// chains keep running into later tests, where they consume shared mock
// `*Once` queues and emit bus events against the next test's component.
// A second unmount after a test's own `wrapper.unmount()` is a no-op.
afterEach(async () => {
	for (const wrapper of mountedWrappers.splice(0)) {
		wrapper.unmount();
	}
	const fixCalloutKeys: string[] = [];
	for (let index = 0; index < sessionStorage.length; index++) {
		const key = sessionStorage.key(index);
		if (key?.startsWith('N8N_AGENT_PREVIEW_FIX_CALLOUT:')) fixCalloutKeys.push(key);
	}
	for (const key of fixCalloutKeys) sessionStorage.removeItem(key);
	await flushPromises();
});

async function startArtifactPreviewSend(
	wrapper: Awaited<ReturnType<typeof renderView>>,
	sessionId: string,
) {
	(
		wrapper.vm as unknown as { openArtifactPreview: (sessionId?: string) => void }
	).openArtifactPreview(sessionId);
	await nextTick();
	const beforeSend = wrapper
		.findComponent({ name: 'AgentTestDock' })
		.props('beforeSend') as () => Promise<void>;
	return { pending: beforeSend() };
}

async function readBlobText(blob: Blob): Promise<string> {
	return await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
		reader.onerror = () => reject(reader.error);
		reader.readAsText(blob);
	});
}

const commonStubs = {
	AgentChatPanel: {
		name: 'AgentChatPanel',
		template: `
			<div data-testid="chat-panel-stub">
				<div data-testid="stub-footer-start"><slot name="footer-start" /></div>
			</div>
		`,
		props: [
			'projectId',
			'agentId',
			'mode',
			'agentConfig',
			'agentStatus',
			'connectedTriggers',
			'continueSessionId',
		],
	},
	AgentConfigTree: {
		name: 'AgentConfigTree',
		template: '<div data-testid="stub-agent-config-tree" />',
		props: ['config', 'selectedKey'],
		emits: ['select'],
	},
	AgentSectionEditor: {
		name: 'AgentSectionEditor',
		template: '<div data-testid="stub-agent-section-editor" />',
		props: ['config'],
		emits: ['update:config'],
	},
	AgentBuilderHeader: {
		name: 'AgentBuilderHeader',
		methods: { focusVisualize: vi.fn() },
		template:
			'<div data-testid="stub-agent-builder-header" :data-project-name="projectName" :data-artifact-mode="String(artifactMode)" :data-config-validation-status="String(configValidationStatus)" :data-save-status="String(saveStatus)"><button data-testid="stub-switch-agent" @click="$emit(\'switch-agent\', \'a2\')" /></div>',
		props: [
			'agent',
			'projectId',
			'agentId',
			'projectName',
			'projectIcon',
			'headerActions',
			'beforeRevertToPublished',
			'isUnsaved',
			'artifactMode',
			'configValidationStatus',
			'saveStatus',
			'beforePublish',
			'tasks',
			'canvasBuilder',
		],
		emits: [
			'header-action',
			'publish-ready',
			'published',
			'unpublished',
			'reverted',
			'switch-agent',
			'open-publish-timeline',
			'setup-task-action',
			'toggle-instance-ai',
			'settings',
		],
	},
	AgentTestDock: {
		name: 'AgentTestDock',
		template:
			'<aside data-testid="stub-agent-preview-dock"><slot name="empty-state" /><slot name="composer-header" /><slot name="composer-footer-start" /><slot name="composer-footer" /></aside>',
		props: [
			'isOpen',
			'overlay',
			'forceDocked',
			'inline',
			'closable',
			'placeholder',
			'sessionTitle',
			'sessionOptions',
			'hasSession',
			'initialized',
			'projectId',
			'agentId',
			'agent',
			'localConfig',
			'connectedTriggers',
			'effectiveSessionId',
			'initialPrompt',
			'canSendToAssistant',
			'dismissedFixToolCallIds',
			'beforeSend',
			'canDeleteSession',
			'isDeletingSession',
			'increaseBudget',
			'chatMode',
		],
		emits: [
			'view-trace',
			'new-session',
			'close',
			'continue-loaded',
			'open-build',
			'send-to-assistant',
			'initial-consumed',
		],
		// Stands in for the real `defineExpose`d `clearBudgetStops` — the view
		// calls it through a template ref, not a prop or emit.
		methods: {
			clearBudgetStops: clearBudgetStopsMock,
		},
	},
	AgentVersionHistoryPanel: {
		name: 'AgentVersionHistoryPanel',
		template: '<aside />',
		props: ['activeTab', 'beforePublish'],
		emits: ['update:activeTab', 'close'],
	},
	InstanceAiChatPanel: {
		name: 'InstanceAiChatPanel',
		template:
			'<div data-testid="stub-ai-chat-panel" :data-subject-id="subject?.id" :data-thread-id="threadId">' +
			'<button data-testid="ai-panel-emit-thread-id" @click="$emit(\'update:threadId\', \'thread-99\')" />' +
			'<button data-testid="ai-panel-emit-building" @click="$emit(\'update:building\', true)" />' +
			'<button data-testid="ai-panel-stop-building" @click="$emit(\'update:building\', false)" />' +
			'<button data-testid="ai-panel-emit-close" @click="$emit(\'close\')" />' +
			'<textarea data-testid="ai-panel-prompt" :placeholder="placeholderPreview?.value ?? placeholder" />' +
			'<slot name="empty" /><slot name="composer-header" /><slot name="composer-footer-start" /><slot name="composer-footer" />' +
			'</div>',
		props: [
			'subject',
			'launch',
			'threadId',
			'beforeNewThread',
			'beforeSend',
			'visible',
			'closable',
			'showOpenFullAssistant',
			'placeholder',
			'placeholderPreview',
			'centerEmptyState',
		],
		emits: [
			'update:threadId',
			'update:building',
			'update:working',
			'close',
			'message-sent',
			'content-change',
		],
		// Stands in for the real `defineExpose`d `handoff`, `setPrefill` and `submitSuggestion` — the
		// view calls these through a template ref, not a prop or emit.
		methods: {
			handoff: handoffMock,
			setPrefill: setPrefillMock,
			submitSuggestion: submitSuggestionMock,
		},
	},
	AgentBuildingIndicator: {
		name: 'AgentBuildingIndicator',
		template: '<div data-testid="stub-agent-building-indicator" />',
	},
	// Stub each panel that the editor column dispatches to. These panels pull
	// in stores / composables (users, credentials, sessions list)
	// that the view-level test isn't trying to exercise — leaving them real
	// would require mocking the full surrounding ecosystem just to mount.
	AgentInfoPanel: {
		name: 'AgentInfoPanel',
		template: '<div data-testid="stub-agent-info-panel" />',
		props: ['config', 'disabled'],
		emits: ['update:config', 'draft:config'],
	},
	AgentAdvancedPanel: {
		name: 'AgentAdvancedPanel',
		template: '<div data-testid="stub-agent-advanced-panel" />',
		props: ['config', 'disabled', 'collapsible'],
		emits: ['update:config'],
	},
	AgentMemoryPanel: {
		name: 'AgentMemoryPanel',
		template: '<div data-testid="stub-agent-memory-panel" />',
		props: ['config', 'disabled'],
		emits: ['update:config'],
	},
	AgentSkillsSection: {
		name: 'AgentSkillsSection',
		template: '<div data-testid="stub-agent-skills-section" />',
		props: ['skills', 'disabled', 'validationIssues'],
		emits: ['open-skill', 'add-skill', 'remove-skill'],
	},
	AgentSubAgentsPanel: {
		name: 'AgentSubAgentsPanel',
		template: '<div data-testid="stub-agent-sub-agents-panel" />',
		props: ['config', 'disabled', 'projectId', 'agentId'],
		emits: ['update:config'],
	},
	AgentSkillViewer: {
		name: 'AgentSkillViewer',
		template: '<div data-testid="stub-agent-skill-viewer" />',
		props: ['skill', 'disabled', 'errors'],
		emits: ['update:skill'],
	},
	AgentSessionsListView: {
		name: 'AgentSessionsListView',
		template: '<div data-testid="stub-agent-sessions-list-view" />',
		props: ['embedded', 'projectId', 'agentId', 'manageStoreLifecycle'],
	},
	N8nButton: {
		template:
			'<button v-bind="$attrs" @click="$emit(\'click\')"><slot /><slot name="icon" /></button>',
		emits: ['click'],
	},
	N8nCallout: {
		template:
			'<div data-testid="stub-n8n-callout" :data-theme="theme"><slot /><slot name="actions" /><slot name="trailingContent" /></div>',
		props: ['theme', 'iconTooltip', 'roundCorners'],
	},
	N8nUserStack: {
		template: '<div data-testid="stub-n8n-user-stack" />',
		props: ['users', 'currentUserEmail'],
	},
	N8nTooltip: {
		template: '<span data-testid="stub-tooltip"><slot /></span>',
		props: ['placement', 'content'],
	},
	N8nIcon: {
		template: '<i v-bind="$attrs" :data-icon="icon"></i>',
		props: ['icon', 'size'],
	},
	N8nText: { template: '<span v-bind="$attrs"><slot/></span>' },
	N8nActionDropdown: { template: '<div />' },
	Transition: { template: '<div><slot/></div>' },
};

// Common reset shared by every describe block below. Each describe's own
// beforeEach calls this first, then applies its own divergent setup
// (permission defaults, spy restoration, or mocks it alone exercises).
function notFoundError() {
	return Object.assign(new Error('Agent not found'), { httpStatusCode: 404 });
}

/**
 * Model the server for client-minted ids: a pending artifact's id has no row
 * behind it until this view creates one, so the hydration probe 404s first and
 * resolves afterwards. Without this a pending test silently exercises the
 * already-persisted path instead.
 */
function mockPendingAgentRow(...pendingIds: string[]) {
	const absent = new Set(pendingIds);
	getAgentMock.mockImplementation(async (_context, projectId: string, id: string) => {
		const created = createAgentMock.mock.calls.some(
			(call) => (call[3] as { id?: string } | undefined)?.id === id,
		);
		if (absent.has(id) && !created) throw notFoundError();
		return makeAgentResponse({ id, projectId });
	});
}

function resetViewMocks() {
	builderExperimentMock.enrollment = undefined;
	setupHeaderVariant.value = undefined;
	fullWidthAiPanelEnabled.value = false;
	vi.clearAllMocks();
	for (let index = localStorage.length - 1; index >= 0; index--) {
		const key = localStorage.key(index);
		if (
			key?.startsWith('N8N_AGENT_PREVIEW_OPEN') ||
			key?.startsWith('N8N_AGENT_AI_PANEL_OPEN') ||
			key === 'N8N_AGENT_AI_PANEL_WIDTH' ||
			key?.startsWith('N8N_AGENT_BUILDER_')
		) {
			localStorage.removeItem(key);
		}
	}
	routerPush.mockReset();
	routerReplace.mockReset();
	baseTextMock.mockReset();
	baseTextMock.mockImplementation(baseTextFn);
	fetchSessionThreadsMock.mockReset();
	fetchSessionThreadsMock.mockImplementation(fetchSessionThreads);
	getSessionThreadDetailMock.mockReset();
	getSessionThreadDetailMock.mockRejectedValue({ httpStatusCode: 404 });
	upsertSessionThreadMock.mockClear();
	resetSessionStoreMock.mockClear();
	startSessionAutoRefreshMock.mockReset();
	stopSessionAutoRefreshMock.mockReset();
	openModalWithDataMock.mockReset();
	closeModalMock.mockReset();
	for (const key of Object.keys(modalsByIdMock)) delete modalsByIdMock[key];
	routeParams.projectId = 'p1';
	routeParams.agentId = 'a1';
	routeState.name = AGENT_BUILDER_VIEW;
	routeGuards.leave = undefined;
	routeGuards.update = undefined;
	agentEvalsFlagMock.enabled = false;
	n8nChatFlag.value = false;
	generateDraftCasesMock.mockReset();
	generateDraftCasesMock.mockResolvedValue({ cases: [] });
	for (const key of Object.keys(routeQuery)) delete routeQuery[key];
	sessionThreads.length = 0;
	fetchedSessionThreads.length = 0;
	previewSessionThreads.length = 0;
	fetchedPreviewThreads.length = 0;
	previewSessionsLoading.value = false;
	history.replaceState({}, '');
	unsavedAgentIds.clear();
	sessionStorage.removeItem('N8N_DEBOUNCE_MULTIPLIER');
	// Reset to a built agent; tests that need an unbuilt agent override locally.
	intendedConfig = {
		name: 'Agent One',
		instructions: 'You are a helpful assistant.',
	};
	mockConfig.value = withDefaultLlm(intendedConfig);
	mockConfigHash.value = 'hash-1';
	updateConfigMock.mockReset();
	updateConfigMock.mockImplementation(
		async (_projectId: string, _agentId: string, data: TestAgentConfig) => ({
			config: data,
			versionId: 'v1',
			stale: false,
		}),
	);
	repointConfigMock.mockReset();
	repointConfigMock.mockImplementation(() => {
		mockConfig.value = null;
		mockConfigHash.value = undefined;
	});
	// Clear unused one-shot responses before another test can consume them.
	getAgentMock.mockReset();
	getAgentMock.mockImplementation(async () => makeAgentResponse());
	createAgentSkillMock.mockReset();
	updateAgentSkillMock.mockReset();
	createAgentMock.mockReset();
	createAgentMock.mockImplementation(async (_context, _projectId, name, options) =>
		makeCreationResponse(options?.config, { id: options?.id, name }),
	);
	persistPendingAgentMock.mockReset();
	persistPendingAgentMock.mockImplementation(async (_context, threadId, request) => ({
		agent: makeCreationResponse(request.config, { id: request.agentId, name: request.name }),
		thread: { id: threadId },
	}));
	getIntegrationStatusMock.mockResolvedValue({ status: 'connected', integrations: [] });
	getAgentConfigValidationMock.mockReset();
	getAgentConfigValidationMock.mockResolvedValue({ status: 'valid', issues: [] });
	getAgentWriteLockMock.mockResolvedValue(null);
	// No lock is held by default, so the tab is editable and the first edit
	// requests the (lazy) write lock — the same state as a fresh builder tab.
	rootStoreMock.pushRef = 'tab-1';
	usersStoreMock.currentUserId = 'user-1';
	usersStoreMock.usersById = {};
	getAgentTasksMock.mockReset();
	getAgentTasksMock.mockResolvedValue([]);
	listAgentFilesMock.mockReset();
	listAgentFilesMock.mockResolvedValue([]);
	uploadAgentFilesMock.mockReset();
	uploadAgentFilesMock.mockResolvedValue([]);
	showErrorMock.mockReset();
	showMessageMock.mockReset();
	handoffMock.mockReset();
	setPrefillMock.mockReset();
	submitSuggestionMock.mockReset();
	createAgentTaskMock.mockReset();
	createAgentTaskMock.mockResolvedValue({ id: 'task-1' });
	pushConnectMock.mockReset();
	pushSendMock.mockReset();
	pushListeners.clear();
	fetchConfigMock.mockReset();
	builderTelemetryMock.fetchInitialTriggersBaseline.mockResolvedValue(null);
	favoritesStoreMock.isFavorite.mockReturnValue(false);
	instanceAiAvailableRef.value = true;
	instanceAiReadyRef.value = true;
}

// Load the view after the shared mocks exist. Module loading must finish before
// tests start, so a cold transform cannot outlive a test and mount in the next one.
const { default: AgentBuilderView } = await import('../views/AgentBuilderView.vue');
const { AGENT_SESSION_ASSISTANT_KEY } = await import('../components/agentBuilderInjectionKeys');

describe('AgentBuilderView — preview routing', () => {
	it('shares the Test dock with visualization and preserves it when returning to the builder', async () => {
		const wrapper = await renderView({
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section data-testid="visualization-stub" />',
					props: ['root', 'isRunning', 'activeNodeIds', 'isPreviewOpen'],
					emits: ['open-preview', 'close-preview', 'close'],
				},
			},
		});
		wrapper.getComponent({ name: 'AgentBuilderHeader' }).vm.$emit('visualize');
		await nextTick();
		const visualization = wrapper.getComponent({ name: 'AgentVisualization' });
		const dock = wrapper.getComponent({ name: 'AgentTestDock' });
		const originalDock = dock.vm;
		visualization.vm.$emit('open-preview');
		await flushPromises();
		expect(dock.props('isOpen')).toBe(true);
		expect(dock.props('forceDocked')).toBe(true);
		expect(dock.props('inline')).toBe(false);
		expect(
			wrapper
				.getComponent({ name: 'AgentBuilderEditorColumn' })
				.getComponent({ name: 'AgentModal' })
				.props('open'),
		).toBe(false);
		expect(visualization.attributes('style')).toContain('left:');
		dock.vm.$emit('update:streaming', true);
		dock.vm.$emit('stream-event', {
			type: 'tool-execution-start',
			toolCallId: 'a',
			toolName: 'find_file',
			startTime: 1,
		});
		await nextTick();
		expect(visualization.props('isRunning')).toBe(true);
		expect(visualization.props('activeNodeIds')).toContain('knowledge');
		visualization.vm.$emit('close');
		await nextTick();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).vm).toBe(originalDock);
		expect(dock.props('isOpen')).toBe(true);
		expect(dock.props('forceDocked')).toBe(false);
	});
	it('opens the standalone canvas by default, keeps chat open, and moves settings into a dialog', async () => {
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section data-testid="canvas-stub" />',
					props: ['root', 'isRunning', 'canEdit'],
					emits: ['edit', 'add'],
				},
			},
		});
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		const editor = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
		expect(header.props('canvasBuilder')).toBe(true);
		expect(wrapper.find('[data-testid="agent-ai-dock"]').isVisible()).toBe(true);
		expect(editor.props('canvasMode')).toBe(true);
		expect(editor.props('canvasSection')).toBeUndefined();
		header.vm.$emit('settings');
		await flushPromises();
		expect(editor.props('canvasSection')).toBe('settings');
		editor.vm.$emit('close-section');
		await nextTick();
		expect(editor.props('canvasSection')).toBeUndefined();
		wrapper.getComponent(N8nSegmentControl).vm.$emit('update:modelValue', 'sessions');
		await flushPromises();
		expect(editor.props('canvasMode')).toBe(false);
		expect(editor.props('activeMainTab')).toBe('sessions');
		expect(wrapper.find('[data-testid="canvas-stub"]').exists()).toBe(false);
	});
	it('shares a resized chat width across Build, Test, and Sessions and centers navigation over the workspace', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const vm = wrapper.vm as unknown as { builderHostWidth: number; builderContainerWidth: number };
		vm.builderHostWidth = 1440;
		vm.builderContainerWidth = 1440;
		await nextTick();
		const dock = wrapper.get('[data-testid="agent-ai-dock"]');
		const resize = dock.getComponent(N8nResizeWrapper);
		expect(resize.props('isResizingEnabled')).toBe(true);
		expect(resize.props('width')).toBe(720);
		const navigation = wrapper.get('[data-testid="agent-builder-workspace-navigation"]');
		expect(navigation.attributes('style')).toContain('left: 720px');
		expect(
			wrapper.getComponent({ name: 'AgentBuilderHeader' }).element.contains(navigation.element),
		).toBe(false);
		resize.vm.$emit('resize', {
			width: 540,
			height: 700,
			x: 540,
			y: 300,
			dX: -180,
			dY: 0,
			direction: 'right',
		});
		await nextTick();
		expect(resize.props('width')).toBe(540);
		expect(navigation.attributes('style')).toContain('left: 540px');
		expect(wrapper.getComponent({ name: 'AgentVisualization' }).attributes('style')).toContain(
			'left: 540px',
		);
		const tabs = wrapper.getComponent(N8nSegmentControl);
		tabs.vm.$emit('update:modelValue', 'sessions');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('activeMainTab')).toBe(
			'sessions',
		);
		expect(resize.props('width')).toBe(540);
		expect(navigation.attributes('style')).toContain('left: 540px');
		tabs.vm.$emit('update:modelValue', 'agent');
		await flushPromises();
		await wrapper
			.getComponent({ name: 'InstanceAiChatPanel' })
			.get('[data-testid="agent-builder-mode-test"]')
			.trigger('click');
		await flushPromises();
		expect(dock.classes()).toContain('testModeActive');
		expect(resize.props('isResizingEnabled')).toBe(true);
		expect(resize.props('width')).toBe(540);
		expect(wrapper.get('[data-testid="agent-builder-container"]').attributes('style')).toContain(
			'--agent-preview-chat-column-width: 540px',
		);
	});

	it('opens the configured channel directly and keeps permission checks in its modal', async () => {
		agentPermissionsMock.canUpdate.value = false;
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section />',
					emits: ['edit'],
				},
				AgentChannelModal: {
					name: 'AgentChannelModal',
					template: '<section />',
					props: ['open', 'view', 'disabled', 'agentId', 'projectId'],
					emits: ['update:open'],
				},
			},
		});
		const canvas = wrapper.getComponent({ name: 'AgentVisualization' });
		canvas.vm.$emit('edit', 'channel:slack');
		await nextTick();
		const modal = wrapper.getComponent({ name: 'AgentChannelModal' });
		expect(modal.props()).toMatchObject({
			open: true,
			view: 'slack_edit',
			agentId: 'a1',
			projectId: 'p1',
			disabled: true,
		});
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('canvasSection'),
		).toBeUndefined();
		modal.vm.$emit('update:open', false);
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentChannelModal' }).exists()).toBe(false);
	});
	it('opens the selected schedule in the existing task modal', async () => {
		intendedConfig = {
			...intendedConfig!,
			tasks: [{ type: 'task', id: 'task-1', enabled: false }],
		};
		const task = {
			id: 'task-1',
			name: 'Morning check',
			objective: 'Check updates',
			cronExpression: '0 9 * * *',
			timezone: 'UTC',
		};
		getAgentTasksMock.mockResolvedValue([task]);
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section />',
					emits: ['edit'],
				},
			},
		});
		wrapper.getComponent({ name: 'AgentVisualization' }).vm.$emit('edit', 'task:task-1');
		await nextTick();
		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: AGENT_TASK_MODAL_KEY,
				data: expect.objectContaining({
					task,
					taskState: { enabled: false },
					projectId: 'p1',
					agentId: 'a1',
				}),
			}),
		);
	});

	it('opens the approval configuration modal directly when editing an approval on the canvas', async () => {
		const slackApproval = {
			id: 'rev-slack',
			method: 'channel' as const,
			channel: 'slack' as const,
			recipient: { kind: 'channel' as const, id: 'C123', name: '#test-channel-2' },
			name: '#test-channel-2',
		};
		intendedConfig = {
			...intendedConfig!,
			hitlConfigurations: [slackApproval],
		};
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section />',
					emits: ['edit'],
				},
				AgentHitlConfigurationModal: {
					name: 'AgentHitlConfigurationModal',
					props: ['configuration', 'context', 'projectId'],
					emits: ['save', 'remove', 'close'],
					template: '<div data-testid="hitl-config-modal-stub" />',
				},
			},
		});

		wrapper.getComponent({ name: 'AgentVisualization' }).vm.$emit('edit', 'approval:rev-slack');
		await nextTick();

		const modal = wrapper.findComponent({ name: 'AgentHitlConfigurationModal' });
		expect(modal.exists()).toBe(true);
		expect(modal.props('configuration')).toEqual(slackApproval);
		expect(modal.props('projectId')).toBe('p1');
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('canvasSection'),
		).toBeUndefined();

		modal.vm.$emit('save', { ...slackApproval, name: 'Updated approval', nameOverridden: true });
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentHitlConfigurationModal' }).exists()).toBe(false);
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig')
				?.hitlConfigurations,
		).toEqual([{ ...slackApproval, name: 'Updated approval', nameOverridden: true }]);

		wrapper.getComponent({ name: 'AgentVisualization' }).vm.$emit('edit', 'approval:rev-slack');
		await nextTick();
		wrapper.getComponent({ name: 'AgentHitlConfigurationModal' }).vm.$emit('remove');
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentHitlConfigurationModal' }).exists()).toBe(false);
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig')
				?.hitlConfigurations,
		).toEqual([]);
	});

	it('deletes individual items and entire groups from the canvas hover toolbar', async () => {
		intendedConfig = {
			...intendedConfig!,
			memory: { enabled: true, storage: 'n8n' },
			mcpServers: [
				{ name: 'GitHub', url: 'https://mcp.github.example' },
				{ name: 'Linear', url: 'https://mcp.linear.example' },
			],
		};
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section />',
					emits: ['delete'],
				},
			},
		});

		const canvas = wrapper.getComponent({ name: 'AgentVisualization' });
		canvas.vm.$emit('delete', {
			id: 'mcp-0',
			editSection: 'mcp:GitHub',
			label: 'GitHub',
			icon: 'mcp',
		});
		await nextTick();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig')?.mcpServers,
		).toEqual([{ name: 'Linear', url: 'https://mcp.linear.example' }]);

		canvas.vm.$emit('delete', { id: 'mcp', label: 'MCP servers', icon: 'plug' });
		await nextTick();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig')?.mcpServers,
		).toEqual([]);

		canvas.vm.$emit('delete', { id: 'memory', label: 'Memory', icon: 'brain' });
		await nextTick();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig')?.memory,
		).toBeUndefined();
	});

	it.each([
		{ chatWidth: 'current', testChat: 'dock' },
		{ chatWidth: 'wide', testChat: 'dock' },
		{ chatWidth: 'current', testChat: 'inline' },
	])(
		'uses a 50/50 shared chat and canvas despite the assigned layout $chatWidth/$testChat',
		async (layout) => {
			builderExperimentMock.layout = layout;
			builderExperimentMock.enrollment = { name: 'builder', variant: 'control' };
			trackExperimentExposure.mockClear();
			const wrapper = await renderView({ props: { builderLayout: undefined } });
			const vm = wrapper.vm as unknown as {
				builderHostWidth: number;
				builderContainerWidth: number;
			};
			vm.builderHostWidth = 1440;
			vm.builderContainerWidth = 1440;
			await nextTick();
			const canvas = wrapper.getComponent({ name: 'AgentVisualization' });
			expect(canvas.attributes('style')).toContain('left: 720px');
			expect(wrapper.find('[data-testid="agent-visualization-test"]').exists()).toBe(true);
			const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			const preview = wrapper.getComponent({ name: 'AgentTestDock' });
			expect(assistant.props('closable')).toBe(true);
			expect(preview.props('inline')).toBe(true);
			expect(preview.props('closable')).toBe(true);
			expect(trackExperimentExposure).not.toHaveBeenCalled();
			const originalAssistant = assistant.vm;
			const aiDock = wrapper.get('[data-testid="agent-ai-dock"]');
			expect(aiDock.classes()).not.toContain('aiDockClosed');
			assistant.vm.$emit('close');
			await nextTick();
			expect(assistant.props('visible')).toBe(false);
			expect(aiDock.classes()).toContain('aiDockClosed');
			expect(aiDock.attributes('aria-hidden')).toBe('true');
			expect(canvas.attributes('style')).not.toContain('left: 720px');
			await wrapper.get('[data-testid="agent-visualization-test"]').trigger('click');
			await flushPromises();
			expect(preview.props('isOpen')).toBe(true);
			expect(assistant.props('visible')).toBe(false);
			expect(canvas.attributes('style')).toContain('left: 720px');
			preview.vm.$emit('open-build');
			await nextTick();
			expect(assistant.props('visible')).toBe(true);
			expect(aiDock.classes()).not.toContain('aiDockClosed');
			expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm).toBe(originalAssistant);
			await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
			await flushPromises();
			expect(preview.props('isOpen')).toBe(true);
			expect(assistant.props('visible')).toBe(false);
			expect(canvas.attributes('style')).toContain('left: 720px');
			preview.vm.$emit('close');
			await nextTick();
			expect(preview.props('isOpen')).toBe(false);
			expect(preview.element.parentElement?.className).toContain('previewResizeClosed');
			expect(canvas.attributes('style')).not.toContain('left: 720px');
			await wrapper.get('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
			expect(preview.props('isOpen')).toBe(true);
			expect(preview.element.parentElement?.className).not.toContain('previewResizeClosed');
			expect(wrapper.getComponent({ name: 'AgentTestDock' }).vm).toBe(preview.vm);
		},
	);

	it('keeps the canvas and shared chat when experiment assignment arrives late', async () => {
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section data-testid="canvas-stub" />',
				},
			},
		});
		expect(wrapper.find('[data-testid="canvas-stub"]').exists()).toBe(true);
		builderExperimentMock.enrollment = { name: 'builder', variant: 'control' };
		await nextTick();
		expect(wrapper.find('[data-testid="canvas-stub"]').exists()).toBe(true);
		expect(wrapper.getComponent({ name: 'AgentBuilderHeader' }).props('canvasBuilder')).toBe(true);
	});

	it('uses the existing configuration actions from the standalone canvas', async () => {
		intendedConfig = {
			...intendedConfig!,
			tools: [{ type: 'workflow', workflow: 'Look up records' }],
			subAgents: { agents: [{ agentId: 'research', useWhen: 'Research a topic' }] },
		};
		const wrapper = await renderView({
			props: { builderLayout: undefined },
			stubs: {
				AgentVisualization: {
					name: 'AgentVisualization',
					template: '<section />',
					emits: ['edit', 'add'],
				},
			},
		});
		const canvas = wrapper.getComponent({ name: 'AgentVisualization' });
		canvas.vm.$emit('edit', 'instructions');
		await nextTick();
		expect(wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('canvasSection')).toBe(
			'instructions',
		);
		expect(
			wrapper
				.getComponent({ name: 'AgentBuilderEditorColumn' })
				.getComponent({ name: 'AgentModal' })
				.props(),
		).toMatchObject({
			open: true,
			title: 'agents.builder.visualization.instructions',
			bodyScrollable: false,
		});
		const instructionsEditor = wrapper.getComponent(N8nMarkdownEditor);
		expect(instructionsEditor.props()).toMatchObject({
			variant: 'ghost',
			allowExpandedView: false,
		});
		expect(wrapper.find('[data-testid="agent-info-panel"]').exists()).toBe(false);
		instructionsEditor.vm.$emit('update:modelValue', 'Use clear instructions.');
		await nextTick();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig').instructions,
		).toBe('You are a helpful assistant.');
		document.body
			.querySelector<HTMLButtonElement>('[data-testid="agent-canvas-modal-save"]')
			?.click();
		await nextTick();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig').instructions,
		).toBe('Use clear instructions.');
		canvas.vm.$emit('edit', 'tool-0');
		await nextTick();
		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: AGENT_TOOL_CONFIG_MODAL_KEY,
				data: expect.objectContaining({
					toolRef: { type: 'workflow', workflow: 'Look up records' },
				}),
			}),
		);
		canvas.vm.$emit('edit', 'sub-agent:research');
		await nextTick();
		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: AGENT_SUB_AGENTS_MODAL_KEY,
				data: expect.objectContaining({
					selectedAgent: { id: 'research', name: 'research' },
					useWhen: 'Research a topic',
				}),
			}),
		);
		canvas.vm.$emit('add', 'tools');
		await nextTick();
		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({ name: AGENT_TOOLS_MODAL_KEY }),
		);
		canvas.vm.$emit('edit', 'invocation');
		await nextTick();
		const channelModal = wrapper.getComponent({ name: 'AgentChannelModal' });
		expect(channelModal.props('view')).toBe('list');
		expect(channelModal.props('triggerTabs')).toBe(true);
		channelModal.vm.$emit('update:open', false);
		await nextTick();
		const editorColumn = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
		canvas.vm.$emit('edit', 'instructions');
		await nextTick();
		expect(editorColumn.props('canvasSection')).toBe('instructions');
		expect(editorColumn.getComponent(N8nMarkdownEditor).props('containerClass')).toBeTruthy();
		canvas.vm.$emit('edit', 'model');
		await nextTick();
		expect(editorColumn.props('canvasSection')).toBe('model');
		expect(editorColumn.findComponent({ name: 'AgentInfoPanel' }).exists()).toBe(true);

		// Closing the assistant exposes a canvas-layered reopen button that restores it.
		wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('close');
		await nextTick();
		const reopenButton = wrapper.get('[data-testid="agent-builder-instance-ai-btn"]');
		expect(reopenButton.element.closest('[class*="aiToggleBarCanvas"]')).not.toBeNull();
		await reopenButton.trigger('click');
		await nextTick();
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);

		// Building locks the canvas and closes any open section modal.
		wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:building', true);
		await nextTick();
		expect(editorColumn.props('canvasSection')).toBeUndefined();
		canvas.vm.$emit('edit', 'model');
		await nextTick();
		expect(editorColumn.props('canvasSection')).toBeUndefined();
	});

	beforeEach(() => {
		resetViewMocks();
		vi.restoreAllMocks();
		createObjectURLSpy?.mockRestore();
		revokeObjectURLSpy?.mockRestore();
		anchorClickSpy?.mockRestore();
		createObjectURLSpy = undefined;
		revokeObjectURLSpy = undefined;
		anchorClickSpy = undefined;
		agentPermissionsMock.canCreate.value = true;
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canDelete.value = false;
		agentPermissionsMock.canPublish.value = true;
		agentPermissionsMock.canUnpublish.value = true;
		deleteAgentMock.mockReset();
		deleteAgentMock.mockResolvedValue(undefined);
		warmAgentKnowledgeSandboxMock.mockClear();
		favoritesStoreMock.toggleFavorite.mockClear();
		favoritesStoreMock.renameFavorite.mockClear();
		favoritesStoreMock.removeFavoriteLocally.mockClear();
	});

	it('renders the manual editor without an agents-page build chat', async () => {
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-build-chat-show-button"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-chat-mode-toggle"]').exists()).toBe(false);
	});

	it.each([false, true])(
		'keeps every tab selectable for a new agent (artifact: %s)',
		async (artifactMode) => {
			if (!artifactMode) history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
			else mockPendingAgentRow('a1');
			const wrapper = await renderView({
				waitForAsyncSetup: true,
				props: artifactMode
					? {
							artifactMode: true,
							artifactProjectId: 'p1',
							artifactAgentId: 'a1',
							artifactAgentPending: true,
						}
					: {},
			});
			const editor = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });

			expect(editor.props('mainTabOptions')).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ value: 'agent' }),
					expect.objectContaining({ value: 'knowledge' }),
					expect.objectContaining({ value: 'sessions' }),
					expect.objectContaining({ value: 'settings' }),
				]),
			);
			for (const tab of ['knowledge', 'sessions', 'settings', 'agent']) {
				editor.vm.$emit('update:activeMainTab', tab);
				await flushPromises();
				expect(editor.props('activeMainTab')).toBe(tab);
			}
			expect(editor.props('agentUnsaved')).toBe(true);
			expect(createAgentMock).not.toHaveBeenCalled();
			expect(fetchSessionThreadsMock).not.toHaveBeenCalled();
			expect(listAgentFilesMock).not.toHaveBeenCalled();
			expect(showErrorMock).not.toHaveBeenCalled();
		},
	);

	it('keeps unsaved Agents out of the folder move flow', async () => {
		const { useSettingsStore } = await import('@n8n/stores/settings.store');
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView({
			seedStores: () => {
				vi.spyOn(useSettingsStore(), 'isFoldersFeatureEnabled', 'get').mockReturnValue(true);
			},
			stubs: {
				AgentFolderDialog: {
					name: 'AgentFolderDialog',
					props: ['projectId', 'action'],
					template: '<div />',
				},
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		expect(header.props('headerActions')).not.toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'move-folder' })]),
		);

		header.vm.$emit('header-action', 'move-folder');
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentFolderDialog' }).props('action')).toBeNull();
		expect(createAgentMock).not.toHaveBeenCalled();

		wrapper
			.findComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:config', { instructions: 'Answer support mail' });

		await vi.waitFor(() => {
			expect(header.props('headerActions')).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'move-folder' })]),
			);
		});
	});

	it('includes the Agent name when opening the move dialog from the builder', async () => {
		const wrapper = await renderView({
			stubs: {
				AgentFolderDialog: {
					name: 'AgentFolderDialog',
					props: ['projectId', 'action'],
					template: '<div />',
				},
			},
		});
		wrapper.findComponent({ name: 'AgentBuilderHeader' }).vm.$emit('header-action', 'move-folder');
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentFolderDialog' }).props('action')).toMatchObject({
			mode: 'moveAgent',
			id: 'a1',
			name: 'Agent One',
		});
	});

	it('persists a route-backed agent only after its first configuration change', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		expect(getAgentMock).not.toHaveBeenCalled();
		expect(fetchConfigMock).not.toHaveBeenCalled();
		expect(createAgentMock).not.toHaveBeenCalled();
		expect(editor.props('agentUnsaved')).toBe(true);

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

		expect(createAgentMock).toHaveBeenCalledOnce();
		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
			id: 'a1',
			config: expect.objectContaining({ instructions: 'Answer support mail' }),
		});
		expect(history.state.instanceAiPendingAgentId).toBeUndefined();
		await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1'));
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(fetchSessionThreadsMock).toHaveBeenCalledWith('p1', 'a1');
	});

	it('keeps a new agent as a draft when it is re-entered without its history marker', async () => {
		// The Settings back link pushes a fresh history entry, which has no marker.
		unsavedAgentIds.add('a1');
		getAgentMock.mockRejectedValue(notFoundError());
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		expect(editor.props('agentUnsaved')).toBe(true);
		expect(fetchConfigMock).not.toHaveBeenCalled();
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('loads a re-entered new agent that was saved while the user was away', async () => {
		unsavedAgentIds.add('a1');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		await vi.waitFor(() => expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1'));
		expect(editor.props('agentUnsaved')).toBe(false);
		expect(unsavedAgentIds.has('a1')).toBe(false);
	});

	it('keeps folder placement before and after the first save of a pending Agent', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.folderId = 'support-folder';
		getAgentMock.mockResolvedValue(makeAgentResponse({ parentFolderId: 'support-folder' }));
		createAgentMock.mockResolvedValueOnce(
			makeCreationResponse(undefined, { parentFolderId: 'support-folder' }),
		);
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		expect(header.props('agent')).toMatchObject({ parentFolderId: 'support-folder' });
		expect(header.props('isUnsaved')).toBe(true);
		expect(createAgentMock).not.toHaveBeenCalled();

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());

		expect(createAgentMock.mock.calls[0]?.[3]).toMatchObject({
			id: 'a1',
			parentFolderId: 'support-folder',
		});
		await vi.waitFor(() => expect(header.props('isUnsaved')).toBe(false));
		expect(header.props('agent')).toMatchObject({ parentFolderId: 'support-folder' });
	});

	it('uses the saved folder placement when the URL has an old folder ID', async () => {
		routeQuery.folderId = 'old-folder';
		getAgentMock.mockResolvedValue(makeAgentResponse({ parentFolderId: null }));
		const wrapper = await renderView();
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		expect(header.props('isUnsaved')).toBe(false);
		expect(header.props('agent')).toMatchObject({ parentFolderId: null });
	});

	it('does not persist a pending agent for an auto-applied default model', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.assistantThread = 'thread-abc';
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { model: 'openai/gpt-5-mini' }, { source: 'auto' });
		await flushPromises();

		expect(createAgentMock).not.toHaveBeenCalled();
		expect(persistPendingAgentMock).not.toHaveBeenCalled();
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(editor.props('localConfig')).toEqual(
			expect.objectContaining({ model: 'openai/gpt-5-mini' }),
		);

		editor.vm.$emit('update:config', { instructions: 'x' });
		await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

		expect(persistPendingAgentMock).not.toHaveBeenCalled();
		expect(createAgentMock).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			'p1',
			expect.any(String),
			{
				id: 'a1',
				config: expect.objectContaining({ model: 'openai/gpt-5-mini', instructions: 'x' }),
			},
		);
		expect(updateConfigMock).not.toHaveBeenCalled();
	});

	it('saves manual instructions while the assistant thread is only a local draft', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.assistantThread = 'local-draft';
		persistPendingAgentMock.mockRejectedValue(new Error('Thread does not exist'));
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

		expect(createAgentMock).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			'p1',
			expect.any(String),
			{
				id: 'a1',
				config: expect.objectContaining({ instructions: 'Answer support mail' }),
			},
		);
		expect(persistPendingAgentMock).not.toHaveBeenCalled();
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('creates a pending agent itself when the panel thread runs on the Assistant agent', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.assistantThread = 'assistant-agent-thread';
		rememberAssistantAgentThread('assistant-agent-thread', 'p1');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'x' });
		await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

		expect(persistPendingAgentMock).not.toHaveBeenCalled();
		expect(createAgentMock).toHaveBeenCalledOnce();
		forgetAssistantAgentThread('assistant-agent-thread');
	});

	it('uses the agent the Assistant agent already created under the pending id', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.assistantThread = 'assistant-agent-thread';
		routeQuery.folderId = 'support-folder';
		rememberAssistantAgentThread('assistant-agent-thread', 'p1');
		createAgentMock.mockRejectedValueOnce(
			new ResponseError('An agent with this id already exists', { httpStatusCode: 409 }),
		);
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() =>
			expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' })),
		);

		expect(createAgentMock).toHaveBeenCalledOnce();
		const { moveAgent } = await import('../composables/useAgentApi');
		expect(moveAgent).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'support-folder');
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
		expect(editor.props('agentUnsaved')).toBe(false);
		forgetAssistantAgentThread('assistant-agent-thread');
	});

	it('merges a later auto-applied default model into an already-queued autosave snapshot', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		// A real edit queues an autosave snapshot for the still-unsaved agent...
		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		// ...then the seeded default model arrives before that snapshot has fired.
		// Without a reschedule the queued snapshot — already deep-copied — would
		// save without the model.
		editor.vm.$emit('update:config', { model: 'openai/gpt-5-mini' }, { source: 'auto' });

		await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

		expect(createAgentMock).toHaveBeenCalledOnce();
		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
			id: 'a1',
			config: expect.objectContaining({
				instructions: 'Answer support mail',
				model: 'openai/gpt-5-mini',
			}),
		});
		expect(updateConfigMock).not.toHaveBeenCalled();
	});

	it('starts a new agent available in n8n Chat when the flag is on', async () => {
		n8nChatFlag.value = true;
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		expect(editor.props('connectedTriggers')).toEqual(['n8n_chat']);

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());

		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
			id: 'a1',
			config: expect.objectContaining({
				integrations: [{ type: 'n8n_chat', credentialId: '' }],
			}),
		});
	});

	it('starts a new agent without channels when the flag is off', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('connectedTriggers'),
		).toEqual([]);
	});

	it('chains a second save carrying a later auto-applied default model behind an in-flight save', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const pendingCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		createAgentMock.mockReturnValueOnce(pendingCreate.promise);
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		// A real edit fires the first autosave, which stalls on the pending-agent
		// create — the agent is still unsaved while this is in flight.
		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());

		// The seeded default model arrives while that save is still in flight —
		// with no snapshot queued (it's already sent), the "rides along with the
		// draft" guard must still chain a second save rather than drop the model.
		editor.vm.$emit('update:config', { model: 'openai/gpt-5-mini' }, { source: 'auto' });
		await flushPromises();

		pendingCreate.resolve(
			makeCreationResponse(createAgentMock.mock.calls[0]?.[3].config, {
				id: 'a1',
				configHash: 'created-hash',
			}),
		);
		await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalledOnce());

		expect(updateConfigMock).toHaveBeenLastCalledWith(
			'p1',
			'a1',
			expect.objectContaining({
				instructions: 'Answer support mail',
				model: 'openai/gpt-5-mini',
			}),
			'created-hash',
		);
	});

	it('adopts an agent created concurrently without depending on the assistant thread API', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		routeQuery.assistantThread = 'thread-abc';
		createAgentMock.mockRejectedValueOnce(
			new ResponseError('An agent with this id already exists', { httpStatusCode: 409 }),
		);
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() =>
			expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' })),
		);

		expect(createAgentMock).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			'p1',
			expect.any(String),
			{
				id: 'a1',
				config: expect.objectContaining({ instructions: 'Answer support mail' }),
			},
		);
		expect(persistPendingAgentMock).not.toHaveBeenCalled();
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
		expect(history.state.instanceAiPendingAgentId).toBeUndefined();
	});

	describe('applying an eval suggestion', () => {
		// The evals tab reaches the builder through this injected hook.
		async function renderWithConfigWrite() {
			const wrapper = await renderView();
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const { provides } = editor.vm.$ as unknown as { provides: Record<symbol, unknown> };
			const runConfigWrite = provides[AGENT_CONFIG_WRITE_KEY as symbol] as AgentConfigWrite;
			fetchConfigMock.mockClear();
			return { editor, runConfigWrite };
		}

		it('locks editing while the write runs, then reloads the config', async () => {
			const { editor, runConfigWrite } = await renderWithConfigWrite();
			expect(editor.props('canEditAgent')).toBe(true);
			const gate = Promise.withResolvers<string>();

			const run = runConfigWrite(async () => await gate.promise);
			await flushPromises();

			expect(editor.props('canEditAgent')).toBe(false);
			expect(fetchConfigMock).not.toHaveBeenCalled();

			gate.resolve('done');
			await expect(run).resolves.toBe('done');

			expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
			expect(editor.props('canEditAgent')).toBe(true);
		});

		it('still reloads the config and unlocks when the write throws after the server saved', async () => {
			const { editor, runConfigWrite } = await renderWithConfigWrite();

			await expect(
				runConfigWrite(async () => {
					throw new Error('rerun failed');
				}),
			).rejects.toThrow('rerun failed');

			expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
			expect(editor.props('canEditAgent')).toBe(true);
		});

		it('unlocks even when reloading the config fails', async () => {
			const { editor, runConfigWrite } = await renderWithConfigWrite();
			fetchConfigMock.mockRejectedValueOnce(new Error('offline'));

			await expect(runConfigWrite(async () => 'ok')).resolves.toBe('ok');

			expect(editor.props('canEditAgent')).toBe(true);
		});
	});

	it('marks a route-pending agent persisted once the embedded assistant builds it externally', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('agentUnsaved')).toBe(true);

		// The assistant created the agent under our minted id — the refetch this
		// triggers must confirm the row now exists and clear the pending marker,
		// the same as `ensureAgentPersisted` does for a local edit.
		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(getAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
		expect(editor.props('agentUnsaved')).toBe(false);
		expect(history.state.instanceAiPendingAgentId).toBeUndefined();
		expect(createAgentMock).not.toHaveBeenCalled();
	});

	it('discards a stale external refresh instead of marking a different pending agent persisted', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved')).toBe(
			true,
		);

		// Stall the refetch this refresh triggers, so the target can change while
		// it is still in flight.
		const pendingGetAgent = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		getAgentMock.mockReturnValueOnce(pendingGetAgent.promise);

		vi.useFakeTimers();
		try {
			// Agent A's assistant-triggered refresh is scheduled and fires...
			agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		// ...but before it resolves the user switches to a different, still-pending
		// agent B (its own history-state marker, same as a fresh mount would read).
		(wrapper.vm as unknown as { routePendingAgentId: string | null }).routePendingAgentId = 'a2';
		history.replaceState({ instanceAiPendingAgentId: 'a2' }, '');
		routeParams.agentId = 'a2';
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved')).toBe(
			true,
		);

		pendingGetAgent.resolve(makeAgentResponse({ id: 'a1' }));
		await flushPromises();

		// A's refresh continuation must not mark agent B persisted.
		const editorB = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editorB.props('agentUnsaved')).toBe(true);
		expect(history.state.instanceAiPendingAgentId).toBe('a2');

		editorB.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
			id: 'a2',
			config: expect.objectContaining({ instructions: 'Answer support mail' }),
		});
	});

	it('settles a route-backed create before switching agents', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const pendingCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		createAgentMock.mockReturnValueOnce(pendingCreate.promise);
		getAgentMock.mockImplementation(async (_context, projectId: string, id: string) =>
			makeAgentResponse({ id, projectId }),
		);
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await nextTick();
		expect(routeGuards.update).toBeDefined();
		const navigation = routeGuards.update?.({
			params: { projectId: 'p1', agentId: 'a2' },
		});
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());

		pendingCreate.resolve(makeCreationResponse(undefined, { id: 'a1' }));
		await navigation;
		await flushPromises();

		expect(history.state.instanceAiPendingAgentId).toBeUndefined();
		const agentAHistoryState = { ...history.state };
		getAgentMock.mockClear();

		history.replaceState({}, '');
		routeParams.agentId = 'a2';
		await vi.waitFor(() =>
			expect(getAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a2'),
		);

		getAgentMock.mockClear();
		history.replaceState(agentAHistoryState, '');
		routeParams.agentId = 'a1';
		await vi.waitFor(() =>
			expect(getAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1'),
		);
		expect(editor.props('agentUnsaved')).toBe(false);
	});

	it('flushes a queued edit for an already-saved agent on an in-place switch to another agent', async () => {
		instanceAiAvailableRef.value = false;
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await nextTick();
		expect(routeGuards.update).toBeDefined();

		await routeGuards.update?.({ params: { projectId: 'p1', agentId: 'a2' } });

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ instructions: 'Answer support mail' }),
			'hash-1',
		);
	});

	it('cancels an in-place switch when flushing the queued edit fails', async () => {
		instanceAiAvailableRef.value = false;
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		updateConfigMock.mockRejectedValueOnce(new Error('save failed'));

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await nextTick();

		await expect(
			routeGuards.update?.({ params: { projectId: 'p1', agentId: 'a2' } }),
		).rejects.toThrow('save failed');
	});

	describe('when a never-saved agent fails to save', () => {
		async function renderWithFailedCreate() {
			history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
			createAgentMock.mockRejectedValue(new Error('Skill is not available to this agent'));
			const wrapper = await renderView();
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { instructions: 'Imported' });
			await nextTick();
			return wrapper;
		}

		function answerLeaveConfirmation(answer: 'onConfirm' | 'onCancel') {
			const modal = openModalWithDataMock.mock.calls
				.map((call) => call[0] as { name?: string; data: Record<typeof answer, () => void> })
				.find(({ name }) => name === AGENT_CONFIRMATION_MODAL_KEY);
			expect(modal).toBeDefined();
			modal?.data[answer]();
		}

		it('asks before leaving, and leaves without retrying the save on confirm', async () => {
			const wrapper = await renderWithFailedCreate();

			const navigation = routeGuards.leave?.({ params: {} });
			await vi.waitFor(() => answerLeaveConfirmation('onConfirm'));

			await expect(navigation).resolves.toBe(true);
			const createCalls = createAgentMock.mock.calls.length;
			wrapper.unmount();
			await flushPromises();
			expect(createAgentMock).toHaveBeenCalledTimes(createCalls);
		});

		it('stays on the agent when the user keeps editing', async () => {
			await renderWithFailedCreate();

			const navigation = routeGuards.update?.({ params: { projectId: 'p1', agentId: 'a2' } });
			await vi.waitFor(() => answerLeaveConfirmation('onCancel'));

			await expect(navigation).resolves.toBe(false);
		});

		it('still lets the embedded AI panel start a thread', async () => {
			const wrapper = await renderWithFailedCreate();
			const beforeNewThread = wrapper
				.findComponent({ name: 'InstanceAiChatPanel' })
				.props('beforeNewThread') as () => Promise<void>;

			await expect(beforeNewThread()).resolves.toBeUndefined();
			expect(createAgentMock).toHaveBeenCalled();
		});

		// The usual path: the debounced save fails first, so later flushes find no queued
		// edit and must still report the failure instead of resolving as if all was saved.
		it('starts a thread and asks before leaving after the debounced save already failed', async () => {
			const wrapper = await renderWithFailedCreate();
			await vi.waitFor(() =>
				expect(showErrorMock).toHaveBeenCalledWith(expect.any(Error), 'agents.builder.saveError'),
			);
			createAgentMock.mockClear();

			const beforeNewThread = wrapper
				.findComponent({ name: 'InstanceAiChatPanel' })
				.props('beforeNewThread') as () => Promise<void>;
			await expect(beforeNewThread()).resolves.toBeUndefined();

			const navigation = routeGuards.leave?.({ params: {} });
			await vi.waitFor(() => answerLeaveConfirmation('onConfirm'));
			await expect(navigation).resolves.toBe(true);

			wrapper.unmount();
			await flushPromises();
			expect(createAgentMock).not.toHaveBeenCalled();
		});
	});

	it('loads node types when the page opens', async () => {
		loadNodeTypesIfNotLoadedMock.mockClear();

		await renderView();

		expect(loadNodeTypesIfNotLoadedMock).toHaveBeenCalled();
	});

	it('loads credentials through the workflow-scoped credentials endpoint for the agent project', async () => {
		await renderView();

		expect(setCredentialsMock).toHaveBeenCalledWith([]);
		expect(fetchUsableCredentialsMock).toHaveBeenCalledWith({
			projectId: 'p1',
			forAgent: true,
		});
		expect(fetchAllCredentialsMock).not.toHaveBeenCalled();
	});

	it('persists a generated personalisation gradient when an existing agent is missing one', async () => {
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		const expectedGradient = getRandomAgentPersonalisationGradient(() => 0.5);
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			personalisation: undefined,
		};
		mockConfig.value = withDefaultLlm(intendedConfig);

		const wrapper = await renderView();
		await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({
				personalisation: {
					icon: 'bot',
					gradient: expectedGradient,
				},
			}),
			'hash-1',
		);
	});

	it('flushes a pending autosave and prevents browser save with Cmd/Ctrl+S', async () => {
		const wrapper = await renderView();
		updateConfigMock.mockClear();

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { name: 'Renamed agent' });
			await nextTick();
			expect(updateConfigMock).not.toHaveBeenCalled();

			const event = new KeyboardEvent('keydown', {
				key: 's',
				code: 'KeyS',
				metaKey: true,
				ctrlKey: true,
				bubbles: true,
				cancelable: true,
			});
			document.dispatchEvent(event);
			await vi.advanceTimersByTimeAsync(0);

			expect(event.defaultPrevented).toBe(true);
			expect(updateConfigMock).toHaveBeenCalledWith(
				'p1',
				'a1',
				expect.objectContaining({ name: 'Renamed agent' }),
				'hash-1',
			);
		} finally {
			vi.useRealTimers();
		}
	});

	it('opens the preview dock with a new session when requested by the route', async () => {
		localStorage.removeItem('N8N_AGENT_PREVIEW_OPEN:p1:a1');
		routeQuery[NEW_SESSION_PARAM] = 'true';

		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });

		expect(preview.props('isOpen')).toBe(true);
		expect(preview.props('effectiveSessionId')).toEqual(expect.any(String));
		expect(preview.props('effectiveSessionId')).not.toBe('thread-1');
	});

	it('selects the latest private session behind a full page of shared history', async () => {
		routeQuery[OPEN_PREVIEW_PARAM] = 'true';
		fetchedSessionThreads.push(
			...Array.from({ length: 20 }, (_, index) => ({
				id: `shared-${index}`,
				updatedAt: '2026-02-01T00:00:00Z',
				canContinueInPreview: false,
			})),
		);
		fetchedPreviewThreads.push({ id: 'thread-latest', updatedAt: '2026-01-01T00:00:00Z' });

		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });

		expect(preview.props()).toEqual(
			expect.objectContaining({ isOpen: true, effectiveSessionId: 'thread-latest' }),
		);
		expect(preview.props('sessionOptions')).toEqual([
			expect.objectContaining({ id: 'thread-latest' }),
		]);
	});

	it('does not persist generated personalisation gradients for read-only agents', async () => {
		agentPermissionsMock.canUpdate.value = false;
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			personalisation: undefined,
		};
		mockConfig.value = withDefaultLlm(intendedConfig);

		const wrapper = await renderView();
		await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();

		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('canDeleteSession')).toBe(false);
	});

	it('reloads task bodies after reverting to a published version', async () => {
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('tasksReloadKey')).toBe(0);

		wrapper
			.findComponent({ name: 'AgentBuilderHeader' })
			.vm.$emit('reverted', makeAgentResponse({ activeVersionId: 'published-version' }));
		await flushPromises();

		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('tasksReloadKey'),
		).toBe(1);
	});

	const fixEvent: AgentFixWithAssistantEvent = {
		executionId: 'exec-turn-1',
		failures: [
			{
				toolCallId: 'call-1',
				toolName: 'data_table_get_rows',
				toolDisplayName: 'Get rows from Data Table',
				error: 'Column "status" does not exist',
			},
			{
				toolCallId: 'call-2',
				toolName: 'data_table_update_row',
				toolDisplayName: 'Update row in Data Table',
				error: 'Column "status" does not exist',
			},
		],
	};

	it.each([
		{
			label: 'parent session',
			targetAgentId: 'a1',
			targetProjectId: 'p1',
			staleField: undefined,
			accepted: true,
		},
		{
			label: 'child session',
			targetAgentId: 'child-agent',
			targetProjectId: 'p1',
			staleField: undefined,
			accepted: true,
		},
		{
			label: 'another project',
			targetAgentId: 'child-agent',
			targetProjectId: 'p2',
			staleField: undefined,
			accepted: false,
		},
		{
			label: 'changed Agent route',
			targetAgentId: 'child-agent',
			targetProjectId: 'p1',
			staleField: 'agentId',
			accepted: false,
		},
		{
			label: 'changed project route',
			targetAgentId: 'child-agent',
			targetProjectId: 'p1',
			staleField: 'projectId',
			accepted: false,
		},
	] as const)(
		'handles a session handoff for $label',
		async ({ targetAgentId, targetProjectId, staleField, accepted }) => {
			handoffMock.mockReturnValueOnce(true);
			const wrapper = await renderView();
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			/** SAFETY: The editor inherits the builder's Vue providers. */
			const { provides } = editor.vm.$ as typeof editor.vm.$ & {
				provides: Record<symbol, unknown>;
			};
			/** SAFETY: This key identifies the session Assistant capability supplied by the builder. */
			const sessionAssistant = provides[AGENT_SESSION_ASSISTANT_KEY as symbol] as {
				handoff: (params: AgentTestHandoffParams) => Promise<boolean>;
			};
			const params = {
				projectId: targetProjectId,
				agentId: targetAgentId,
				threadId: 'failed-session',
				agentName: 'Agent One',
				sessionTitle: 'Failed order lookup',
				executionId: 'failed-execution',
				initialDraft: {
					text: 'Fix this error: Service unavailable',
					prefillType: 'handoff_agent_change_request',
				},
			} satisfies AgentTestHandoffParams;

			const handoff = sessionAssistant.handoff(params);
			if (staleField) routeParams[staleField] = 'changed-route';
			expect(await handoff).toBe(accepted);
			await flushPromises();

			if (!accepted) {
				expect(handoffMock).not.toHaveBeenCalled();
				return;
			}

			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(wrapper.findComponent({ name: 'InstanceAiChatPanel' }).exists()).toBe(true);
			expect(handoffMock).toHaveBeenCalledExactlyOnceWith(
				{
					source: 'agent-preview',
					agentId: targetAgentId,
					threadId: 'failed-session',
					agentName: 'Agent One',
					sessionTitle: 'Failed order lookup',
					executionId: 'failed-execution',
				},
				params.initialDraft,
			);
			expect(routerPush).not.toHaveBeenCalled();
		},
	);

	it.each([
		{ label: 'without execution context', event: undefined },
		{ label: 'with execution context', event: fixEvent },
	])(
		'opens the embedded assistant panel and hands it the active preview session $label',
		async ({ event }) => {
			handoffMock.mockReturnValueOnce(true);
			localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
			routeQuery.continueSessionId = 'thread-1';
			fetchedSessionThreads.push({
				id: 'thread-1',
				updatedAt: '2026-01-01T00:00:00Z',
				title: 'Failed order lookup',
				sessionNumber: 7,
			});

			const wrapper = await renderView();
			const preview = wrapper.findComponent({ name: 'AgentTestDock' });

			expect(preview.props('canSendToAssistant')).toBe(true);
			preview.vm.$emit('send-to-assistant', event);
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(handoffMock).toHaveBeenCalledWith(
				{
					source: 'agent-preview',
					agentId: 'a1',
					threadId: 'thread-1',
					agentName: 'Agent One',
					agentIcon: 'bot',
					sessionTitle: 'Failed order lookup',
					...(event ? { executionId: event.executionId } : {}),
				},
				event
					? {
							text: expect.any(String),
							prefillType: 'handoff_agent_change_request',
						}
					: undefined,
			);

			if (event) {
				const initialDraft = handoffMock.mock.calls[0]?.[1]?.text as string | undefined;
				expect(initialDraft).toContain(
					'Review these failed tool calls, identify the root cause, fix the agent, and verify the change.',
				);
				expect(initialDraft).toContain('Agent One');
				expect(initialDraft).toContain('Failed order lookup');
				expect(initialDraft).toContain('thread-1');
				expect(initialDraft).toContain('exec-turn-1');
				expect(initialDraft).toContain('Get rows from Data Table');
				expect(initialDraft).toContain('Update row in Data Table');
				expect(initialDraft?.match(/Column \\"status\\" does not exist/g)).toHaveLength(1);
			}
		},
	);

	it.each([
		['closes the preview once the panel accepts the hand-off', true, 'false'],
		['leaves the preview open when the panel refuses the hand-off', false, 'true'],
	])('%s', async (_label, handed, expectedStored) => {
		handoffMock.mockReturnValueOnce(handed);
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentTestDock' }).vm.$emit('send-to-assistant');
		await flushPromises();

		expect(localStorage.getItem('N8N_AGENT_PREVIEW_OPEN:p1:a1')).toBe(expectedStored);
	});

	it('clears the pending session fix before handing it to the Assistant and closing preview', async ({
		onTestFinished,
	}) => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', 'false');
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });
		const text = 'Find and fix the errors in session thread-1';
		const webHistory = createWebHistory();
		routerHistory = webHistory;
		onTestFinished(() => {
			webHistory.destroy();
			routerHistory = undefined;
		});
		webHistory.replace(webHistory.location, {
			[PENDING_ASSISTANT_HANDOFF_STATE]: { threadId: 'thread-1', text },
			existingState: 'keep',
		});
		const location = window.location.href;
		handoffMock.mockImplementationOnce(() => {
			expect(window.location.href).toBe(location);
			expect(history.state).toMatchObject({
				[PENDING_ASSISTANT_HANDOFF_STATE]: null,
				existingState: 'keep',
			});
			expect(webHistory.state[PENDING_ASSISTANT_HANDOFF_STATE]).toBeNull();
			return true;
		});

		const wrapper = await renderView();
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(handoffMock).toHaveBeenCalledExactlyOnceWith(
			{
				source: 'agent-preview',
				agentId: 'a1',
				threadId: 'thread-1',
				agentName: 'Agent One',
			},
			{ text, prefillType: 'handoff_agent_change_request' },
		);
		expect(setPrefillMock).not.toHaveBeenCalled();
		expect(routerPush).toHaveBeenCalledWith(
			expect.objectContaining({
				name: AGENT_BUILDER_VIEW,
			}),
		);
	});

	it('keeps the user in the Agent UI when Assistant setup is incomplete', async () => {
		instanceAiReadyRef.value = false;
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentTestDock' }).vm.$emit('send-to-assistant');
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('canSendToAssistant')).toBe(
			false,
		);
		expect(routerPush).not.toHaveBeenCalled();
		expect(handoffMock).not.toHaveBeenCalled();
		expect(localStorage.getItem('N8N_AGENT_PREVIEW_OPEN:p1:a1')).toBe('true');
	});

	it.each([true, false])(
		'hands credential help to the left panel (accepted: %s)',
		async (accepted) => {
			handoffMock.mockReturnValueOnce(accepted);
			modalsByIdMock[AGENT_TOOL_CONFIG_MODAL_KEY] = { open: true };
			const wrapper = await renderView();
			const request: AgentCredentialHelpRequest = {
				projectId: 'p1',
				agentId: 'a1',
				credential: {
					credentialType: 'googleDriveOAuth2Api',
					displayName: 'Google Drive',
					id: 'cred-1',
					nodeName: 'Find files',
					documentationUrl: 'https://docs.n8n.io/integrations/builtin/credentials/google/',
				},
			};
			agentsEventBus.emit('credentialHelpRequested', request);
			expect(await request.handle?.()).toBe(accepted);
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(handoffMock).toHaveBeenCalledWith(
				{ source: 'credential-modal', credential: request.credential },
				{
					text: expect.stringContaining('Google Drive'),
					prefillType: 'handoff_credential_setup',
				},
			);
			expect(wrapper.findComponent({ name: 'InstanceAiChatPanel' }).props('subject')).toMatchObject(
				{
					id: 'a1',
				},
			);
			expect(closeModalMock).toHaveBeenCalledTimes(accepted ? 1 : 0);
			if (accepted) expect(closeModalMock).toHaveBeenCalledWith(AGENT_TOOL_CONFIG_MODAL_KEY);
			expect(routerPush).not.toHaveBeenCalled();
		},
	);

	it.each([true, false])(
		'waits for queued credential help before closing configuration dialogs (accepted: %s)',
		async (accepted) => {
			routeState.name = AGENT_PREVIEW_VIEW;
			handoffMock.mockReturnValueOnce(accepted);
			modalsByIdMock[AGENT_TOOL_CONFIG_MODAL_KEY] = { open: true };
			const wrapper = await renderView();
			const request: AgentCredentialHelpRequest = {
				projectId: 'p1',
				agentId: 'a1',
				credential: { credentialType: 'openAiApi', displayName: 'OpenAI' },
			};
			agentsEventBus.emit('credentialHelpRequested', request);
			const result = request.handle?.();
			const settled = vi.fn();
			void result?.then(settled);
			await flushPromises();

			expect(routerPush).toHaveBeenCalledWith(
				expect.objectContaining({ name: AGENT_BUILDER_VIEW }),
			);
			expect(handoffMock).not.toHaveBeenCalled();
			expect(closeModalMock).not.toHaveBeenCalled();
			expect(settled).not.toHaveBeenCalled();

			routeState.name = AGENT_BUILDER_VIEW;
			await flushPromises();

			expect(await result).toBe(accepted);
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(handoffMock).toHaveBeenCalledOnce();
			expect(closeModalMock).toHaveBeenCalledTimes(accepted ? 1 : 0);
			if (accepted) expect(closeModalMock).toHaveBeenCalledWith(AGENT_TOOL_CONFIG_MODAL_KEY);
		},
	);

	it('refuses queued credential help when its builder unmounts', async () => {
		routeState.name = AGENT_PREVIEW_VIEW;
		const wrapper = await renderView();
		const request: AgentCredentialHelpRequest = {
			projectId: 'p1',
			agentId: 'a1',
			credential: { credentialType: 'openAiApi', displayName: 'OpenAI' },
		};
		agentsEventBus.emit('credentialHelpRequested', request);
		const result = request.handle?.();
		await flushPromises();
		wrapper.unmount();

		expect(await result).toBe(false);
		expect(handoffMock).not.toHaveBeenCalled();
		expect(closeModalMock).not.toHaveBeenCalled();
	});

	it('ignores credential help for another Agent and after the builder unmounts', async () => {
		const wrapper = await renderView();
		const request: AgentCredentialHelpRequest = {
			projectId: 'p1',
			agentId: 'a2',
			credential: { credentialType: 'openAiApi', displayName: 'OpenAI' },
		};
		agentsEventBus.emit('credentialHelpRequested', request);
		expect(request.handle).toBeUndefined();
		wrapper.unmount();
		request.agentId = 'a1';
		agentsEventBus.emit('credentialHelpRequested', request);
		expect(request.handle).toBeUndefined();
		expect(handoffMock).not.toHaveBeenCalled();
	});

	it('keeps Agent artifacts out of the standalone credential handoff', async () => {
		await renderView({
			props: { artifactMode: true, artifactProjectId: 'p1', artifactAgentId: 'a1' },
		});
		const request: AgentCredentialHelpRequest = {
			projectId: 'p1',
			agentId: 'a1',
			credential: { credentialType: 'openAiApi', displayName: 'OpenAI' },
		};
		agentsEventBus.emit('credentialHelpRequested', request);
		expect(request.handle).toBeUndefined();
		expect(handoffMock).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'opens the left panel with a prefilled publish prompt for an unpublished workflow (accepted: %s)',
		async (accepted) => {
			setPrefillMock.mockReturnValueOnce(accepted);
			modalsByIdMock[AGENT_TOOL_CONFIG_MODAL_KEY] = { open: true };
			const wrapper = await renderView();
			const onAccepted = vi.fn();
			const request: AgentWorkflowPublishHelpRequest = {
				projectId: 'p1',
				agentId: 'a1',
				workflow: { id: 'wf-42', name: 'Notify Sales' },
				onAccepted,
			};
			agentsEventBus.emit('workflowPublishHelpRequested', request);
			expect(await request.handle?.()).toBe(accepted);
			await flushPromises();

			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(setPrefillMock).toHaveBeenCalledWith(
				{
					text: 'Publish the "Notify Sales" workflow (ID: wf-42) so this agent can call it.',
					prefillType: 'handoff_agent_change_request',
				},
				{ preserveDirty: true },
			);
			expect(closeModalMock).toHaveBeenCalledTimes(accepted ? 1 : 0);
			expect(onAccepted).toHaveBeenCalledTimes(accepted ? 1 : 0);
			if (accepted) {
				expect(onAccepted.mock.invocationCallOrder[0]).toBeLessThan(
					closeModalMock.mock.invocationCallOrder[0],
				);
				expect(closeModalMock).toHaveBeenCalledWith(AGENT_TOOL_CONFIG_MODAL_KEY);
			}
			expect(routerPush).not.toHaveBeenCalled();
		},
	);

	it('ignores workflow publish help for another agent, artifact mode, and after unmount', async () => {
		const artifact = await renderView({
			props: { artifactMode: true, artifactProjectId: 'p1', artifactAgentId: 'a1' },
		});
		const artifactRequest: AgentWorkflowPublishHelpRequest = {
			projectId: 'p1',
			agentId: 'a1',
			workflow: { id: 'wf-42', name: 'Notify Sales' },
		};
		agentsEventBus.emit('workflowPublishHelpRequested', artifactRequest);
		expect(artifactRequest.handle).toBeUndefined();
		artifact.unmount();

		const wrapper = await renderView();
		const otherAgentRequest: AgentWorkflowPublishHelpRequest = {
			projectId: 'p1',
			agentId: 'a2',
			workflow: { id: 'wf-42', name: 'Notify Sales' },
		};
		agentsEventBus.emit('workflowPublishHelpRequested', otherAgentRequest);
		expect(otherAgentRequest.handle).toBeUndefined();
		wrapper.unmount();

		const afterUnmountRequest: AgentWorkflowPublishHelpRequest = {
			projectId: 'p1',
			agentId: 'a1',
			workflow: { id: 'wf-42', name: 'Notify Sales' },
		};
		agentsEventBus.emit('workflowPublishHelpRequested', afterUnmountRequest);
		expect(afterUnmountRequest.handle).toBeUndefined();
		expect(setPrefillMock).not.toHaveBeenCalled();
	});

	it('queues a hand-off requested from the standalone preview route and applies it once the assistant panel mounts', async () => {
		// The AI dock isn't rendered on the standalone preview route, so
		// `aiPanelRef` never resolves there — the hand-off must wait for the
		// panel to mount once the dock close navigates back to the builder.
		routeState.name = AGENT_PREVIEW_VIEW;
		handoffMock.mockReturnValueOnce(true);
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({
			id: 'thread-1',
			updatedAt: '2026-01-01T00:00:00Z',
			title: 'Failed order lookup',
		});

		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);

		wrapper.findComponent({ name: 'AgentChatPanel' }).vm.$emit('send-to-assistant');
		await flushPromises();

		expect(routerPush).toHaveBeenCalledWith(expect.objectContaining({ name: AGENT_BUILDER_VIEW }));
		expect(handoffMock).not.toHaveBeenCalled();

		// Simulate that navigation landing: the builder route renders the panel,
		// and the queued watcher applies the hand-off once it mounts.
		routeState.name = AGENT_BUILDER_VIEW;
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(handoffMock).toHaveBeenCalledWith(
			{
				source: 'agent-preview',
				agentId: 'a1',
				threadId: 'thread-1',
				agentName: 'Agent One',
				agentIcon: 'bot',
				sessionTitle: 'Failed order lookup',
			},
			undefined,
		);
	});

	it('starts a new session when the standalone preview asks for a new test run', async () => {
		routeState.name = AGENT_PREVIEW_VIEW;
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });

		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestChatPage' });
		expect(preview.props('effectiveSessionId')).toBe('thread-1');
		routerReplace.mockClear();

		preview.vm.$emit('new-session');
		await nextTick();

		const newSessionId = preview.props('effectiveSessionId');
		expect(newSessionId).not.toBe('thread-1');
		expect(preview.props('newSession')).toBe(true);
		expect(routerReplace).toHaveBeenCalledWith({
			query: expect.objectContaining({ continueSessionId: newSessionId }),
		});
	});

	it('dismisses handed-off tool calls after the assistant writes the agent', async () => {
		handoffMock.mockReturnValueOnce(true);
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00.000Z' });

		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(preview.props('dismissedFixToolCallIds')).toEqual([]);

		preview.vm.$emit('send-to-assistant', fixEvent);
		await flushPromises();
		expect(
			wrapper.findComponent({ name: 'AgentTestDock' }).props('dismissedFixToolCallIds'),
		).toEqual([]);

		agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
		await nextTick();

		expect(
			wrapper.findComponent({ name: 'AgentTestDock' }).props('dismissedFixToolCallIds'),
		).toEqual(['call-1', 'call-2']);
	});

	it('keeps handed-off tool calls when the assistant refuses the hand-off', async () => {
		handoffMock.mockReturnValueOnce(false);
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'thread-1';
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00.000Z' });

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentTestDock' }).vm.$emit('send-to-assistant', fixEvent);
		await flushPromises();
		expect(handoffMock).toHaveBeenCalled();

		agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
		await nextTick();

		expect(
			wrapper.findComponent({ name: 'AgentTestDock' }).props('dismissedFixToolCallIds'),
		).toEqual([]);
	});

	it('keeps an artifact on the selected preview session and stages the handoff in its Assistant thread', async () => {
		fetchedSessionThreads.push(
			{
				id: 'thread-latest',
				updatedAt: '2026-01-02T00:00:00Z',
				title: 'Latest session',
			},
			{
				id: 'thread-1',
				updatedAt: '2026-01-01T00:00:00Z',
				title: 'Failed order lookup',
				sessionNumber: 7,
			},
		);
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewSessionId: 'thread-1',
			},
		});
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });

		expect(preview.props('effectiveSessionId')).toBe('thread-1');
		preview.vm.$emit('send-to-assistant', fixEvent);
		await flushPromises();

		expect(handoffMock).not.toHaveBeenCalled();
		expect(wrapper.emitted('assistant-handoff')).toEqual([
			[
				expect.objectContaining({
					projectId: 'p2',
					agentId: 'a2',
					threadId: 'thread-1',
					sessionTitle: 'Failed order lookup',
					executionId: 'exec-turn-1',
					initialDraft: {
						text: expect.stringContaining(
							'Review these failed tool calls, identify the root cause, fix the agent, and verify the change.',
						),
						prefillType: 'handoff_agent_change_request',
					},
				}),
			],
		]);
	});

	it('restores a preview session that arrives while the artifact is initializing', async () => {
		fetchedSessionThreads.push(
			{ id: 'thread-latest', updatedAt: '2026-01-02T00:00:00Z' },
			{ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' },
		);
		const wrapper = await renderView({
			waitForAsyncSetup: false,
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});

		await wrapper.setProps({ artifactPreviewSessionId: 'thread-1' });
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
			'thread-1',
		);
	});

	it('falls back from an unavailable persisted artifact preview session', async () => {
		fetchedSessionThreads.push({ id: 'thread-latest', updatedAt: '2026-01-02T00:00:00Z' });
		getSessionThreadDetailMock.mockRejectedValueOnce({ httpStatusCode: 404 });
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewSessionId: 'missing-thread',
			},
		});

		await vi.waitFor(() =>
			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
				'thread-latest',
			),
		);
		expect(getSessionThreadDetailMock).toHaveBeenCalledWith('p2', 'a2', 'missing-thread');
	});

	it('keeps a valid persisted artifact preview session outside the first page', async () => {
		fetchedSessionThreads.push({ id: 'thread-latest', updatedAt: '2026-01-02T00:00:00Z' });
		const olderThread = {
			projectId: 'p2',
			agentId: 'a2',
			canContinueInPreview: true,
			id: 'thread-older-than-first-page',
			updatedAt: '2025-12-01T00:00:00Z',
			title: 'Older debugging session',
			sessionNumber: 42,
		};
		const detail = Promise.withResolvers<{ thread: SessionThread; executions: [] }>();
		getSessionThreadDetailMock.mockReturnValueOnce(detail.promise);
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewSessionId: 'thread-older-than-first-page',
			},
		});

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialized')).toBe(false);
		previewSessionsLoading.value = true;
		await nextTick();
		previewSessionsLoading.value = false;
		await nextTick();
		expect(getSessionThreadDetailMock).toHaveBeenCalledTimes(1);
		detail.resolve({ thread: olderThread, executions: [] });
		await vi.waitFor(() => expect(upsertSessionThreadMock).toHaveBeenCalledWith(olderThread));
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(preview.props('initialized')).toBe(true);
		expect(preview.props('effectiveSessionId')).toBe('thread-older-than-first-page');
		expect(preview.props('sessionTitle')).toBe('Older debugging session');
		expect(preview.props('hasSession')).toBe(true);
		expect(getSessionThreadDetailMock).toHaveBeenCalledWith(
			'p2',
			'a2',
			'thread-older-than-first-page',
		);
		// A poll can replace both pages while this older session is still open.
		sessionThreads.length = 0;
		previewSessionThreads.length = 0;
		await nextTick();
		expect(preview.props('initialized')).toBe(true);
		expect(preview.props('sessionTitle')).toBe('Older debugging session');

		preview.vm.$emit('send-to-assistant', fixEvent);
		await nextTick();
		expect(wrapper.emitted('assistant-handoff')).toEqual([
			[
				expect.objectContaining({
					initialDraft: {
						text: expect.stringContaining('"sessionNumber": 42'),
						prefillType: 'handoff_agent_change_request',
					},
				}),
			],
		]);
	});

	it.each(['route', 'artifact'])(
		'opens a read-only target from a %s in the timeline',
		async (target) => {
			const thread = {
				id: 'read-only-thread',
				projectId: 'p1',
				agentId: 'a1',
				canContinueInPreview: false,
				updatedAt: '2026-01-01T00:00:00Z',
			};
			if (target === 'route') {
				routeQuery[OPEN_PREVIEW_PARAM] = 'true';
				routeQuery.continueSessionId = thread.id;
				fetchedSessionThreads.push(thread);
			} else {
				getSessionThreadDetailMock.mockResolvedValueOnce({ thread, executions: [] });
			}

			const wrapper = await renderView({
				props:
					target === 'artifact'
						? {
								artifactMode: true,
								artifactProjectId: 'p1',
								artifactAgentId: 'a1',
								artifactPreviewSessionId: thread.id,
							}
						: {},
			});

			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialized')).toBe(false);
			expect(routerReplace).toHaveBeenCalledWith({
				name: AGENT_SESSION_DETAIL_VIEW,
				params: { projectId: 'p1', agentId: 'a1', threadId: thread.id },
			});
		},
	);

	it('does not update the shared session store when validation resolves after unmount', async () => {
		fetchedSessionThreads.push({ id: 'thread-latest', updatedAt: '2026-01-02T00:00:00Z' });
		const detail = Promise.withResolvers<{
			thread: SessionThread;
			executions: [];
		}>();
		getSessionThreadDetailMock.mockReturnValueOnce(detail.promise);
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewSessionId: 'thread-older-than-first-page',
			},
		});
		await vi.waitFor(() =>
			expect(getSessionThreadDetailMock).toHaveBeenCalledWith(
				'p2',
				'a2',
				'thread-older-than-first-page',
			),
		);

		wrapper.unmount();
		detail.resolve({
			thread: {
				id: 'thread-older-than-first-page',
				updatedAt: '2025-12-01T00:00:00Z',
			},
			executions: [],
		});
		await flushPromises();

		expect(upsertSessionThreadMock).not.toHaveBeenCalled();
	});

	it('blocks knowledge file uploads that would exceed the total size limit', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		listAgentFilesMock.mockResolvedValue([
			{
				id: 'file-1',
				agentId: 'a1',
				fileName: 'existing.txt',
				mimeType: 'text/plain',
				fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
				createdAt: '2026-06-01T10:00:00.000Z',
			},
		]);
		const wrapper = await renderView({ knowledgeBaseEnabled: true });

		wrapper
			.findComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('upload-files', [new File(['x'], 'notes.txt', { type: 'text/plain' })]);
		await flushPromises();

		expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		expect(showErrorMock).toHaveBeenCalledWith(
			expect.any(Error),
			'agents.builder.files.uploadTotalTooLarge.title',
		);
		expect(builderTelemetryMock.trackStartedFileUpload).toHaveBeenCalledWith(1);
		expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledWith('total_limit', 1);
	});

	describe('knowledge funnel telemetry', () => {
		function emitFromEditorColumn(
			wrapper: Awaited<ReturnType<typeof renderView>>,
			event: string,
			...args: unknown[]
		) {
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit(event, ...args);
		}

		function textFile(name: string, size?: number) {
			const file = new File(['x'], name, { type: 'text/plain' });
			if (size !== undefined) {
				Object.defineProperty(file, 'size', { value: size });
			}

			return file;
		}

		it('reports the knowledge tab once when the page opens on it', async () => {
			routeQuery.section = 'knowledge';
			await renderView({ knowledgeBaseEnabled: true });

			expect(builderTelemetryMock.trackOpenedKnowledgeTab).toHaveBeenCalledTimes(1);
		});

		it('reports the knowledge tab again when the user switches agents on it', async () => {
			routeQuery.section = 'knowledge';
			await renderView({ knowledgeBaseEnabled: true });
			expect(builderTelemetryMock.trackOpenedKnowledgeTab).toHaveBeenCalledTimes(1);

			routeParams.agentId = 'a2';
			await flushPromises();

			expect(builderTelemetryMock.trackOpenedKnowledgeTab).toHaveBeenCalledTimes(2);
		});

		it('reports the knowledge tab when the user switches to it', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });
			expect(builderTelemetryMock.trackOpenedKnowledgeTab).not.toHaveBeenCalled();

			emitFromEditorColumn(wrapper, 'update:activeMainTab', 'knowledge');
			await flushPromises();

			expect(builderTelemetryMock.trackOpenedKnowledgeTab).toHaveBeenCalledTimes(1);
		});

		it('reports the start of an upload and nothing else when the files pass the checks', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });

			emitFromEditorColumn(wrapper, 'upload-files', [textFile('a.txt'), textFile('b.txt')]);
			await flushPromises();

			expect(builderTelemetryMock.trackStartedFileUpload).toHaveBeenCalledWith(2);
			expect(builderTelemetryMock.trackRejectedFileUpload).not.toHaveBeenCalled();
		});

		it('reports the oversized files and still uploads the others', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });
			const smallFile = textFile('small.txt');

			emitFromEditorColumn(wrapper, 'upload-files', [
				textFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
				smallFile,
			]);
			await flushPromises();

			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [smallFile]);
		});

		it('reports the oversized files when no file is small enough', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });

			emitFromEditorColumn(wrapper, 'upload-files', [
				textFile('big-1.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
				textFile('big-2.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
			]);
			await flushPromises();

			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 2);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('reports only the later rejection when oversized files come with too many files', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });
			const files = Array.from({ length: MAX_AGENT_FILES_PER_UPLOAD + 1 }, (_, index) =>
				textFile(`file-${index}.txt`),
			);

			emitFromEditorColumn(wrapper, 'upload-files', [
				textFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
				...files,
			]);
			await flushPromises();

			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledWith(
				'too_many_files',
				MAX_AGENT_FILES_PER_UPLOAD + 1,
			);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('reports an upload with too many files', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });
			const files = Array.from({ length: MAX_AGENT_FILES_PER_UPLOAD + 1 }, (_, index) =>
				textFile(`file-${index}.txt`),
			);

			emitFromEditorColumn(wrapper, 'upload-files', files);
			await flushPromises();

			expect(builderTelemetryMock.trackRejectedFileUpload).toHaveBeenCalledWith(
				'too_many_files',
				MAX_AGENT_FILES_PER_UPLOAD + 1,
			);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('reports the start of a vector store setup', async () => {
			const wrapper = await renderView({ knowledgeBaseEnabled: true });

			emitFromEditorColumn(wrapper, 'add-vector-store');
			await flushPromises();

			expect(builderTelemetryMock.trackStartedVectorStoreSetup).toHaveBeenCalledTimes(1);
		});
	});

	it('does not generate eval cases for an unsaved agent', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView({ waitForAsyncSetup: true });
		const editor = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('agentUnsaved')).toBe(true);

		editor.vm.$emit('generate-eval-cases');
		await flushPromises();

		expect(generateDraftCasesMock).not.toHaveBeenCalled();
		expect(createAgentMock).not.toHaveBeenCalled();
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('generates eval cases and confirms the result with a toast', async () => {
		generateDraftCasesMock.mockResolvedValue({
			datasetId: 'd1',
			dataTableId: 'dt1',
			cases: [
				{ input: 'a', whatToCheck: 'x' },
				{ input: 'b', whatToCheck: 'y' },
			],
		});
		const wrapper = await renderView();

		wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('generate-eval-cases');
		await flushPromises();

		expect(generateDraftCasesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', {});
		// Nothing renders the generated cases yet, so the toast is the only
		// signal the work landed — without it the click looks like a no-op.
		expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
	});

	it('surfaces a failed eval-case generation', async () => {
		generateDraftCasesMock.mockRejectedValue(new Error('no model configured'));
		const wrapper = await renderView();

		wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('generate-eval-cases');
		await flushPromises();

		expect(showErrorMock).toHaveBeenCalled();
		expect(showMessageMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
	});

	it('uploads knowledge files for an unpublished agent', async () => {
		// Default makeAgentResponse() has activeVersionId: null (unpublished).
		const wrapper = await renderView({ knowledgeBaseEnabled: true });

		const file = new File(['x'], 'notes.txt', { type: 'text/plain' });
		wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('upload-files', [file]);
		await flushPromises();

		expect(uploadAgentFilesMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
			[file],
		);
	});

	it('always includes the Knowledge tab and keeps it selectable regardless of the knowledge base flag', async () => {
		routeQuery.section = 'knowledge';
		const withoutKnowledge = await renderView();
		expect(
			withoutKnowledge.findComponent({ name: 'AgentBuilderEditorColumn' }).props('mainTabOptions'),
		).toContainEqual(expect.objectContaining({ value: 'knowledge' }));
		expect(
			withoutKnowledge.findComponent({ name: 'AgentBuilderEditorColumn' }).props('activeMainTab'),
		).toBe('knowledge');
		expect(
			withoutKnowledge
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.props('knowledgeBaseEnabled'),
		).toBe(false);

		const withKnowledge = await renderView({ knowledgeBaseEnabled: true });
		expect(
			withKnowledge.findComponent({ name: 'AgentBuilderEditorColumn' }).props('mainTabOptions'),
		).toContainEqual(expect.objectContaining({ value: 'knowledge' }));
	});

	it('does not fetch knowledge files when the knowledge base is disabled', async () => {
		routeQuery.section = 'knowledge';
		await renderView();

		expect(listAgentFilesMock).not.toHaveBeenCalled();
	});

	it('warms the knowledge sandbox when the agent page initializes', async () => {
		await renderView({ knowledgeBaseEnabled: true });

		expect(warmAgentKnowledgeSandboxMock).toHaveBeenCalledTimes(1);
		expect(warmAgentKnowledgeSandboxMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
		);
	});

	it('does not warm the knowledge sandbox when agent loading fails', async () => {
		getAgentMock.mockRejectedValueOnce(new Error('load failed'));

		await renderView({ knowledgeBaseEnabled: true });

		expect(warmAgentKnowledgeSandboxMock).not.toHaveBeenCalled();
	});

	it('does not restart session polling when its fetch resolves after unmount', async () => {
		const deferredFetch = Promise.withResolvers<undefined>();
		fetchSessionThreadsMock.mockReturnValueOnce(deferredFetch.promise);
		const wrapper = await renderView();

		expect(fetchSessionThreadsMock).toHaveBeenCalledExactlyOnceWith('p1', 'a1');
		startSessionAutoRefreshMock.mockClear();
		stopSessionAutoRefreshMock.mockClear();

		wrapper.unmount();
		expect(stopSessionAutoRefreshMock).toHaveBeenCalledTimes(1);

		deferredFetch.resolve(undefined);
		await flushPromises();

		expect(startSessionAutoRefreshMock).not.toHaveBeenCalled();
	});

	it('reports an initial session fetch failure and keeps polling for a retry', async () => {
		const fetchError = new Error('session fetch failed');
		fetchSessionThreadsMock.mockRejectedValueOnce(fetchError);

		const wrapper = await renderView();

		expect(showErrorMock).toHaveBeenCalledWith(fetchError, 'agentSessions.showError.load');
		expect(startSessionAutoRefreshMock).toHaveBeenCalledTimes(1);

		wrapper.unmount();
	});

	it('keeps session polling owned by the latest overlapping initialize', async () => {
		const staleAgentFetch = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		getAgentMock.mockReturnValueOnce(staleAgentFetch.promise);
		const wrapper = await renderView({
			waitForAsyncSetup: false,
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a1',
			},
		});
		await flushPromises();
		expect(getAgentMock).toHaveBeenCalledTimes(1);

		await wrapper.setProps({ artifactAgentId: 'a2' });
		await flushPromises();

		expect(stopSessionAutoRefreshMock).toHaveBeenCalledTimes(1);
		expect(fetchSessionThreadsMock).toHaveBeenCalledExactlyOnceWith('p2', 'a2');
		expect(startSessionAutoRefreshMock).toHaveBeenCalledTimes(1);

		staleAgentFetch.resolve(makeAgentResponse());
		await flushPromises();

		expect(stopSessionAutoRefreshMock).toHaveBeenCalledTimes(1);
		expect(fetchSessionThreadsMock).toHaveBeenCalledExactlyOnceWith('p2', 'a2');
		expect(startSessionAutoRefreshMock).toHaveBeenCalledTimes(1);
	});

	it('shows the manual editor for unbuilt agents', async () => {
		intendedConfig = { name: 'Agent One', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));

		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-build-chat-show-button"]').exists()).toBe(false);
	});

	it.each([
		{ component: 'AgentBuilderEditorColumn', source: 'primary' },
		{ component: 'AgentBuilderEditorColumn', source: 'icon' },
	])('attributes the preview action from $component to $source', async ({ component, source }) => {
		const wrapper = await renderView();
		trackMock.mockClear();

		wrapper.findComponent({ name: component }).vm.$emit('open-preview', source);
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
		expect(routerPush).not.toHaveBeenCalled();
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_PREVIEW,
			{ agent_id: 'a1', source },
		);
	});

	it('renders the artifact test chat in the Assistant column without reserving editor space', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		try {
			const wrapper = await renderView({
				props: {
					artifactMode: true,
					artifactProjectId: 'p1',
					artifactAgentId: 'a1',
					artifactPreviewOpen: true,
					artifactPreviewChatTarget: target,
				},
			});
			const dock = wrapper.findComponent({ name: 'AgentTestDock' });
			expect(target.contains(dock.element)).toBe(true);
			expect(dock.props('overlay')).toBe(true);
			expect(dock.props('isOpen')).toBe(true);
			expect(wrapper.get('[data-testid="agent-builder-container"]').classes()).not.toContain(
				'previewOpen',
			);
			const previewWrapper = wrapper
				.findAllComponents({ name: 'ResizeWrapper' })
				.find((component) => component.element.contains(dock.element));
			expect(previewWrapper?.props('isResizingEnabled')).toBe(false);
			dock.vm.$emit('close');
			await flushPromises();
			expect(wrapper.emitted('preview-open-change')?.at(-1)).toEqual([false]);
		} finally {
			target.remove();
		}
	});

	it('uses the full editor area for the building indicator when the test chat has a host', async () => {
		const wrapper = await renderView();
		wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('open-preview', 'primary');
		await flushPromises();
		wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:building', true);
		await nextTick();
		const indicator = wrapper.getComponent({ name: 'AgentBuildingIndicator' });
		expect(indicator.element.parentElement?.style.right).not.toBe('');

		const target = document.createElement('div');
		document.body.appendChild(target);
		try {
			await wrapper.setProps({ artifactPreviewChatTarget: target });
			expect(indicator.element.parentElement?.style.right).toBe('');
		} finally {
			target.remove();
		}
	});

	it('disables legacy Test entries while the embedded Assistant works', async () => {
		const wrapper = await renderView({ stubs: { N8nButton } });
		async function setWorking(working: boolean) {
			if (!wrapper.findComponent({ name: 'InstanceAiChatPanel' }).exists()) {
				await wrapper.get('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
			}
			wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:working', working);
			await nextTick();
		}
		await setWorking(true);
		const editor = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('previewDisabledReason')).toBe('agents.builder.chatMode.building');
		const trigger = wrapper.get('[data-testid="agent-triggers-preview-chat-button"]');
		const primary = wrapper.get('[data-testid="agent-header-preview-btn"]');
		editor.vm.$emit('open-preview');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		for (const button of [primary, trigger]) {
			expect(button.attributes('aria-disabled')).toBe('true');
			expect(button.attributes('disabled')).toBeUndefined();
			await button.trigger('click');
			await flushPromises();
			expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		}
		await setWorking(false);
		expect(editor.props('previewDisabledReason')).toBeUndefined();
		for (const button of [primary, trigger]) {
			expect(button.attributes('aria-disabled')).toBeUndefined();
			expect(button.attributes('disabled')).toBeUndefined();
		}
		await trigger.trigger('click');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
	});

	it('closes an artifact Preview while editing is locked', async () => {
		const wrapper = await renderView({
			props: { artifactMode: true, artifactProjectId: 'p1', artifactAgentId: 'a1' },
		});
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		editor.vm.$emit('open-preview', 'primary');
		await flushPromises();
		expect(editor.props('isPreviewOpen')).toBe(true);

		await wrapper.setProps({ artifactEditingLocked: true });
		expect(
			wrapper.get('[data-testid="agent-header-preview-btn"]').attributes('disabled'),
		).toBeUndefined();
		await wrapper.get('[data-testid="agent-header-preview-btn"]').trigger('click');
		await flushPromises();
		expect(editor.props('isPreviewOpen')).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});

	it('opens Preview with the selected task instructions', async () => {
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		trackMock.mockClear();

		editor.vm.$emit('preview-task', 'Test these instructions');
		await flushPromises();

		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(preview.props()).toEqual(
			expect.objectContaining({
				isOpen: true,
				initialPrompt: 'Test these instructions',
			}),
		);
		expect(trackMock).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.AGENTS.USER_OPENED_AGENT_PREVIEW,
			{ agent_id: 'a1' },
		);

		preview.vm.$emit('initial-consumed');
		await nextTick();

		expect(preview.props('initialPrompt')).toBeUndefined();
	});

	it('clears selected task instructions when the active agent changes', async () => {
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('preview-task', 'Test these instructions');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialPrompt')).toBe(
			'Test these instructions',
		);

		routeParams.agentId = 'a2';
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialPrompt')).toBeUndefined();
	});

	it('opens the preview dock with the latest thread when prior sessions exist', async () => {
		fetchedSessionThreads.push(
			{ id: 'thread-latest', updatedAt: '2026-01-02T00:00:00Z' },
			{ id: 'thread-older', updatedAt: '2026-01-01T00:00:00Z' },
		);

		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('open-preview');
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props()).toEqual(
			expect.objectContaining({ isOpen: true, effectiveSessionId: 'thread-latest' }),
		);
		expect(routerPush).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		'opens the selected list session with matching URL state (artifactMode: %s)',
		async (artifactMode) => {
			routeQuery.continueSessionId = 'thread-1';
			routeQuery.section = 'sessions';
			fetchedSessionThreads.push(
				{ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' },
				{ id: 'thread-2', updatedAt: '2026-01-02T00:00:00Z' },
			);
			const wrapper = await renderView({ props: { artifactMode } });
			const editor = wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
			const { provides } = editor.vm.$ as typeof editor.vm.$ & {
				provides: Record<symbol, unknown>;
			};
			const previewAction = provides[OPEN_AGENT_PREVIEW_KEY as symbol] as {
				open: (sessionId?: string) => Promise<boolean>;
			};
			routerReplace.mockClear();

			expect(await previewAction.open('thread-2')).toBe(true);
			await flushPromises();

			expect(wrapper.getComponent({ name: 'AgentTestDock' }).props()).toMatchObject({
				isOpen: true,
				effectiveSessionId: 'thread-2',
			});
			if (artifactMode) {
				expect(routerReplace).not.toHaveBeenCalled();
			} else {
				expect(routerReplace).toHaveBeenCalledWith({
					query: { continueSessionId: 'thread-2', section: 'sessions' },
				});
			}
		},
	);

	it('opens and starts new artifact Preview sessions without route navigation', async () => {
		const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
		fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('open-preview');
		await flushPromises();

		const dock = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(dock.props('effectiveSessionId')).toBe('thread-1');
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).exists()).toBe(true);

		dock.vm.$emit('new-session');
		await flushPromises();

		expect(dock.props('effectiveSessionId')).not.toBe('thread-1');
		expect(routerPush).not.toHaveBeenCalled();
		expect(routerReplace).not.toHaveBeenCalled();
		expect(windowOpen).not.toHaveBeenCalled();
		expect(routeQuery).toEqual({});
	});

	it('opens and closes the artifact chat from the Instance AI preview state', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewOpen: false,
			},
		});
		const dock = wrapper.findComponent({ name: 'AgentTestDock' });

		expect(dock.props('isOpen')).toBe(false);

		await wrapper.setProps({ artifactPreviewOpen: true });
		expect(dock.props('isOpen')).toBe(true);

		await wrapper.setProps({ artifactPreviewOpen: false });
		expect(dock.props('isOpen')).toBe(false);
	});

	it('keeps controlled artifact chat open when the target agent changes', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactPreviewOpen: true,
			},
		});

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);

		await wrapper.setProps({ artifactProjectId: 'p3', artifactAgentId: 'a3' });
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
	});

	it.each([
		{ artifactMode: false, projectId: 'p1', agentId: 'a1' },
		{ artifactMode: true, projectId: 'p2', agentId: 'a2' },
	])(
		'records a trace-details click with artifact mode $artifactMode',
		async ({ artifactMode, projectId, agentId }) => {
			fetchedSessionThreads.push({ id: 'thread-1', updatedAt: '2026-01-01T00:00:00Z' });
			const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
			const wrapper = await renderView({
				props: {
					artifactMode,
					artifactProjectId: projectId,
					artifactAgentId: agentId,
				},
			});
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('open-preview');
			await flushPromises();
			const dock = wrapper.findComponent({ name: 'AgentTestDock' });
			routerPush.mockClear();
			expect(trackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.AGENTS.USER_CLICKED_TRACE_DETAILS_FROM_TEST_PANEL,
				expect.anything(),
			);
			trackMock.mockClear();

			dock.vm.$emit('view-trace');
			await nextTick();

			expect(routerPush).toHaveBeenCalledExactlyOnceWith({
				name: 'AgentSessionDetailView',
				params: {
					projectId,
					agentId,
					threadId: 'thread-1',
				},
			});
			expect(windowOpen).not.toHaveBeenCalled();
			expect(trackMock).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.AGENTS.USER_CLICKED_TRACE_DETAILS_FROM_TEST_PANEL,
				{ agent_id: agentId, push_ref: 'tab-1' },
			);
			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
				'thread-1',
			);
		},
	);

	it('flushes edits and persists an unsaved artifact before a Preview message', async () => {
		mockPendingAgentRow('a2');
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		editor.vm.$emit('update:config', { name: 'Ready to chat' });
		(
			wrapper.vm as unknown as { openArtifactPreview: (sessionId?: string) => void }
		).openArtifactPreview('ephemeral-thread');
		await nextTick();
		const beforeSend = wrapper
			.findComponent({ name: 'AgentTestDock' })
			.props('beforeSend') as () => Promise<void>;

		await beforeSend();

		expect(createAgentMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p2',
			'Ready to chat',
			{ id: 'a2', config: expect.objectContaining({ name: 'Ready to chat' }) },
		);
		expect(updateConfigMock).not.toHaveBeenCalled();
	});

	it('shows an error when an unsaved artifact cannot be prepared for Preview', async () => {
		const error = new Error('create failed');
		mockPendingAgentRow('a2');
		createAgentMock.mockRejectedValueOnce(error);
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});
		const { pending } = await startArtifactPreviewSend(wrapper, 'ephemeral-thread');

		await expect(pending).rejects.toBe(error);

		expect(showErrorMock).toHaveBeenCalledWith(error, 'agents.builder.preview.sendError');
	});

	it('keeps the local Preview chat mounted when its persistence event clears pending state', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});
		(
			wrapper.vm as unknown as { openArtifactPreview: (sessionId?: string) => void }
		).openArtifactPreview();
		await nextTick();
		const dock = wrapper.findComponent({ name: 'AgentTestDock' });
		const dockVm = dock.vm;
		const sessionId = dock.props('effectiveSessionId') as string;
		const beforeSend = dock.props('beforeSend') as () => Promise<void>;
		await beforeSend();
		const resetCount = resetSessionStoreMock.mock.calls.length;

		await wrapper.setProps({ artifactAgentPending: false });
		await flushPromises();

		const mountedDock = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(mountedDock.vm).toBe(dockVm);
		expect(mountedDock.props('effectiveSessionId')).toBe(sessionId);
		expect(mountedDock.props('initialized')).toBe(true);
		expect(getSessionThreadDetailMock).not.toHaveBeenCalled();
		expect(resetSessionStoreMock).toHaveBeenCalledTimes(resetCount);
	});

	it.each([
		{
			label: 'agent',
			nextProps: { artifactAgentId: 'a3', artifactAgentPending: true },
		},
		{
			label: 'project',
			nextProps: { artifactProjectId: 'p3', artifactAgentPending: true },
		},
	])(
		'closes Preview and clears local session state when the artifact $label target changes',
		async ({ nextProps }) => {
			fetchedSessionThreads.push({
				id: 'previous-agent-thread',
				updatedAt: '2026-01-01T00:00:00Z',
			});
			const wrapper = await renderView({
				props: {
					artifactMode: true,
					artifactProjectId: 'p2',
					artifactAgentId: 'a2',
				},
			});
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('open-preview');
			await flushPromises();
			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
				'previous-agent-thread',
			);

			routerPush.mockClear();
			routerReplace.mockClear();
			mockPendingAgentRow(nextProps.artifactAgentId ?? 'a2');
			await wrapper.setProps(nextProps);
			await flushPromises();

			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
			expect(wrapper.emitted('preview-open-change')).toEqual([[false], [true], [false]]);
			expect(routerPush).not.toHaveBeenCalled();
			expect(routerReplace).not.toHaveBeenCalled();
			expect(resetSessionStoreMock).toHaveBeenCalled();
			expect(fetchSessionThreadsMock).toHaveBeenCalledTimes(1);
		},
	);

	it('does not reuse or apply a persistence flight after the artifact target changes', async () => {
		const firstCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		const secondCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		createAgentMock
			.mockReturnValueOnce(firstCreate.promise)
			.mockReturnValueOnce(secondCreate.promise);
		mockPendingAgentRow('a2', 'a3');
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});
		const unsaved = () =>
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved');
		const firstSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a2')).pending;
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledTimes(1));

		await wrapper.setProps({ artifactAgentId: 'a3' });
		await flushPromises();
		const secondSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a3')).pending;
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledTimes(2));
		expect(createAgentMock.mock.calls[0]?.[3]).toEqual({ id: 'a2' });
		expect(createAgentMock.mock.calls[1]?.[3]).toEqual({ id: 'a3' });

		firstCreate.resolve(makeCreationResponse(undefined, { id: 'a2' }));
		await firstSend;
		// a2's create landing must not mark the a3 artifact saved.
		expect(unsaved()).toBe(true);

		secondCreate.resolve(makeCreationResponse(undefined, { id: 'a3' }));
		await secondSend;
		expect(unsaved()).toBe(false);
	});

	it('reuses an unresolved persistence flight when returning to its artifact target', async () => {
		const firstCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		const secondCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		createAgentMock
			.mockReturnValueOnce(firstCreate.promise)
			.mockReturnValueOnce(secondCreate.promise);
		mockPendingAgentRow('a2', 'a3');
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});

		const firstSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a2')).pending;
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledTimes(1));
		await wrapper.setProps({ artifactAgentId: 'a3' });
		await flushPromises();
		const secondSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a3')).pending;
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledTimes(2));
		await wrapper.setProps({ artifactAgentId: 'a2' });
		await flushPromises();
		const returnedSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a2-return')).pending;

		expect(createAgentMock).toHaveBeenCalledTimes(2);
		firstCreate.resolve(makeCreationResponse(undefined, { id: 'a2' }));
		secondCreate.resolve(makeCreationResponse(undefined, { id: 'a3' }));
		await Promise.all([firstSend, secondSend, returnedSend]);
		// The returning send joined a2's existing flight instead of starting a third.
		expect(createAgentMock).toHaveBeenCalledTimes(2);
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved')).toBe(
			false,
		);
	});

	it('reuses a successfully created resource when returning to its pending artifact target', async () => {
		const firstCreate = Promise.withResolvers<ReturnType<typeof makeAgentResponse>>();
		createAgentMock.mockReturnValueOnce(firstCreate.promise);
		mockPendingAgentRow('a2', 'a3');
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactAgentPending: true,
			},
		});
		const unsaved = () =>
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved');

		const firstSend = (await startArtifactPreviewSend(wrapper, 'ephemeral-a2')).pending;
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());
		await wrapper.setProps({ artifactAgentId: 'a3' });
		await flushPromises();
		firstCreate.resolve(makeCreationResponse(undefined, { id: 'a2' }));
		await firstSend;
		expect(unsaved()).toBe(true);

		await wrapper.setProps({ artifactAgentId: 'a2' });
		await flushPromises();
		const returnedSend = await startArtifactPreviewSend(wrapper, 'ephemeral-a2-return');
		await returnedSend.pending;

		// a2 was already created — returning to it reuses that row.
		expect(createAgentMock).toHaveBeenCalledOnce();
		expect(unsaved()).toBe(false);
	});

	it('restarts an in-flight draft initialization when the host reports external persistence', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		const mcpSave = Promise.withResolvers<{
			updatedCount: number;
			updatedIds: string[];
			unchangedIds: string[];
		}>();
		const { useMCPStore } = await import('@n8n/frontend-module-mcp');
		const toggleAgentMcpAccess = vi
			.spyOn(useMCPStore(), 'toggleAgentMcpAccess')
			.mockReturnValueOnce(mcpSave.promise);

		// A failed initialize() only shows a toast, then renders the editor with a
		// null agent — which silently drops the toggle below and surfaces three
		// asserts later as an autosave spy with zero calls. Fail here instead,
		// with the swallowed error visible in the spy's recorded calls.
		expect(showErrorMock).not.toHaveBeenCalled();
		const editorColumn = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editorColumn.props('agent')).toBeTruthy();

		editorColumn.vm.$emit('toggle-mcp-access', true);
		await nextTick();

		// Switching agents flushes the pending MCP debounce — same path as
		// production, and not dependent on fake timers + nextTick.
		await wrapper.setProps({ artifactAgentId: 'a3', artifactAgentPending: true });
		await flushPromises();
		expect(toggleAgentMcpAccess).toHaveBeenCalledExactlyOnceWith('a2', true);

		await wrapper.setProps({ artifactAgentPending: false });
		mcpSave.resolve({ updatedCount: 1, updatedIds: ['a2'], unchangedIds: [] });
		await flushPromises();

		expect(getAgentMock).toHaveBeenCalledWith({ baseUrl: 'http://localhost:5678' }, 'p2', 'a3');
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved')).toBe(
			false,
		);
	});

	it('creates a private chat when history contains only shared sessions', async () => {
		routeQuery[OPEN_PREVIEW_PARAM] = 'true';
		fetchedSessionThreads.push({
			id: 'shared-thread',
			updatedAt: '2026-01-01T00:00:00Z',
			canContinueInPreview: false,
		});

		const wrapper = await renderView();
		await flushPromises();
		const effectiveSessionId = wrapper
			.findComponent({ name: 'AgentTestDock' })
			.props('effectiveSessionId') as string;

		expect(routerReplace).toHaveBeenCalledWith(
			expect.objectContaining({
				query: expect.objectContaining({ continueSessionId: effectiveSessionId }),
			}),
		);
		expect(effectiveSessionId).toEqual(expect.any(String));
		expect(effectiveSessionId).not.toBe('shared-thread');
		expect(getSessionThreadDetailMock).not.toHaveBeenCalled();
	});

	it('does not open preview when the agent is not runnable', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));

		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		expect(editor.props('agent')).toEqual(expect.objectContaining({ isRunnable: false }));

		editor.vm.$emit('open-preview');
		await flushPromises();

		expect(routerPush).not.toHaveBeenCalled();
	});

	it('keeps a known continued session selected even when it has no persisted messages', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'faulty-thread';
		fetchedSessionThreads.push({ id: 'faulty-thread', updatedAt: '2026-01-01T00:00:00Z' });

		const wrapper = await renderView();
		routerReplace.mockClear();

		(
			wrapper.vm as unknown as {
				onContinueLoaded: (event: { sessionId: string; count: number }) => void;
			}
		).onContinueLoaded({ sessionId: 'faulty-thread', count: 0 });
		await nextTick();
		await flushPromises();

		expect(routerReplace).not.toHaveBeenCalled();
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
			'faulty-thread',
		);
	});

	it('replaces an unknown continued session with a fresh chat when there is no history', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'stale-missing-thread';

		const wrapper = await renderView();
		expect(getSessionThreadDetailMock).toHaveBeenCalledWith('p1', 'a1', 'stale-missing-thread');
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialized')).toBe(true);

		expect(routerReplace).toHaveBeenCalledWith(
			expect.objectContaining({
				query: expect.objectContaining({ continueSessionId: expect.any(String) }),
			}),
		);
		const replaceQuery = routerReplace.mock.calls[0]?.[0]?.query as {
			continueSessionId: string;
		};
		expect(replaceQuery.continueSessionId).not.toBe('stale-missing-thread');
		const dock = wrapper.findComponent({ name: 'AgentTestDock' });
		expect(dock.props('hasSession')).toBe(false);
		trackMock.mockClear();
		routerPush.mockClear();

		dock.vm.$emit('view-trace');
		await nextTick();

		expect(trackMock).not.toHaveBeenCalled();
		expect(routerPush).not.toHaveBeenCalled();
	});

	it('rebinds an unknown session introduced by an in-place route change', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		fetchedSessionThreads.push({ id: 'thread-latest', updatedAt: '2026-01-01T00:00:00Z' });
		const wrapper = await renderView();
		routerReplace.mockClear();
		const detail = Promise.withResolvers<never>();
		getSessionThreadDetailMock.mockReturnValueOnce(detail.promise);

		routeQuery.continueSessionId = 'stale-route-thread';
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
			'stale-route-thread',
		);

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('initialized')).toBe(false);
		detail.reject({ httpStatusCode: 404 });
		await flushPromises();

		expect(routerReplace).toHaveBeenCalledWith({
			query: expect.objectContaining({ continueSessionId: 'thread-latest' }),
		});
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('effectiveSessionId')).toBe(
			'thread-latest',
		);
	});

	it('ignores stale validation and history responses after New session takes ownership', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'stale-route-thread';
		const detail = Promise.withResolvers<{ thread: SessionThread; executions: [] }>();
		getSessionThreadDetailMock.mockReturnValueOnce(detail.promise);
		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		routerReplace.mockClear();

		preview.vm.$emit('new-session');
		await nextTick();
		const newSessionId = preview.props('effectiveSessionId') as string;
		expect(newSessionId).not.toBe('stale-route-thread');
		expect(routerReplace).toHaveBeenCalledWith({
			query: expect.objectContaining({ continueSessionId: newSessionId }),
		});
		routerReplace.mockClear();
		detail.resolve({
			thread: { id: 'stale-route-thread', canContinueInPreview: false, updatedAt: '' },
			executions: [],
		});

		(
			wrapper.vm as unknown as {
				onContinueLoaded: (event: { sessionId: string; count: number }) => void;
			}
		).onContinueLoaded({ sessionId: 'stale-route-thread', count: 0 });
		await flushPromises();

		expect(routerReplace).not.toHaveBeenCalled();
		expect(preview.props('effectiveSessionId')).toBe(newSessionId);
	});

	it('removes a new session from the URL when its empty history loads before the URL update', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		routerReplace.mockClear();
		const routeUpdate = Promise.withResolvers<void>();
		routerReplace.mockImplementationOnce(async ({ query }: { query: Record<string, string> }) => {
			await routeUpdate.promise;
			Object.assign(routeQuery, query);
		});

		preview.vm.$emit('new-session');
		await nextTick();
		const newSessionId = preview.props('effectiveSessionId') as string;
		(
			wrapper.vm as unknown as {
				onContinueLoaded: (event: { sessionId: string; count: number }) => void;
			}
		).onContinueLoaded({ sessionId: newSessionId, count: 0 });
		await flushPromises();
		expect(routerReplace).toHaveBeenCalledTimes(1);

		routeUpdate.resolve();
		await flushPromises();

		expect(routerReplace).toHaveBeenCalledTimes(2);
		expect(routerReplace.mock.lastCall?.[0]?.query).not.toHaveProperty('continueSessionId');
		expect(preview.props('effectiveSessionId')).toBe(newSessionId);
	});

	it('ignores session validation after Preview closes', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		routeQuery.continueSessionId = 'stale-route-thread';
		const detail = Promise.withResolvers<{ thread: SessionThread; executions: [] }>();
		getSessionThreadDetailMock.mockReturnValueOnce(detail.promise);
		const wrapper = await renderView();
		const preview = wrapper.findComponent({ name: 'AgentTestDock' });
		routerReplace.mockClear();

		preview.vm.$emit('close');
		await nextTick();
		detail.resolve({
			thread: { id: 'stale-route-thread', canContinueInPreview: false, updatedAt: '' },
			executions: [],
		});
		await flushPromises();

		expect(preview.props('isOpen')).toBe(false);
		expect(routerReplace).not.toHaveBeenCalled();
	});

	it('does not warm the knowledge sandbox again when switching preview sessions', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));

		const wrapper = await renderView({ knowledgeBaseEnabled: true });

		expect(warmAgentKnowledgeSandboxMock).toHaveBeenCalledTimes(1);
		expect(warmAgentKnowledgeSandboxMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
		);

		wrapper.findComponent({ name: 'AgentTestDock' }).vm.$emit('new-session');
		await nextTick();
		await flushPromises();

		expect(warmAgentKnowledgeSandboxMock).toHaveBeenCalledTimes(1);
	});

	it('clears stale prompt query params without opening a build chat', async () => {
		routeQuery.prompt = 'Build a recruiting agent';
		routeQuery.expandBuildChat = 'true';

		const wrapper = await renderView();

		expect(routerReplace).toHaveBeenCalledWith({
			query: { prompt: undefined, expandBuildChat: undefined },
		});
		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);
	});

	it('refreshes runnable state from the backend after saving manual config edits', async () => {
		const workflowTool: AgentJsonToolRef = {
			type: 'workflow',
			workflow: 'Test workflow',
			inputs: {
				constructor: { mode: 'ai' as const, description: 'Use the label.' },
				hasOwnProperty: { mode: 'fixed' as const, value: '=literal' },
			},
		};
		intendedConfig!.tools = [workflowTool];
		getAgentMock
			.mockResolvedValueOnce(makeAgentResponse({ isRunnable: false }))
			.mockResolvedValueOnce(makeAgentResponse({ isRunnable: true, versionId: 'v2' }));
		updateConfigMock.mockResolvedValueOnce({
			config: withDefaultLlm({ name: 'Agent One', instructions: 'You are a helpful assistant.' }),
			versionId: 'v2',
			stale: false,
		});

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			isBuilt: boolean;
			setupTasks: SetupTask[];
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};

		expect(vm.isBuilt).toBe(false);
		expect(vm.setupTasks.find((task) => task.id === 'test-agent')?.visible).toBe(false);

		vm.onConfigFieldUpdate({ instructions: 'Updated instructions' });
		await vm.flushAutosave();
		await nextTick();

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ tools: [workflowTool] }),
			'hash-1',
		);
		expect(getAgentMock).toHaveBeenLastCalledWith({ baseUrl: 'http://localhost:5678' }, 'p1', 'a1');
		expect(vm.isBuilt).toBe(true);
		expect(vm.setupTasks.find((task) => task.id === 'test-agent')?.visible).toBe(true);
	});

	it('refreshes full config after channel connection changes the agent', async () => {
		const wrapper = await renderView();
		const triggers = wrapper.findComponent({ name: 'AgentTriggersSection' });

		fetchConfigMock.mockClear();
		getAgentMock.mockClear();
		triggers.vm.$emit('agent-changed');
		await nextTick();

		expect(getAgentMock).toHaveBeenCalledWith({ baseUrl: 'http://localhost:5678' }, 'p1', 'a1');
		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
	});
});

describe('AgentBuilderView — configuration validation', () => {
	beforeEach(() => {
		resetViewMocks();
		setupHeaderVariant.value = AGENT_SETUP_HEADER_EXPERIMENT.variant;
		vi.restoreAllMocks();
		createObjectURLSpy?.mockRestore();
		revokeObjectURLSpy?.mockRestore();
		anchorClickSpy?.mockRestore();
		createObjectURLSpy = undefined;
		revokeObjectURLSpy = undefined;
		anchorClickSpy = undefined;
		agentPermissionsMock.canCreate.value = true;
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canDelete.value = false;
		agentPermissionsMock.canPublish.value = true;
		agentPermissionsMock.canUnpublish.value = true;
		warmAgentKnowledgeSandboxMock.mockClear();
	});

	it('fetches validation on initial load and forwards the status to the header', async () => {
		getAgentConfigValidationMock.mockResolvedValue({
			status: 'invalid',
			issues: [{ code: 'missing_credential', path: 'credential', capability: { kind: 'agent' } }],
		});

		const wrapper = await renderView();

		expect(getAgentConfigValidationMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p1',
			'a1',
		);
		const header = wrapper.find('[data-testid="stub-agent-builder-header"]');
		expect(header.attributes('data-config-validation-status')).toBe('invalid');
	});

	it.each(
		[undefined, false, true, 'control', 'variant'].flatMap((variant) =>
			[false, true].map((artifactMode) => ({ variant, artifactMode })),
		),
	)(
		'places setup tasks for flag $variant (artifact mode: $artifactMode)',
		async ({ variant, artifactMode }) => {
			setupHeaderVariant.value = variant;
			const wrapper = await renderView({
				props: { artifactMode, artifactProjectId: 'p1', artifactAgentId: 'a1' },
			});
			const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const host = variant === 'variant' ? editor : header;
			const other = variant === 'variant' ? header : editor;

			expect(host.props('tasks')).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'add-tool' })]),
			);
			expect(other.props('tasks')).toBeUndefined();
			const tasks = host.props('tasks') as SetupTask[];
			host.vm.$emit(
				'setup-task-action',
				tasks.find((task) => task.id === 'test-agent'),
			);
			await flushPromises();
			expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
			await wrapper.setProps({ artifactEditingLocked: true });
			expect(host.props('tasks')).toBeUndefined();
			expect(other.props('tasks')).toBeUndefined();
		},
	);

	it('moves setup tasks when the flag loads after the view', async () => {
		setupHeaderVariant.value = undefined;
		const wrapper = await renderView();
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(header.props('tasks')).toBeDefined();
		expect(editor.props('tasks')).toBeUndefined();

		setupHeaderVariant.value = AGENT_SETUP_HEADER_EXPERIMENT.variant;
		await nextTick();
		expect(header.props('tasks')).toBeUndefined();
		expect(editor.props('tasks')).toBeDefined();
	});

	it('shows setup tasks after the assistant finishes building an agent artifact', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p1',
				artifactAgentId: 'a1',
				artifactEditingLocked: true,
			},
		});
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		expect(editor.props('tasks')).toBeUndefined();

		await wrapper.setProps({ artifactEditingLocked: false });
		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'add-tool', state: 'todo' })]),
		);

		await wrapper.setProps({ artifactEditingLocked: true });
		expect(editor.props('tasks')).toBeUndefined();
	});

	it.each([false, true])(
		'shows the test setup task only when the header can open preview (isRunnable: %s)',
		async (isRunnable) => {
			getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable }));
			intendedConfig = {
				name: 'Agent One',
				...defaultLlmConfig,
				instructions: 'Help the user',
				tools: [{ type: 'custom', id: 'custom_tool' }],
			};

			const wrapper = await renderView();
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const preview = wrapper.findComponent({ name: 'AgentTestDock' });
			const vm = wrapper.vm as unknown as { setupTasks: SetupTask[] };
			const testTask = vm.setupTasks.find((task) => task.id === 'test-agent');

			expect(editor.props('agent').isRunnable).toBe(isRunnable);
			expect(preview.props('isOpen')).toBe(false);

			editor.vm.$emit('setup-task-action', testTask);
			await flushPromises();

			expect(preview.props('isOpen')).toBe(isRunnable);
			expect(testTask).toEqual(expect.objectContaining({ state: 'todo', visible: isRunnable }));
			const visibleTasks: SetupTask[] = editor.props('tasks') ?? [];
			expect(visibleTasks.some((task) => task.id === 'test-agent' && task.visible)).toBe(
				isRunnable,
			);
		},
	);

	it.each([false, true])(
		'hides setup tasks for a published agent with artifact mode %s',
		async (artifactMode) => {
			getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1', versionId: 'v2' }));
			const wrapper = await renderView({
				props: { artifactMode, artifactProjectId: 'p1', artifactAgentId: 'a1' },
			});

			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('tasks'),
			).toBeUndefined();
		},
	);

	it('hides setup tasks when the agent is published', async () => {
		const wrapper = await renderView();
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('tasks')).toBeDefined();

		header.vm.$emit('published', makeAgentResponse({ activeVersionId: 'v1' }));
		await flushPromises();

		expect(editor.props('tasks')).toBeUndefined();
	});

	it('hides setup tasks while the embedded assistant builds the agent', async () => {
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('tasks')).toBeDefined();

		await wrapper.find('[data-testid="ai-panel-emit-building"]').trigger('click');
		expect(editor.props('tasks')).toBeUndefined();

		await wrapper.find('[data-testid="ai-panel-stop-building"]').trigger('click');
		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'add-tool', state: 'todo' })]),
		);
	});

	it.each([false, true])(
		'hides setup tasks before an agent exists with artifact mode %s',
		async (artifactMode) => {
			mockPendingAgentRow('a1');
			if (!artifactMode) history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
			const wrapper = await renderView({
				props: {
					artifactMode,
					artifactProjectId: 'p1',
					artifactAgentId: 'a1',
					artifactAgentPending: artifactMode,
				},
			});

			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('tasks'),
			).toBeUndefined();
			expect(createAgentMock).not.toHaveBeenCalled();
		},
	);

	it.each(['tool', 'MCP server', 'both'])(
		'completes the add-tool setup task when adding %s',
		async (kind) => {
			const wrapper = await renderView();
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const vm = wrapper.vm as unknown as {
				onConfigFieldUpdate: (updates: Partial<AgentJsonConfig>) => void;
			};

			expect(editor.props('tasks')).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'add-tool', state: 'todo' })]),
			);

			vm.onConfigFieldUpdate({
				tools: kind === 'MCP server' ? [] : [{ type: 'custom', id: 'custom_tool' }],
				mcpServers:
					kind === 'tool'
						? []
						: [
								{
									name: 'Example MCP',
									url: 'https://mcp.example.com',
									authentication: 'none',
									transport: 'streamableHttp',
								},
							],
			});
			await nextTick();

			expect(editor.props('tasks')).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'add-tool', state: 'complete' })]),
			);

			vm.onConfigFieldUpdate({ tools: [], mcpServers: [] });
			await nextTick();

			expect(editor.props('tasks')).toEqual(
				expect.arrayContaining([expect.objectContaining({ id: 'add-tool', state: 'todo' })]),
			);
		},
	);

	it('shows the publish setup task for a tested agent only when the publish button is ready', async () => {
		fetchedSessionThreads.push({ id: 'thread-tested', updatedAt: '2026-01-02T00:00:00Z' });

		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'publish-agent', visible: false })]),
		);

		header.vm.$emit('publish-ready', true);
		await nextTick();

		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'publish-agent', visible: true })]),
		);

		header.vm.$emit('publish-ready', false);
		await nextTick();

		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([expect.objectContaining({ id: 'publish-agent', visible: false })]),
		);
	});

	it('shows the trigger step and gates publish behind it when the experiment is enabled', async () => {
		fetchedSessionThreads.push({ id: 'thread-tested', updatedAt: '2026-01-02T00:00:00Z' });
		intendedConfig = {
			name: 'Agent One',
			...defaultLlmConfig,
			instructions: 'Help the user',
			integrations: [{ type: 'slack', credentialId: '' }],
			tasks: [{ type: 'task', id: 'schedule-1', enabled: false }],
		};

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = {
					[AGENTS_INVOCATION_STEP_EXPERIMENT.name]: {
						value: AGENTS_INVOCATION_STEP_EXPERIMENT.variant,
					},
				};
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		header.vm.$emit('publish-ready', true);
		await nextTick();

		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: 'add-trigger',
					visible: true,
					state: 'todo',
				}),
				expect.objectContaining({ id: 'publish-agent', visible: false }),
			]),
		);
	});

	it.each([
		{
			label: 'a connected channel',
			configPatch: { integrations: [{ type: 'slack' as const, credentialId: 'cred-1' }] },
		},
		{
			label: 'an enabled schedule',
			configPatch: { tasks: [{ type: 'task' as const, id: 'schedule-1', enabled: true }] },
		},
	])(
		'completes the trigger step and reveals publish with $label when the experiment is enabled',
		async ({ configPatch }) => {
			fetchedSessionThreads.push({ id: 'thread-tested', updatedAt: '2026-01-02T00:00:00Z' });
			intendedConfig = {
				name: 'Agent One',
				...defaultLlmConfig,
				instructions: 'Help the user',
				...configPatch,
			};

			const wrapper = await renderView({
				seedStores: () => {
					usePostHog().overrides = {
						[AGENTS_INVOCATION_STEP_EXPERIMENT.name]: {
							value: AGENTS_INVOCATION_STEP_EXPERIMENT.variant,
						},
					};
				},
			});
			const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			header.vm.$emit('publish-ready', true);
			await nextTick();

			expect(editor.props('tasks')).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						id: 'add-trigger',
						visible: true,
						state: 'complete',
					}),
					expect.objectContaining({ id: 'publish-agent', visible: true }),
				]),
			);
		},
	);

	it('keeps the trigger step hidden in the control arm', async () => {
		fetchedSessionThreads.push({ id: 'thread-tested', updatedAt: '2026-01-02T00:00:00Z' });

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = {
					[AGENTS_INVOCATION_STEP_EXPERIMENT.name]: {
						value: AGENTS_INVOCATION_STEP_EXPERIMENT.control,
					},
				};
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		header.vm.$emit('publish-ready', true);
		await nextTick();

		expect(editor.props('tasks')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'add-trigger', visible: false }),
				expect.objectContaining({ id: 'publish-agent', visible: true }),
			]),
		);
	});

	it('flushes a pending config edit when the builder unmounts', async () => {
		const wrapper = await renderView();
		updateConfigMock.mockClear();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
		};

		vm.onConfigFieldUpdate({ name: 'Renamed agent' });
		await nextTick();
		wrapper.unmount();
		await flushPromises();

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ name: 'Renamed agent' }),
			'hash-1',
		);
	});

	it('saves a config edit against the hash it was made on, not a hash loaded later', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};

		vm.onConfigFieldUpdate({ instructions: 'Edited before the refresh landed' });
		// A refresh lands before the debounced save fires (e.g. after another
		// tab's write pushed an update); the queued edit must not borrow its hash.
		mockConfigHash.value = 'hash-2';
		await vm.flushAutosave();

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ instructions: 'Edited before the refresh landed' }),
			'hash-1',
		);
	});

	it('applies the server config when no newer draft edit exists', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};
		updateConfigMock.mockResolvedValueOnce({
			config: withDefaultLlm({ name: 'Server name', instructions: 'Cris.' }),
			versionId: 'v2',
			stale: false,
		});

		vm.onConfigFieldUpdate({ instructions: 'Cris' });
		await vm.flushAutosave();
		await nextTick();

		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
		).toEqual(expect.objectContaining({ name: 'Server name', instructions: 'Cris.' }));
		expect(wrapper.emitted('name-saved')).toContainEqual(['Server name']);
	});

	it('keeps a new instructions draft when an older save response lands', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};
		let finishSave!: (result: {
			config: TestAgentConfig | null;
			versionId: string;
			stale: boolean;
		}) => void;
		updateConfigMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishSave = resolve;
				}),
		);

		vm.onConfigFieldUpdate({ instructions: 'Cris' });
		const save = vm.flushAutosave();
		await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalledTimes(1));
		wrapper.findComponent({ name: 'AgentInfoPanel' }).vm.$emit('draft:config');
		finishSave({
			config: withDefaultLlm({ name: 'Agent One', instructions: 'Cris' }),
			versionId: 'v2',
			stale: false,
		});
		await save;
		await nextTick();

		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
		).toEqual(expect.objectContaining({ instructions: 'Cris' }));
		expect(
			wrapper.find('[data-testid="stub-agent-builder-header"]').attributes('data-save-status'),
		).toBe('idle');
		expect(
			wrapper
				.find('[data-testid="stub-agent-builder-header"]')
				.attributes('data-config-validation-status'),
		).toBe('null');

		vm.onConfigFieldUpdate({ instructions: 'Crisp.' });
		await vm.flushAutosave();
		expect(updateConfigMock).toHaveBeenLastCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ instructions: 'Crisp.' }),
			'hash-1',
		);
	});

	it('keeps a rejected draft for the next save', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};
		updateConfigMock.mockRejectedValueOnce(new Error('save rejected'));

		vm.onConfigFieldUpdate({ instructions: 'Cris' });
		await expect(vm.flushAutosave()).rejects.toThrow('save rejected');
		await nextTick();

		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
		).toEqual(expect.objectContaining({ instructions: 'Cris' }));
		expect(mockConfig.value?.instructions).toBe('You are a helpful assistant.');
		expect(
			wrapper.find('[data-testid="stub-agent-builder-header"]').attributes('data-save-status'),
		).toBe('idle');
		expect(showErrorMock).toHaveBeenCalled();

		vm.onConfigFieldUpdate({ instructions: 'Crisp.' });
		await vm.flushAutosave();
		await nextTick();
		expect(
			wrapper.find('[data-testid="stub-agent-builder-header"]').attributes('data-save-status'),
		).toBe('saved');
	});

	it('keeps the saved status without a save error when a refresh fails after the write', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};
		const refreshError = new Error('refresh failed');
		getAgentMock.mockRejectedValueOnce(refreshError);

		vm.onConfigFieldUpdate({ instructions: 'Cris' });
		await vm.flushAutosave();
		await nextTick();

		expect(
			wrapper.find('[data-testid="stub-agent-builder-header"]').attributes('data-save-status'),
		).toBe('saved');
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('reloads the latest agent and drops an autosave rejected as stale', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};
		intendedConfig = {
			name: 'Agent One',
			...defaultLlmConfig,
			instructions: 'Newer instructions from another tab',
		};
		updateConfigMock.mockRejectedValueOnce(
			new ResponseError('Agent config was changed elsewhere', { httpStatusCode: 409 }),
		);

		vm.onConfigFieldUpdate({ instructions: 'Stale local edit' });
		await vm.flushAutosave();
		await flushPromises();

		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
		).toEqual(expect.objectContaining({ instructions: 'Newer instructions from another tab' }));
		expect(showMessageMock).toHaveBeenCalledWith({
			title: 'agents.builder.remoteChange.title',
			message: 'agents.builder.remoteChange.message',
			type: 'warning',
		});

		await vm.flushAutosave();
		expect(updateConfigMock).toHaveBeenCalledTimes(1);
	});

	it('refreshes validation after a successful config autosave lands', async () => {
		getAgentConfigValidationMock
			.mockResolvedValueOnce({ status: 'invalid', issues: [] })
			.mockResolvedValueOnce({ status: 'valid', issues: [] });

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			configValidation: { status: 'valid' | 'invalid' } | null;
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<void>;
		};

		expect(vm.configValidation?.status).toBe('invalid');

		vm.onConfigFieldUpdate({ instructions: 'Updated instructions' });
		await vm.flushAutosave();
		await nextTick();

		expect(getAgentConfigValidationMock).toHaveBeenCalledTimes(2);
		expect(vm.configValidation?.status).toBe('valid');
	});

	it.each([false, true])(
		'recovers a skipped save before history publication with intervening edits=%s',
		async (changedRemotely) => {
			const wrapper = await renderView();
			const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			wrapper
				.getComponent({ name: 'AgentBuilderHeader' })
				.vm.$emit('header-action', 'version-history');
			await nextTick();
			const beforePublish = wrapper
				.getComponent({ name: 'AgentVersionHistoryPanel' })
				.props('beforePublish') as () => Promise<boolean>;
			const vm = wrapper.vm as unknown as {
				onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
				flushAutosave: () => Promise<string | undefined>;
			};
			vm.onConfigFieldUpdate({ instructions: 'Local edit' });
			const saving = vm.flushAutosave();
			assistant.vm.$emit('update:building', true);
			await expect(saving).resolves.toBe('skipped');
			await expect(beforePublish()).resolves.toBe(false);
			expect(updateConfigMock).not.toHaveBeenCalled();

			if (changedRemotely) {
				intendedConfig = { name: 'Agent One', ...defaultLlmConfig, instructions: 'Remote edit' };
				updateConfigMock.mockRejectedValueOnce(
					new ResponseError('Agent config was changed elsewhere', { httpStatusCode: 409 }),
				);
			}
			assistant.vm.$emit('update:building', false);
			await nextTick();

			await expect(beforePublish()).resolves.toBe(!changedRemotely);
			expect(updateConfigMock).toHaveBeenCalledExactlyOnceWith(
				'p1',
				'a1',
				expect.objectContaining({ instructions: 'Local edit' }),
				'hash-1',
			);
			expect(
				wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).toMatchObject({ instructions: changedRemotely ? 'Remote edit' : 'Local edit' });
			await expect(beforePublish()).resolves.toBe(true);
			expect(updateConfigMock).toHaveBeenCalledTimes(1);
		},
	);

	it('archives only after a skipped save persists', async () => {
		archiveAgentMock.mockReset();
		archiveAgentMock.mockResolvedValue(makeAgentResponse({ isArchived: true }));
		agentPermissionsMock.canDelete.value = true;
		const wrapper = await renderView();
		agentPermissionsMock.canDelete.value = false;
		const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			flushAutosave: () => Promise<string | undefined>;
		};
		vm.onConfigFieldUpdate({ instructions: 'Local edit' });
		const saving = vm.flushAutosave();
		assistant.vm.$emit('update:building', true);
		await expect(saving).resolves.toBe('skipped');
		assistant.vm.$emit('update:building', false);
		await nextTick();

		updateConfigMock.mockRejectedValueOnce(new Error('Save failed'));
		header.vm.$emit('header-action', 'archive');
		await flushPromises();
		expect(archiveAgentMock).not.toHaveBeenCalled();

		header.vm.$emit('header-action', 'archive');
		await flushPromises();
		expect(updateConfigMock).toHaveBeenLastCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ instructions: 'Local edit' }),
			'hash-1',
		);
		expect(archiveAgentMock).toHaveBeenCalledTimes(1);
	});

	it('surfaces unpublished workflow tools in a modal and aborts the publish', async () => {
		const notPublished = {
			code: 'incompatible_reference',
			reason: 'not_published',
			path: 'tools.0.workflowId',
			capability: { kind: 'tool', toolType: 'workflow', id: 'Daily lookup', index: 0 },
		};
		getAgentConfigValidationMock
			.mockResolvedValueOnce({ status: 'valid', issues: [] })
			.mockResolvedValueOnce({ status: 'invalid', issues: [notPublished] });
		intendedConfig = {
			name: 'Agent One',
			...defaultLlmConfig,
			instructions: 'You are a helpful assistant.',
			tools: [{ type: 'workflow', workflow: 'Daily lookup', workflowId: 'wf_1', name: 'lookup' }],
		};

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			refreshValidationBeforePublish: () => Promise<boolean>;
		};

		await expect(vm.refreshValidationBeforePublish()).resolves.toBe(false);
		expect(openModalWithDataMock).toHaveBeenCalledWith({
			name: AGENT_UNPUBLISHED_WORKFLOWS_MODAL_KEY,
			data: { workflows: [{ name: 'Daily lookup', workflowId: 'wf_1' }] },
		});
	});

	it('proceeds to publish when revalidation finds no unpublished workflow tools', async () => {
		getAgentConfigValidationMock
			.mockResolvedValueOnce({ status: 'valid', issues: [] })
			.mockResolvedValueOnce({ status: 'valid', issues: [] });

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			refreshValidationBeforePublish: () => Promise<boolean>;
		};

		await expect(vm.refreshValidationBeforePublish()).resolves.toBe(true);
		expect(openModalWithDataMock).not.toHaveBeenCalled();
	});

	it('aborts the publish without opening a modal when the target goes stale mid-flight', async () => {
		const notPublished = {
			code: 'incompatible_reference',
			reason: 'not_published',
			path: 'tools.0.workflowId',
			capability: { kind: 'tool', toolType: 'workflow', id: 'Daily lookup', index: 0 },
		};
		const pendingValidation = Promise.withResolvers<{
			status: 'valid' | 'invalid';
			issues: (typeof notPublished)[];
		}>();
		getAgentConfigValidationMock
			.mockResolvedValueOnce({ status: 'valid', issues: [] })
			.mockReturnValueOnce(pendingValidation.promise);

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			refreshValidationBeforePublish: () => Promise<boolean>;
		};

		const publishResult = vm.refreshValidationBeforePublish();
		// Let the flush and the validation request start before navigating away.
		await flushPromises();

		routeParams.agentId = 'a2';
		pendingValidation.resolve({ status: 'invalid', issues: [notPublished] });
		await flushPromises();

		await expect(publishResult).resolves.toBe(false);
		expect(openModalWithDataMock).not.toHaveBeenCalled();
	});

	it.each([false, true])(
		'flushes history edits without blocking on an invalid current draft (save fails: %s)',
		async (saveFails) => {
			const wrapper = await renderView();
			getAgentConfigValidationMock.mockResolvedValue({
				status: 'invalid',
				issues: [{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } }],
			});
			const vm = wrapper.vm as unknown as {
				flushBeforePublish: () => Promise<boolean>;
				onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
			};
			if (saveFails) updateConfigMock.mockRejectedValueOnce(new Error('Save failed'));
			vm.onConfigFieldUpdate({ instructions: 'New draft instructions' });
			await expect(vm.flushBeforePublish()).resolves.toBe(!saveFails);
			expect(updateConfigMock).toHaveBeenCalled();
		},
	);

	it('flushes pending edits and revalidates before publishing, aborting when still invalid', async () => {
		getAgentConfigValidationMock
			.mockResolvedValueOnce({ status: 'valid', issues: [] })
			.mockResolvedValueOnce({
				status: 'invalid',
				issues: [{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } }],
			});

		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			refreshValidationBeforePublish: () => Promise<boolean>;
		};

		const result = await vm.refreshValidationBeforePublish();

		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(getAgentConfigValidationMock).toHaveBeenCalledTimes(2);
		expect(result).toBe(false);
	});
});

describe('AgentBuilderView — three-column shell', () => {
	const externalUpdateSelector = '[data-testid="agent-builder-external-update"]';

	beforeEach(() => {
		resetViewMocks();
		agentPermissionsMock.canDelete.value = false;
		deleteAgentMock.mockReset();
		deleteAgentMock.mockResolvedValue(undefined);
		favoritesStoreMock.toggleFavorite.mockClear();
		favoritesStoreMock.renameFavorite.mockClear();
		favoritesStoreMock.removeFavoriteLocally.mockClear();
	});

	it('opens the requested history tab from either header menu', async () => {
		const wrapper = await renderView();
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		const historyAction = header
			.props('headerActions')
			.find((item: { id: string }) => item.id === 'version-history');
		expect(historyAction).toMatchObject({ label: 'menuActions.versionHistory', disabled: false });
		expect(historyAction.checked).toBeUndefined();

		header.vm.$emit('open-publish-timeline');
		await flushPromises();
		const panel = wrapper.getComponent({ name: 'AgentVersionHistoryPanel' });
		expect(panel.props('activeTab')).toBe('timeline');

		header.vm.$emit('header-action', 'version-history');
		await flushPromises();
		expect(panel.props('activeTab')).toBe('versions');
		header.vm.$emit('header-action', 'version-history');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(true);

		header.vm.$emit('open-publish-timeline');
		await flushPromises();
		expect(panel.props('activeTab')).toBe('timeline');
		panel.vm.$emit('close');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(false);
	});

	it('blocks both history entry points until the Agent is persisted', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		const historyAction = () =>
			header.props('headerActions').find((item: { id: string }) => item.id === 'version-history');
		expect(header.props('isUnsaved')).toBe(true);
		expect(historyAction().disabled).toBe(true);
		for (const [event, action] of [
			['header-action', 'version-history'],
			['open-publish-timeline', undefined],
		]) {
			header.vm.$emit(event!, action);
			await nextTick();
			expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(false);
		}

		wrapper
			.getComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(header.props('isUnsaved')).toBe(false));
		expect(historyAction().disabled).toBe(false);
		header.vm.$emit('header-action', 'version-history');
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(true);
	});

	it('renders only the manual editor without build chat controls', async () => {
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-build-chat-show-button"]').exists()).toBe(false);
	});

	it('clears stale prompt query params from old deep links', async () => {
		routeQuery.prompt = 'Build a recruiting agent';
		routeQuery.expandBuildChat = 'true';

		await renderView();

		expect(routerReplace).toHaveBeenCalledWith({
			query: { prompt: undefined, expandBuildChat: undefined },
		});
	});

	it('does not render the old home content or settings sidebar', async () => {
		const wrapper = await renderView();
		const html = wrapper.html();
		expect(html).not.toContain('agent-home-content');
		expect(html).not.toContain('agent-settings-sidebar');
	});

	it('renders the new top header above the three columns', async () => {
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="stub-agent-builder-header"]').exists()).toBe(true);
	});

	it('opens the embedded AI panel by default for a pending agent', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);
	});

	it('keeps the AI panel open after a pending agent persists', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);

		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
	});

	it('keeps the AI panel open after the assistant builds a pending agent', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);

		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
	});

	it.each([
		{ chatWidth: 'current', testChat: 'dock' },
		{ chatWidth: 'wide', testChat: 'dock' },
		{ chatWidth: 'current', testChat: 'inline' },
		{ chatWidth: 'wide', testChat: 'inline' },
	])('previews template prompts in the $chatWidth/$testChat composer', async (builderLayout) => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		localStorage.removeItem('N8N_AGENT_BUILDER_CHAT_STARTED:p1:a1');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView({ props: { builderLayout } });
		const panel = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		await vi.waitFor(() =>
			expect(
				panel
					.get('[data-testid="ai-panel-prompt"]')
					.attributes('placeholder')
					?.startsWith('Build me'),
			).toBe(true),
		);
		const prompt = panel.get('[data-testid="ai-panel-prompt"]').attributes('placeholder');
		panel.vm.$emit('content-change', true);
		await nextTick();
		expect(panel.get('[data-testid="ai-panel-prompt"]').attributes('placeholder')).not.toBe(prompt);
		expect(submitSuggestionMock).not.toHaveBeenCalled();
		panel.vm.$emit('content-change', false);
		await nextTick();
		await vi.waitFor(() =>
			expect(
				panel
					.get('[data-testid="ai-panel-prompt"]')
					.attributes('placeholder')
					?.startsWith('Build me'),
			).toBe(true),
		);
		panel.vm.$emit('message-sent');
		await nextTick();
		expect(panel.get('[data-testid="ai-panel-prompt"]').attributes('placeholder')).toBe(
			builderLayout.testChat === 'inline' ? 'agents.builder.chatMode.buildPlaceholder' : undefined,
		);
	});

	it('updates the prompt preview without rendering the builder on animation ticks', async () => {
		const defaultMediaQuery = window.matchMedia('');
		const mediaQuery = vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
			...defaultMediaQuery,
			media: query,
			matches: !query.includes('prefers-reduced-motion'),
		}));
		try {
			history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
			localStorage.removeItem('N8N_AGENT_BUILDER_CHAT_STARTED:p1:a1');
			intendedConfig = { name: 'New Agent', instructions: '' };
			mockConfig.value = withDefaultLlm(intendedConfig);
			const onBuilderUpdated = vi.fn();
			const wrapper = await renderView({ onBuilderUpdated });
			const panel = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			wrapper.vm.$forceUpdate();
			await nextTick();
			expect(onBuilderUpdated).toHaveBeenCalled();
			panel.vm.$emit('content-change', true);
			await nextTick();
			vi.useFakeTimers();
			panel.vm.$emit('content-change', false);
			await nextTick();
			const updatesBeforeAnimation = onBuilderUpdated.mock.calls.length;
			await vi.advanceTimersByTimeAsync(AGENT_PROMPT_INSPIRATION_TIMING.TYPE * 10);
			expect(panel.get('[data-testid="ai-panel-prompt"]').attributes('placeholder')).toBe(
				'Build me a',
			);
			expect(onBuilderUpdated).toHaveBeenCalledTimes(updatesBeforeAnimation);
		} finally {
			vi.useRealTimers();
			mediaQuery.mockRestore();
		}
	});

	it('shows the template intro for a blank pending agent and hides it for a saved one', async () => {
		// Pending agent: intro should appear.
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		await vi.waitFor(() =>
			expect(wrapper.find('[data-test-id="instance-ai-agent-intro"]').exists()).toBe(true),
		);
		expect(wrapper.find('[data-test-id="agent-template-morning-news-brief"]').exists()).toBe(true);

		// Saved (non-pending) agent: intro must not appear even with the panel open.
		history.replaceState({}, '');
		const savedWrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				savedWrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		expect(savedWrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(savedWrapper.find('[data-test-id="instance-ai-agent-intro"]').exists()).toBe(false);
	});

	it('applies a template, sends the prompt to the assistant and hides the intro', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(
			AGENT_TEMPLATES.find((t) => t.id === 'morning-news-brief'),
		);
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalledOnce());

		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'Morning News Brief', {
			id: 'a1',
			config: expect.objectContaining({
				name: 'Morning News Brief',
				instructions: expect.stringContaining('news brief'),
			}),
		});
		expect(updateConfigMock).not.toHaveBeenCalled();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('connectedTriggers')).toEqual([]);
		// Tasks change the server config hash. The prompt waits until that
		// config is reloaded, and reports a one-based catalog position.
		await vi.waitFor(() => expect(createAgentTaskMock).toHaveBeenCalledOnce());
		await vi.waitFor(() => expect(submitSuggestionMock).toHaveBeenCalled());
		expect(createAgentTaskMock.mock.invocationCallOrder[0]).toBeLessThan(
			submitSuggestionMock.mock.invocationCallOrder[0] ?? 0,
		);
		const configFetchesAfterTask = fetchConfigMock.mock.invocationCallOrder.filter(
			(order) => order > (createAgentTaskMock.mock.invocationCallOrder[0] ?? 0),
		);
		expect(configFetchesAfterTask.length).toBeGreaterThan(0);
		expect(configFetchesAfterTask[0]).toBeLessThan(
			submitSuggestionMock.mock.invocationCallOrder[0] ?? 0,
		);
		expect(submitSuggestionMock).toHaveBeenCalledWith(
			expect.objectContaining({
				prefillType: 'template_adjustment',
				suggestionId: 'morning-news-brief',
				prompt: expect.stringContaining('Morning news brief'),
				position: AGENT_TEMPLATES.findIndex((template) => template.id === 'morning-news-brief') + 1,
				suggestionCatalogVersion: AGENT_TEMPLATE_SUGGESTIONS_VERSION,
			}),
		);
		expect(createAgentTaskMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			expect.objectContaining({
				name: 'Morning news brief',
				cronExpression: '0 9 * * *',
				enabled: true,
			}),
		);
		await flushPromises();
		await vi.waitFor(() =>
			expect(wrapper.find('[data-test-id="instance-ai-agent-intro"]').exists()).toBe(false),
		);
	});

	it('stashes a list-view prompt as the assistant first message', async () => {
		history.replaceState(
			{
				instanceAiPendingAgentId: 'a1',
				instanceAiPendingAgentStarter: { kind: 'prompt', text: 'Summarize my inbox' },
			},
			'',
		);
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true),
		);
		await flushPromises();

		await wrapper.get('[data-testid="ai-panel-emit-thread-id"]').trigger('click');

		const raw = localStorage.getItem('n8n-instance-ai-first-message:thread-99');
		expect(JSON.parse(raw ?? '')).toEqual({
			message: 'Summarize my inbox',
			authorship: { kind: 'user_typed' },
		});
		expect(history.state.instanceAiPendingAgentStarter).toBeUndefined();
		localStorage.removeItem('n8n-instance-ai-first-message:thread-99');
	});

	it('applies a list-view template before the assistant thread is minted and stashes the prompt', async () => {
		let releaseCreate: (value: ReturnType<typeof makeAgentResponse>) => void = () => {};
		createAgentMock.mockImplementation(
			() =>
				new Promise((resolve) => {
					releaseCreate = resolve;
				}),
		);
		history.replaceState(
			{
				instanceAiPendingAgentId: 'a1',
				instanceAiPendingAgentStarter: {
					kind: 'template',
					templateId: 'qualify-new-leads',
				},
			},
			'',
		);
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() => {
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(createAgentMock).toHaveBeenCalled();
		});

		let settled = false;
		const beforeNewThread = wrapper
			.findComponent({ name: 'InstanceAiChatPanel' })
			.props('beforeNewThread') as () => Promise<void>;
		const pending = beforeNewThread().then(() => {
			settled = true;
		});
		await flushPromises();
		expect(settled).toBe(false);
		expect(submitSuggestionMock).not.toHaveBeenCalled();

		releaseCreate(makeCreationResponse(createAgentMock.mock.calls[0]?.[3].config));
		await pending;
		expect(settled).toBe(true);
		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
			id: 'a1',
			config: expect.objectContaining({
				instructions: expect.stringContaining('lead qualification'),
			}),
		});
		expect(updateConfigMock).not.toHaveBeenCalled();

		await wrapper.get('[data-testid="ai-panel-emit-thread-id"]').trigger('click');
		const stashed = JSON.parse(
			localStorage.getItem('n8n-instance-ai-first-message:thread-99') ?? '',
		) as { message: string; authorship: { kind: string; prefillType: string; prefillId: string } };
		expect(stashed.message).toContain('Qualify new leads');
		expect(stashed.authorship).toEqual({
			kind: 'prefill',
			prefillType: 'template_adjustment',
			prefillId: 'qualify-new-leads',
		});
		expect(history.state.instanceAiPendingAgentStarter).toBeUndefined();
		localStorage.removeItem('n8n-instance-ai-first-message:thread-99');
	});

	it('reports a non-first template position as one-based', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		const template = AGENT_TEMPLATES.find((entry) => entry.id === 'process-incoming-emails');
		(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(template);
		await vi.waitFor(() => expect(submitSuggestionMock).toHaveBeenCalled());

		const position =
			AGENT_TEMPLATES.findIndex((entry) => entry.id === 'process-incoming-emails') + 1;
		expect(position).toBeGreaterThan(1);
		expect(submitSuggestionMock).toHaveBeenCalledWith(
			expect.objectContaining({
				suggestionId: 'process-incoming-emails',
				position,
				suggestionCatalogVersion: AGENT_TEMPLATE_SUGGESTIONS_VERSION,
			}),
		);
	});

	it('ignores a second template while the first one applies', async () => {
		let releaseCreate!: (value: unknown) => void;
		createAgentMock.mockImplementation(
			() =>
				new Promise((resolve) => {
					releaseCreate = resolve;
				}),
		);
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		const view = wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => Promise<void> };

		void view.onApplyTemplate(AGENT_TEMPLATES[0]);
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		void view.onApplyTemplate(AGENT_TEMPLATES[1]);
		await flushPromises();
		expect(createAgentMock).toHaveBeenCalledOnce();

		releaseCreate(makeCreationResponse(createAgentMock.mock.calls[0]?.[3].config));
		await vi.waitFor(() => expect(submitSuggestionMock).toHaveBeenCalledOnce());
	});

	it('removes the intro as soon as a template applies for users outside the full-width variant', async () => {
		createAgentMock.mockImplementation(() => new Promise(() => {}));
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();

		wrapper.getComponent({ name: 'AgentBuilderIntro' }).vm.$emit('select', AGENT_TEMPLATES[0]);
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentBuilderIntro' }).exists()).toBe(false);
	});

	it('does not send the template prompt when the config refresh fails', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const fetchImpl = fetchConfigMock.getMockImplementation();
		createAgentTaskMock.mockImplementation(async () => {
			fetchConfigMock.mockRejectedValue(new Error('refresh failed'));
			return { id: 'task-1' };
		});
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		try {
			(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(
				AGENT_TEMPLATES.find((entry) => entry.id === 'morning-news-brief'),
			);
			await vi.waitFor(() => expect(createAgentTaskMock).toHaveBeenCalled());
			await vi.waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(submitSuggestionMock).not.toHaveBeenCalled();
		} finally {
			if (fetchImpl) fetchConfigMock.mockImplementation(fetchImpl);
		}
	});

	it('does not send the template prompt after the user switches agents', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		let release: (value: { id: string }) => void = () => {};
		createAgentTaskMock.mockImplementation(
			() =>
				new Promise((resolve) => {
					release = resolve;
				}),
		);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(
			AGENT_TEMPLATES.find((entry) => entry.id === 'morning-news-brief'),
		);
		await vi.waitFor(() => expect(createAgentTaskMock).toHaveBeenCalled());
		routeParams.agentId = 'a2';
		release({ id: 'task-1' });
		await flushPromises();

		expect(submitSuggestionMock).not.toHaveBeenCalled();
	});

	it('keeps a renamed agent name when applying a template', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		// Rename the agent before applying a template; the template must keep it.
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		editor.vm.$emit('update:config', { name: 'Ops bot' });
		await flushPromises();

		(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(
			AGENT_TEMPLATES.find((t) => t.id === 'morning-news-brief'),
		);
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());

		expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'Ops bot', {
			id: 'a1',
			config: expect.objectContaining({ name: 'Ops bot' }),
		});
	});

	it('refuses a template once the agent has content', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();
		await vi.waitFor(() =>
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
			).not.toBeNull(),
		);
		await flushPromises();

		// Type instructions first — the intro disappears.
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		editor.vm.$emit('update:config', { instructions: 'x' });
		await flushPromises();

		expect(wrapper.find('[data-test-id="instance-ai-agent-intro"]').exists()).toBe(false);

		// Calling onApplyTemplate directly (the intro is gone, so no row to click).
		(wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => void }).onApplyTemplate(
			AGENT_TEMPLATES[0],
		);
		await flushPromises();

		expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
		expect(submitSuggestionMock).not.toHaveBeenCalled();
	});

	it.each([null, 'false', 'true'])(
		'opens the AI panel for an unpublished agent with saved preference %s',
		async (savedPreference) => {
			if (savedPreference !== null) {
				localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', savedPreference);
			}
			const wrapper = await renderView();

			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);
			expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBe(savedPreference);
		},
	);

	it.each([null, 'false', 'true'])(
		'uses saved AI panel preference %s for an unpublished agent without edit permission',
		async (savedPreference) => {
			const canUpdate = agentPermissionsMock.canUpdate.value;
			agentPermissionsMock.canUpdate.value = false;
			try {
				if (savedPreference !== null) {
					localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', savedPreference);
				}
				const wrapper = await renderView();

				expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(
					savedPreference === 'true',
				);
				expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBe(savedPreference);
			} finally {
				agentPermissionsMock.canUpdate.value = canUpdate;
			}
		},
	);

	it('lets an unpublished agent close the AI panel until the next visit', async () => {
		const wrapper = await renderView();
		await wrapper.get('[data-testid="ai-panel-emit-close"]').trigger('click');

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBe('false');
		wrapper.unmount();

		const reopened = await renderView();
		expect(reopened.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
	});

	it('keeps the AI panel closed after an unpublished agent saves', async () => {
		const wrapper = await renderView();
		await wrapper.get('[data-testid="ai-panel-emit-close"]').trigger('click');
		wrapper
			.getComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:config', { instructions: 'Updated instructions' });
		await (wrapper.vm as unknown as { flushAutosave: () => Promise<unknown> }).flushAutosave();
		await flushPromises();

		expect(updateConfigMock).toHaveBeenCalled();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it.each(['agentId', 'projectId'] as const)(
		'applies the AI panel default on each visit when %s changes',
		async (field) => {
			getAgentMock.mockImplementation(async (_context, projectId: string, id: string) =>
				makeAgentResponse({
					id,
					projectId,
					activeVersionId: id === 'a2' || projectId === 'p2' ? null : 'v1',
				}),
			);
			const wrapper = await renderView();
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);

			routeParams[field] = field === 'agentId' ? 'a2' : 'p2';
			await flushPromises();
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
			await wrapper.get('[data-testid="ai-panel-emit-close"]').trigger('click');

			routeParams[field] = field === 'agentId' ? 'a1' : 'p1';
			await flushPromises();
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);

			routeParams[field] = field === 'agentId' ? 'a2' : 'p2';
			await flushPromises();
			expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		},
	);

	it.each([true, false])('keeps the AI panel state %s when an agent is published', async (open) => {
		const wrapper = await renderView();
		if (!open) await wrapper.get('[data-testid="ai-panel-emit-close"]').trigger('click');

		wrapper
			.getComponent({ name: 'AgentBuilderHeader' })
			.vm.$emit('published', makeAgentResponse({ activeVersionId: 'v1' }));
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(open);
	});

	it('keeps the embedded AI panel closed by default for a published agent', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(true);
	});

	it.each(['true', 'false'])('uses saved preference %s for a published agent', async (saved) => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', saved);
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(saved === 'true');
	});

	it('keeps the AI panel closed for an unpublished agent when Instance AI is not ready', async () => {
		instanceAiReadyRef.value = false;
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBeNull();
	});

	it('keeps the embedded AI panel closed by default for a pending agent when Instance AI is not ready, and writes nothing to storage', async () => {
		instanceAiReadyRef.value = false;
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBeNull();
	});

	it('persists an explicit toggle of the AI panel', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);

		await wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBe('true');
	});

	describe('AI panel shortcut', function () {
		afterEach(function restoreUserAgent() {
			vi.restoreAllMocks();
		});

		const platforms = [
			{ userAgent: 'Windows', modifier: 'ctrlKey' },
			{ userAgent: 'Macintosh', modifier: 'metaKey' },
		] as const;

		function pressToggle(modifier: 'ctrlKey' | 'metaKey') {
			const event = new KeyboardEvent('keydown', {
				key: 'j',
				code: 'KeyJ',
				[modifier]: true,
				bubbles: true,
				cancelable: true,
			});
			document.dispatchEvent(event);
			return event;
		}

		it.each(platforms)(
			'toggles with $modifier and tracks only opening',
			async function ({ userAgent, modifier }) {
				getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
				vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
				const wrapper = await renderView();
				trackMock.mockClear();

				expect(pressToggle(modifier).defaultPrevented).toBe(true);
				await nextTick();

				expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
				expect(trackMock).toHaveBeenCalledExactlyOnceWith('Instance AI opened from editor', {
					source: 'agent_builder_page',
					agent_id: 'a1',
					workflow_id: null,
					execution_id: null,
				});

				pressToggle(modifier);
				await nextTick();

				expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
				expect(trackMock).toHaveBeenCalledTimes(1);
			},
		);

		it.each(platforms)(
			'disables $modifier when availability changes',
			async function ({ userAgent, modifier }) {
				vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
				const wrapper = await renderView();
				instanceAiAvailableRef.value = false;
				instanceAiReadyRef.value = false;
				await nextTick();
				trackMock.mockClear();

				expect(pressToggle(modifier).defaultPrevented).toBe(false);
				await nextTick();

				expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
				expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBeNull();
				expect(routerPush).not.toHaveBeenCalled();
				expect(trackMock).not.toHaveBeenCalled();
			},
		);

		it.each(platforms)(
			'routes $modifier to unfinished setup without opening',
			async function ({ userAgent, modifier }) {
				vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
				instanceAiReadyRef.value = false;
				const wrapper = await renderView();
				trackMock.mockClear();

				pressToggle(modifier);
				await nextTick();

				expect(routerPush).toHaveBeenCalledExactlyOnceWith({ name: 'InstanceAi' });
				expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
				expect(localStorage.getItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1')).toBeNull();
				expect(trackMock).not.toHaveBeenCalled();
			},
		);
	});

	it.each([
		{ savedWidth: null, expectedWidth: 480 },
		{ savedWidth: '560', expectedWidth: 560 },
		{ savedWidth: '900', expectedWidth: 720 },
	])(
		'starts the AI resize wrapper at $expectedWidth with saved width $savedWidth',
		async function ({ savedWidth, expectedWidth }) {
			if (savedWidth !== null) localStorage.setItem('N8N_AGENT_AI_PANEL_WIDTH', savedWidth);
			const wrapper = await renderView();
			const dock = wrapper.get('[data-testid="agent-ai-dock"]');
			const resizer = dock.getComponent({ name: 'ResizeWrapper' });

			expect(resizer.props('width')).toBe(expectedWidth);
			expect(dock.element.parentElement?.style.getPropertyValue('--agent-ai-panel-width')).toBe(
				`${expectedWidth}px`,
			);
			expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBe(savedWidth);

			await resizer.get('[data-dir="right"]').trigger('dblclick');
			await flushPromises();

			expect(resizer.props('width')).toBe(480);
			expect(dock.element.parentElement?.style.getPropertyValue('--agent-ai-panel-width')).toBe(
				'480px',
			);
			expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBe('480');
		},
	);

	it('closes the AI panel by default after switching to a published agent', async () => {
		// `useStorage`'s default is captured once and reused for every later key
		// this computed storage key produces — a non-constant default would leak
		// "open" from the pending agent onto every agent visited afterward.
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		getAgentMock.mockResolvedValue(makeAgentResponse({ id: 'a2', activeVersionId: 'v1' }));
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);

		routeParams.agentId = 'a2';
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it('opens the AI panel and skips the fetch when the switcher hands off a pending agent in place', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		getAgentMock.mockClear();

		// "New agent" from the switcher (`useCreateAgent`) writes the new pending
		// marker to `history.state` and changes `agentId` in place — the same
		// component instance keeps running, so `routePendingAgentId` (read once
		// at setup) must be refreshed from the now-current `history.state`.
		history.replaceState({ instanceAiPendingAgentId: 'b' }, '');
		routeParams.agentId = 'b';
		await flushPromises();

		expect(getAgentMock).not.toHaveBeenCalledWith(expect.anything(), 'p1', 'b');
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved')).toBe(
			true,
		);
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
	});

	it('hides the embedded AI panel dock in artifact mode', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it('reports Instance AI availability through the panel toggle', async () => {
		instanceAiAvailableRef.value = false;
		const wrapper = await renderView();

		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);
	});

	it.each([
		[false, 'mcp', 'mcp'],
		[false, 'builder', null],
		[false, 'user', null],
		[false, undefined, null],
		[false, 'future-source', null],
		[true, 'mcp', 'mcp'],
		[true, 'builder', null],
		[true, 'user', null],
		[true, undefined, null],
		[true, 'future-source', null],
	] as const)(
		'shows only MCP notices (artifact: %s, source: %s)',
		async (artifactMode, source, label) => {
			instanceAiAvailableRef.value = false;
			if (!artifactMode) routeQuery[OPEN_PREVIEW_PARAM] = 'true';
			const wrapper = await renderView({
				props: {
					artifactMode,
					artifactProjectId: 'p1',
					artifactAgentId: 'a1',
				},
			});
			if (!artifactMode) {
				expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
			}
			expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);

			for (const listener of pushListeners) {
				listener({
					type: 'agentUpdated',
					data: { projectId: 'p1', agentId: 'a1', source },
				} as PushMessage);
			}
			await nextTick();

			if (label) {
				expect(wrapper.get(externalUpdateSelector).text()).toBe(
					'agents.builder.externalUpdate.mcp just now',
				);
				expect(wrapper.get('[role="status"]').attributes('aria-live')).toBe('polite');
			} else {
				expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);
			}
			expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);
		},
	);

	it('keeps the latest MCP notice for five minutes and ignores other sources', async () => {
		const wrapper = await renderView();
		vi.useFakeTimers();
		try {
			for (const listener of pushListeners) {
				listener({
					type: 'agentUpdated',
					data: { projectId: 'p1', agentId: 'a1', source: 'mcp' },
				} as PushMessage);
			}
			await vi.advanceTimersByTimeAsync(60_000);
			expect(wrapper.get(externalUpdateSelector).text()).toBe(
				'agents.builder.externalUpdate.mcp 1 minute ago',
			);
			await vi.advanceTimersByTimeAsync(239_000);
			expect(wrapper.get(externalUpdateSelector).text()).toBe(
				'agents.builder.externalUpdate.mcp 4 minutes ago',
			);

			for (const listener of pushListeners) {
				listener({
					type: 'agentUpdated',
					data: { projectId: 'p1', agentId: 'a1', source: 'mcp' },
				} as PushMessage);
			}
			await nextTick();
			expect(wrapper.get(externalUpdateSelector).text()).toBe(
				'agents.builder.externalUpdate.mcp just now',
			);
			await vi.advanceTimersByTimeAsync(60_000);
			for (const source of ['builder', 'user', undefined, 'future-source']) {
				for (const listener of pushListeners) {
					listener({
						type: 'agentUpdated',
						data: { projectId: 'p1', agentId: 'a1', source },
					} as PushMessage);
				}
				await nextTick();
				expect(wrapper.get(externalUpdateSelector).text()).toBe(
					'agents.builder.externalUpdate.mcp 1 minute ago',
				);
			}
			await vi.advanceTimersByTimeAsync(239_999);
			expect(wrapper.findAll(externalUpdateSelector)).toHaveLength(1);
			expect(wrapper.get(externalUpdateSelector).text()).toBe(
				'agents.builder.externalUpdate.mcp 4 minutes ago',
			);

			await vi.advanceTimersByTimeAsync(1);
			expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);
		} finally {
			wrapper.unmount();
			vi.useRealTimers();
		}
	});

	it('dismisses the notice with a close button and shows the next update', async () => {
		const wrapper = await renderView();
		for (const listener of pushListeners) {
			listener({
				type: 'agentUpdated',
				data: { projectId: 'p1', agentId: 'a1', source: 'mcp' },
			});
		}
		await nextTick();

		const dismiss = wrapper.get('[data-testid="agent-builder-external-update-dismiss"]');
		expect(dismiss.attributes('aria-label')).toBe('generic.dismiss');
		await dismiss.trigger('click');
		expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);

		for (const listener of pushListeners) {
			listener({
				type: 'agentUpdated',
				data: { projectId: 'p1', agentId: 'a1', source: 'mcp' },
			});
		}
		await nextTick();
		expect(wrapper.get(externalUpdateSelector).text()).toBe(
			'agents.builder.externalUpdate.mcp just now',
		);
	});

	it.each(['agentId', 'projectId'] as const)(
		'clears the notice when %s changes and on unmount',
		async (field) => {
			const wrapper = await renderView();
			vi.useFakeTimers();
			try {
				for (const listener of pushListeners) {
					listener({
						type: 'agentUpdated',
						data: { projectId: 'p1', agentId: 'a1', source: 'mcp' },
					});
				}
				await vi.advanceTimersByTimeAsync(400);
				expect(wrapper.find(externalUpdateSelector).exists()).toBe(true);

				routeParams[field] = 'new-target';
				await flushPromises();
				expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);

				for (const listener of pushListeners) {
					listener({ type: 'agentUpdated', data: { ...routeParams, source: 'mcp' } });
				}
				await vi.advanceTimersByTimeAsync(400);
				expect(wrapper.find(externalUpdateSelector).exists()).toBe(true);
				wrapper.unmount();
				// onBeforeUnmount is async (drains autosave before releasing the
				// lock). With lazy acquisition the tab is writable, so flushAutosave
				// does real work — advance timers to let it settle before asserting.
				await vi.advanceTimersByTimeAsync(0);
				await flushPromises();
				expect(pushListeners.size).toBe(0);
				expect(vi.getTimerCount()).toBe(0);
			} finally {
				wrapper.unmount();
				vi.useRealTimers();
			}
		},
	);

	it('ignores other agents, projects, executions, and local saves for activity feedback', async () => {
		const wrapper = await renderView();
		const unrelatedUpdates: PushMessage[] = [
			{ type: 'agentUpdated', data: { projectId: 'p1', agentId: 'a2', source: 'mcp' } },
			{ type: 'agentUpdated', data: { projectId: 'p2', agentId: 'a1', source: 'mcp' } },
			{
				type: 'agentExecutionUpdated',
				data: { projectId: 'p1', agentId: 'a1', threadId: 't1', executionId: 'e1' },
			},
		];
		for (const event of unrelatedUpdates) {
			for (const listener of pushListeners) listener(event);
		}
		agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'agent-builder' });
		await nextTick();

		expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);
	});

	it('hides the AI panel button while open and restores it after closing', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);

		await wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);

		await wrapper.find('[data-testid="ai-panel-emit-close"]').trigger('click');
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(true);
	});

	it.each([
		{ containerWidth: 800, expectedWidth: 320 },
		{ containerWidth: 1600, expectedWidth: 480 },
		{ containerWidth: 2400, expectedWidth: 720 },
	])(
		'uses responsive defaults at $containerWidth px',
		async ({ containerWidth, expectedWidth }) => {
			const wrapper = await renderView();
			const vm = wrapper.vm as unknown as { builderContainerWidth: number };
			vm.builderContainerWidth = containerWidth;
			await nextTick();
			const aiResizer = wrapper
				.get('[data-testid="agent-ai-dock"]')
				.getComponent({ name: 'ResizeWrapper' });
			const previewResizer = wrapper
				.findAllComponents({ name: 'ResizeWrapper' })
				.find((resizer) => resizer.props('supportedDirections').includes('left'));

			expect(aiResizer.props('width')).toBe(expectedWidth);
			expect(aiResizer.props('defaultWidth')).toBe(expectedWidth);
			expect(previewResizer?.props('defaultWidth')).toBe(expectedWidth);
			expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBeNull();
		},
	);

	it('hides the preview resize handle when the preview is closed', async () => {
		const wrapper = await renderView();
		const resizer = wrapper
			.findAllComponents({ name: 'ResizeWrapper' })
			.find((component) => component.props('supportedDirections').includes('left'));

		expect(resizer?.classes()).toContain('previewResizeWrapper');
		expect(resizer?.classes()).not.toContain('previewResizeOpen');
		expect(resizer?.find('[data-dir="left"]').exists()).toBe(false);
	});

	it('keeps saved AI widths during automatic layout changes', async () => {
		localStorage.setItem('N8N_AGENT_AI_PANEL_WIDTH', '680');
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as { builderContainerWidth: number };
		vm.builderContainerWidth = 1200;
		await nextTick();
		const resizer = wrapper
			.get('[data-testid="agent-ai-dock"]')
			.getComponent({ name: 'ResizeWrapper' });

		expect(resizer.props('width')).toBeLessThan(680);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBe('680');
		vm.builderContainerWidth = 2400;
		await nextTick();
		expect(resizer.props('width')).toBe(680);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBe('680');
	});

	it('resets the preview to the current responsive default', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			builderContainerWidth: number;
			onPreviewDockResize: (data: { width: number }) => void;
		};
		vm.builderContainerWidth = 1600;
		vm.onPreviewDockResize({ width: 640 });
		await nextTick();
		const resizer = wrapper
			.findAllComponents({ name: 'ResizeWrapper' })
			.find((component) => component.props('supportedDirections').includes('left'));
		expect(resizer?.props('width')).toBe(640);
		expect(resizer?.classes()).toContain('previewResizeWrapper');
		expect(resizer?.classes()).toContain('previewResizeOpen');
		await resizer?.get('[data-dir="left"]').trigger('mousedown');
		window.dispatchEvent(new MouseEvent('mouseup'));
		await nextTick();
		await resizer?.get('[data-dir="left"]').trigger('mousedown');
		window.dispatchEvent(new MouseEvent('mouseup'));
		await nextTick();
		await resizer?.get('[data-dir="left"]').trigger('dblclick');
		await flushPromises();
		expect(resizer?.props('width')).toBe(480);
		expect(localStorage.getItem('N8N_AGENT_AI_PANEL_WIDTH')).toBeNull();
	});

	it('closes the preview when opening the AI panel would make the editor too narrow', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			builderContainerWidth: number;
			toggleAiPanel: () => void;
		};
		vm.builderContainerWidth = 1100;
		await nextTick();
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);

		vm.toggleAiPanel();
		await nextTick();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});

	it('closes the AI panel when opening the preview would make the editor too narrow', async () => {
		localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		(wrapper.vm as unknown as { builderContainerWidth: number }).builderContainerWidth = 1100;
		await nextTick();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);

		await (wrapper.vm as unknown as { onOpenPreview: () => Promise<boolean> }).onOpenPreview();
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it('shrinks both side panels before closing either one', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			builderContainerWidth: number;
			toggleAiPanel: () => void;
		};
		vm.builderContainerWidth = 1200;
		await nextTick();

		vm.toggleAiPanel();
		await nextTick();

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
		const builder = wrapper.get('[data-testid="agent-builder-container"]').element as HTMLElement;
		const aiWidth = Number.parseFloat(builder.style.getPropertyValue('--agent-ai-panel-width'));
		const previewWidth = Number.parseFloat(
			builder.style.getPropertyValue('--agent-preview-chat-column-width'),
		);
		expect(aiWidth).toBeGreaterThanOrEqual(320);
		expect(previewWidth).toBeGreaterThanOrEqual(320);
		expect(aiWidth + previewWidth).toBeCloseTo(720);
	});

	it('routes to the assistant setup instead of opening the panel when setup is unfinished', async () => {
		instanceAiReadyRef.value = false;
		const wrapper = await renderView();

		await wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');

		expect(routerPush).toHaveBeenCalledWith({ name: 'InstanceAi' });
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it('keys the embedded AI panel by agent id so an in-place switch remounts it', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const panel = wrapper.findComponent({ name: 'InstanceAiChatPanel' });

		expect((panel.vm as unknown as { $: { vnode: { key: string | null } } }).$.vnode.key).toBe(
			'a1',
		);
	});

	it('flushes the config before an embedded AI panel send, and still sends when the save fails', async () => {
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: Partial<TestAgentConfig>) => void;
		};
		const beforeSend = wrapper
			.findComponent({ name: 'InstanceAiChatPanel' })
			.props('beforeSend') as () => Promise<void>;
		updateConfigMock.mockRejectedValueOnce(new Error('Skill is not available to this agent'));

		vm.onConfigFieldUpdate({ instructions: 'Imported' });

		await expect(beforeSend()).resolves.toBeUndefined();
		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ instructions: 'Imported' }),
			expect.anything(),
		);
	});

	it('shows the building indicator and locks editing while the embedded assistant builds', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor.props('canEditAgent')).toBe(true);
		expect(wrapper.find('[data-testid="stub-agent-building-indicator"]').exists()).toBe(false);

		await wrapper.find('[data-testid="ai-panel-emit-building"]').trigger('click');
		expect(wrapper.find('[data-testid="stub-agent-building-indicator"]').exists()).toBe(true);
		expect(editor.props('canEditAgent')).toBe(false);

		await wrapper.find('[data-testid="ai-panel-stop-building"]').trigger('click');
		expect(wrapper.find('[data-testid="stub-agent-building-indicator"]').exists()).toBe(false);
		expect(editor.props('canEditAgent')).toBe(true);
	});

	it('writes the panel thread id to the assistantThread query param', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		await wrapper.find('[data-testid="ai-panel-emit-thread-id"]').trigger('click');

		expect(routerReplace).toHaveBeenCalledWith({
			query: expect.objectContaining({ assistantThread: 'thread-99' }),
		});
	});

	it('drops the assistantThread query param when switching to another agent', async () => {
		routeQuery.assistantThread = 'thread-99';
		routeQuery.section = 'knowledge';
		const wrapper = await renderView();

		await wrapper.find('[data-testid="stub-switch-agent"]').trigger('click');

		expect(routerPush).toHaveBeenCalledWith(
			expect.objectContaining({
				params: { projectId: 'p1', agentId: 'a2' },
				query: { section: 'knowledge' },
			}),
		);
	});

	it('closes the AI panel when the embedded panel emits close', async () => {
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(true);

		await wrapper.find('[data-testid="ai-panel-emit-close"]').trigger('click');

		expect(wrapper.find('[data-testid="agent-ai-dock"]').exists()).toBe(false);
	});

	it('renders artifact mode with the editor and without the build chat', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});

		expect(getAgentMock).toHaveBeenCalledWith({ baseUrl: 'http://localhost:5678' }, 'p2', 'a2');
		expect(fetchConfigMock).toHaveBeenCalledWith('p2', 'a2');
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-build-chat-show-button"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="stub-agent-builder-header"]').attributes()).toMatchObject({
			'data-artifact-mode': 'true',
		});
	});

	it('drops a config edit queued right before the artifact lock engages instead of persisting it', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactEditingLocked: false,
			},
		});
		updateConfigMock.mockClear();

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { name: 'Renamed while building' });

			await wrapper.setProps({ artifactEditingLocked: true });
			await vi.advanceTimersByTimeAsync(500);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(updateConfigMock).not.toHaveBeenCalled();
	});

	it('drops a queued MCP toggle when the artifact lock engages instead of persisting it', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactEditingLocked: false,
			},
		});
		const { useMCPStore } = await import('@n8n/frontend-module-mcp');
		const toggleAgentMcpAccess = vi
			.spyOn(useMCPStore(), 'toggleAgentMcpAccess')
			.mockResolvedValue({ updatedCount: 1, updatedIds: ['a2'], unchangedIds: [] });

		// See the sibling MCP test below: a failed initialize() drops the toggle
		// silently, so guard the mount before emitting.
		const editorColumn = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editorColumn.props('agent')).toBeTruthy();

		vi.useFakeTimers();
		try {
			editorColumn.vm.$emit('toggle-mcp-access', true);

			await wrapper.setProps({ artifactEditingLocked: true });
			await vi.advanceTimersByTimeAsync(500);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(toggleAgentMcpAccess).not.toHaveBeenCalled();
	});

	it('resets the optimistic MCP override when a queued toggle is dropped by the artifact lock', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
				artifactEditingLocked: false,
			},
		});
		const { useMCPStore } = await import('@n8n/frontend-module-mcp');
		vi.spyOn(useMCPStore(), 'toggleAgentMcpAccess').mockResolvedValue({
			updatedCount: 1,
			updatedIds: ['a2'],
			unchangedIds: [],
		});

		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentAvailableInMcp'),
		).toBe(false);

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('toggle-mcp-access', true);
			await nextTick();
			// The optimistic toggle shows immediately, before the lock drops it.
			expect(
				wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentAvailableInMcp'),
			).toBe(true);

			await wrapper.setProps({ artifactEditingLocked: true });
			await vi.advanceTimersByTimeAsync(500);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		// The queued save was dropped — the override must not keep showing an
		// unsaved value after the lock releases.
		expect(
			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentAvailableInMcp'),
		).toBe(false);
	});

	it('flushes a pending MCP toggle before switching agents', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p1',
				artifactAgentId: 'a1',
			},
		});
		const { useMCPStore } = await import('@n8n/frontend-module-mcp');
		const toggleAgentMcpAccess = vi.spyOn(useMCPStore(), 'toggleAgentMcpAccess').mockResolvedValue({
			updatedCount: 1,
			updatedIds: ['a1'],
			unchangedIds: [],
		});

		// See the sibling MCP test above: a failed initialize() drops the toggle
		// silently, so guard the mount before emitting.
		expect(showErrorMock).not.toHaveBeenCalled();
		const editorColumn = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editorColumn.props('agent')).toBeTruthy();

		vi.useFakeTimers();
		try {
			editorColumn.vm.$emit('toggle-mcp-access', true);
			await nextTick();

			await wrapper.setProps({ artifactAgentId: 'a2' });
			await flushPromises();

			expect(toggleAgentMcpAccess).toHaveBeenCalledExactlyOnceWith('a1', true);
		} finally {
			vi.useRealTimers();
			wrapper.unmount();
		}
	});

	it('resets the autosave save status when the artifact agent target changes', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { name: 'Agent A edit' });
			await nextTick();
			// Let the debounced config autosave fire and resolve — status lands on
			// 'saved' for A with a `saved → idle` hold timer queued.
			await vi.advanceTimersByTimeAsync(500);
			await flushPromises();
			expect(header.props('saveStatus')).toBe('saved');

			// Genuine A→B switch: initialize() drains A's autosave loop, then
			// reset() clears the inherited 'saved' indicator before B can show it.
			await wrapper.setProps({ artifactAgentId: 'a3' });
			await flushPromises();

			expect(header.props('saveStatus')).toBe('idle');

			// The `saved → idle` hold timer A queued must not fire for B.
			await vi.advanceTimersByTimeAsync(5000);
			expect(header.props('saveStatus')).toBe('idle');
		} finally {
			vi.useRealTimers();
			wrapper.unmount();
		}
	});

	it('resets autosave save status on target change even when the previous agent drain fails', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		const { useMCPStore } = await import('@n8n/frontend-module-mcp');
		vi.spyOn(useMCPStore(), 'toggleAgentMcpAccess').mockRejectedValue(new Error('mcp save failed'));

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { name: 'Agent A edit' });
			await nextTick();
			await vi.advanceTimersByTimeAsync(500);
			await flushPromises();
			expect(header.props('saveStatus')).toBe('saved');

			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('toggle-mcp-access', true);
			await nextTick();

			await wrapper.setProps({ artifactAgentId: 'a3' });
			await flushPromises();

			expect(header.props('saveStatus')).toBe('idle');
			await expect(
				(wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave(),
			).resolves.toBeUndefined();
		} finally {
			vi.useRealTimers();
			wrapper.unmount();
		}
	});

	it('retains the autosave save status when a pending artifact persists under the same id', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p1',
				artifactAgentId: 'aBcDeFgHiJkLmNoP',
				artifactAgentPending: true,
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		vi.useFakeTimers();
		try {
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { instructions: 'first edit' });
			await nextTick();
			await vi.advanceTimersByTimeAsync(500);
			await flushPromises();
			expect(header.props('saveStatus')).toBe('saved');

			// Same-id pending → persisted hydrates without unmounting and must not
			// reset the autosave loop's status.
			await wrapper.setProps({ artifactAgentPending: false });
			await flushPromises();

			expect(header.props('saveStatus')).toBe('saved');
		} finally {
			vi.useRealTimers();
			wrapper.unmount();
		}
	});

	it('still resets autosave state when a pending-target hydration supersedes the switch mid-drain', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		vi.useFakeTimers();
		try {
			// A's save hangs so the A→B switch's drain stays in flight.
			let rejectSave: (error: Error) => void = () => {};
			updateConfigMock.mockImplementationOnce(
				async () =>
					await new Promise((_resolve, reject) => {
						rejectSave = reject;
					}),
			);
			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { name: 'Agent A edit' });
			await nextTick();
			await vi.advanceTimersByTimeAsync(500);

			// Genuine switch to a pending B: the switching init starts draining
			// A's hanging save and cannot reach its reset yet.
			await wrapper.setProps({ artifactAgentId: 'a3', artifactAgentPending: true });
			// B persists while that drain is still in flight: the same-target
			// hydration supersedes the switching init and must take over the
			// owed reset.
			await wrapper.setProps({ artifactAgentPending: false });

			// A's save eventually fails; it belongs to A and must stay detached.
			rejectSave(new Error('save for A failed'));
			await flushPromises();

			expect(header.props('saveStatus')).toBe('idle');
			// B's flush must not rethrow A's error.
			await expect(
				(wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave(),
			).resolves.toBeUndefined();
		} finally {
			vi.useRealTimers();
			wrapper.unmount();
		}
	});

	it('keeps artifact mode tab switching out of the route query', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});
		routerReplace.mockClear();

		wrapper
			.findComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:activeMainTab', 'settings');
		await nextTick();

		expect(routerReplace).not.toHaveBeenCalled();
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('activeMainTab')).toBe(
			'settings',
		);
	});

	it('passes artifact ids and new-tab navigation into the embedded sessions list', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p2',
				artifactAgentId: 'a2',
			},
		});

		wrapper
			.findComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:activeMainTab', 'sessions');
		await nextTick();

		const sessions = wrapper.findComponent({ name: 'AgentSessionsListView' });
		expect(sessions.props()).toMatchObject({
			embedded: true,
			projectId: 'p2',
			agentId: 'a2',
			manageStoreLifecycle: false,
		});
	});

	it('refreshes the shell when another surface reports an update to this agent', async () => {
		// Unique ids: earlier tests leave mounted instances (and their bus
		// listeners) behind, so shared ids would inflate the mock call counts.
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p-bus',
				artifactAgentId: 'a-bus',
			},
		});
		getAgentMock.mockClear();
		fetchConfigMock.mockClear();

		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a-bus', source: 'channel-setup-card' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(getAgentMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p-bus',
			'a-bus',
		);
		expect(fetchConfigMock).toHaveBeenCalledWith('p-bus', 'a-bus');

		// Other agents' updates and the builder's own writes are ignored.
		getAgentMock.mockClear();
		fetchConfigMock.mockClear();
		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a-other', source: 'channel-setup-card' });
			agentsEventBus.emit('agentUpdated', { agentId: 'a-bus', source: 'agent-builder' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(getAgentMock).not.toHaveBeenCalled();
		expect(fetchConfigMock).not.toHaveBeenCalled();

		wrapper.unmount();
	});

	it.each([false, true])(
		'reloads an idle agent from push and defers updates during autosave (artifact: %s)',
		async (artifactMode) => {
			routeParams.projectId = 'p-push';
			routeParams.agentId = 'a-push';
			const wrapper = await renderView({
				props: {
					artifactMode,
					artifactProjectId: 'p-push',
					artifactAgentId: 'a-push',
				},
			});
			const update: PushMessage = {
				type: 'agentUpdated',
				data: { projectId: 'p-push', agentId: 'a-push', source: 'builder' },
			};
			getAgentMock.mockClear();
			fetchConfigMock.mockClear();

			vi.useFakeTimers();
			try {
				for (const listener of pushListeners) listener(update);
				await vi.advanceTimersByTimeAsync(400);
				await flushPromises();

				expect(getAgentMock).toHaveBeenCalledTimes(1);
				expect(fetchConfigMock).toHaveBeenCalledTimes(1);

				getAgentMock.mockClear();
				fetchConfigMock.mockClear();
				wrapper
					.findComponent({ name: 'AgentBuilderEditorColumn' })
					.vm.$emit('update:config', { instructions: 'Local pending edit' });
				await nextTick();

				for (const listener of pushListeners) listener(update);
				await vi.advanceTimersByTimeAsync(400);
				await flushPromises();

				expect(getAgentMock).not.toHaveBeenCalled();
				expect(fetchConfigMock).not.toHaveBeenCalled();
				expect(wrapper.find(externalUpdateSelector).exists()).toBe(false);

				// The remote change is not lost: once the local save lands it is applied.
				// (The save itself refetches the agent, so the config fetch is the marker.)
				await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();
				await nextTick();
				await flushPromises();

				expect(fetchConfigMock).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
				wrapper.unmount();
			}
		},
	);

	it('coalesces rapid external agent updates into one refresh cascade', async () => {
		const wrapper = await renderView({
			props: {
				artifactMode: true,
				artifactProjectId: 'p-debounce',
				artifactAgentId: 'a-debounce',
			},
		});
		getAgentMock.mockClear();
		fetchConfigMock.mockClear();

		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a-debounce', source: 'channel-setup-card' });
			agentsEventBus.emit('agentUpdated', { agentId: 'a-debounce', source: 'instance-ai' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();

		expect(getAgentMock).toHaveBeenCalledTimes(1);
		expect(fetchConfigMock).toHaveBeenCalledTimes(1);

		wrapper.unmount();
	});

	it('replays external agent updates that arrive before initialization completes', async () => {
		let resolveAgent!: (agent: ReturnType<typeof makeAgentResponse>) => void;
		getAgentMock.mockReturnValueOnce(new Promise((resolve) => (resolveAgent = resolve)));

		// Unique ids so stale mounted instances from earlier tests ignore the emit.
		const wrapper = await renderView({
			waitForAsyncSetup: false,
			props: {
				artifactMode: true,
				artifactProjectId: 'p-bus-init',
				artifactAgentId: 'a-bus-init',
			},
		});
		await vi.waitFor(() => {
			expect(getAgentMock).toHaveBeenCalledTimes(1);
			expect(fetchConfigMock).toHaveBeenCalledTimes(1);
		});

		agentsEventBus.emit('agentUpdated', { agentId: 'a-bus-init', source: 'channel-setup-card' });
		await nextTick();
		expect(getAgentMock).toHaveBeenCalledTimes(1);
		expect(fetchConfigMock).toHaveBeenCalledTimes(1);

		resolveAgent(makeAgentResponse());
		await flushPromises();
		await flushPromises();

		expect(getAgentMock).toHaveBeenCalledTimes(2);
		expect(fetchConfigMock).toHaveBeenCalledTimes(2);
		expect(getAgentMock).toHaveBeenLastCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'p-bus-init',
			'a-bus-init',
		);
		expect(fetchConfigMock).toHaveBeenLastCalledWith('p-bus-init', 'a-bus-init');

		wrapper.unmount();
	});

	it('surfaces errors from a replayed external agent update', async () => {
		let resolveAgent!: (agent: ReturnType<typeof makeAgentResponse>) => void;
		getAgentMock.mockReturnValueOnce(new Promise((resolve) => (resolveAgent = resolve)));
		fetchConfigMock.mockImplementationOnce(async () => {
			mockConfig.value = withDefaultLlm(intendedConfig);
		});
		const replayError = new Error('refresh failed');
		fetchConfigMock.mockRejectedValueOnce(replayError);

		const wrapper = await renderView({
			waitForAsyncSetup: false,
			props: {
				artifactMode: true,
				artifactProjectId: 'p-err',
				artifactAgentId: 'a-err',
			},
		});
		await vi.waitFor(() => {
			expect(fetchConfigMock).toHaveBeenCalledTimes(1);
		});

		// Lands mid-initialize → queued via pendingExternalRefresh, replayed after init.
		agentsEventBus.emit('agentUpdated', { agentId: 'a-err', source: 'channel-setup-card' });

		resolveAgent(makeAgentResponse());
		await flushPromises();
		await flushPromises();

		expect(showErrorMock).toHaveBeenCalledWith(replayError, 'agents.builder.loadError');
		wrapper.unmount();
	});

	it('opens an archived agent read-only and offers Unarchive and Delete', async () => {
		getAgentMock.mockImplementation(async () => makeAgentResponse({ isArchived: true }));
		agentPermissionsMock.canDelete.value = true;

		const wrapper = await renderView();
		agentPermissionsMock.canDelete.value = false;
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
		const actionIds = wrapper
			.findComponent({ name: 'AgentBuilderHeader' })
			.props('headerActions')
			.map((item: { id: string }) => item.id);

		expect(editor.props('canEditAgent')).toBe(false);
		expect(editor.props('canExecuteAgent')).toBe(false);
		expect(actionIds).toEqual(expect.arrayContaining(['unarchive', 'delete']));
		expect(actionIds).not.toContain('archive');
		expect(actionIds).not.toContain('import-json');
	});

	it('deletes an archived agent after confirmation and navigates to the project agents list', async () => {
		getAgentMock.mockImplementation(async () => makeAgentResponse({ isArchived: true }));
		agentPermissionsMock.canDelete.value = true;
		routerReplace.mockImplementationOnce(async () => {
			routeParams.agentId = '';
		});

		const wrapper = await renderView();

		wrapper.findComponent({ name: 'AgentBuilderHeader' }).vm.$emit('header-action', 'delete');
		await flushPromises();

		const confirmCall = openModalWithDataMock.mock.calls.find(
			(call) => (call[0] as { name?: string } | undefined)?.name === AGENT_CONFIRMATION_MODAL_KEY,
		);
		expect(confirmCall).toBeDefined();
		(confirmCall?.[0] as { data: { onConfirm: () => void } }).data.onConfirm();
		await flushPromises();

		expect(deleteAgentMock).toHaveBeenCalledWith(rootStoreMock.restApiContext, 'p1', 'a1');
		expect(favoritesStoreMock.removeFavoriteLocally).toHaveBeenCalledWith('a1', 'agent');
		expect(showErrorMock).not.toHaveBeenCalled();
		expect(routerReplace).toHaveBeenCalledWith('/projects/p1/agents');
	});

	it('localizes the error toast title when deleting an archived agent fails', async () => {
		// AGENT-1618: Delete error toast in the agent builder is hardcoded English
		getAgentMock.mockImplementation(async () => makeAgentResponse({ isArchived: true }));
		agentPermissionsMock.canDelete.value = true;
		const deleteError = new Error('delete failed');
		deleteAgentMock.mockRejectedValueOnce(deleteError);

		const wrapper = await renderView();

		// Simulate a non-English locale so any hardcoded English string stands out
		// from titles resolved through useI18n().baseText().
		baseTextMock.mockImplementation((key: string) => `localized:${key}`);

		wrapper.findComponent({ name: 'AgentBuilderHeader' }).vm.$emit('header-action', 'delete');
		await flushPromises();

		const confirmCall = openModalWithDataMock.mock.calls.find(
			(call) => (call[0] as { name?: string } | undefined)?.name === AGENT_CONFIRMATION_MODAL_KEY,
		);
		expect(confirmCall).toBeDefined();
		(confirmCall?.[0] as { data: { onConfirm: () => void } }).data.onConfirm();
		await flushPromises();

		expect(deleteAgentMock).toHaveBeenCalledWith(rootStoreMock.restApiContext, 'p1', 'a1');
		expect(showErrorMock).toHaveBeenCalledTimes(1);
		const [actualError, actualTitle] = showErrorMock.mock.calls[0];
		expect(actualError).toBe(deleteError);
		expect(actualTitle).toBe('localized:agents.builder.deleteError');
		const i18nKey = String(actualTitle).slice('localized:'.length);
		const actualI18nModule = await vi.importActual<typeof import('@n8n/i18n')>('@n8n/i18n');
		expect(actualI18nModule.i18n.exists(i18nKey)).toBe(true);
		expect(actualI18nModule.i18n.baseText('agents.builder.deleteError')).toBe(
			'Could not delete agent',
		);
		expect(routerReplace).not.toHaveBeenCalled();
		expect(favoritesStoreMock.removeFavoriteLocally).not.toHaveBeenCalled();
	});

	it('adds JSON import and export actions to the header menu', async () => {
		const wrapper = await renderView();
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });

		expect(header.props('headerActions')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'export-json', label: 'agents.builder.exportJson' }),
				expect.objectContaining({ id: 'import-json', label: 'agents.builder.importJson' }),
			]),
		);
	});

	it('toggles the favorite from the header menu', async () => {
		const wrapper = await renderView();

		wrapper
			.findComponent({ name: 'AgentBuilderHeader' })
			.vm.$emit('header-action', 'toggleFavorite');
		await flushPromises();

		expect(favoritesStoreMock.toggleFavorite).toHaveBeenCalledWith('a1', 'agent');
	});

	describe('unsaved (pending) artifact', () => {
		const pendingProps = {
			artifactMode: true,
			artifactProjectId: 'p1',
			artifactAgentId: 'aBcDeFgHiJkLmNoP',
			artifactAgentPending: true,
		};

		beforeEach(() => {
			mockPendingAgentRow('aBcDeFgHiJkLmNoP');
		});

		it('reads nothing but the existence probe for an agent that does not exist yet', async () => {
			await renderView({ props: pendingProps });

			expect(getAgentMock).toHaveBeenCalledTimes(1);
			expect(fetchConfigMock).not.toHaveBeenCalled();
			expect(createAgentMock).not.toHaveBeenCalled();
		});

		// A stale pending marker (the chat created the agent under this id, or a
		// previous binding write failed) must not draft over the real row.
		it('hydrates an existing row instead of drafting over it', async () => {
			getAgentMock.mockReset();
			getAgentMock.mockResolvedValue(
				makeAgentResponse({ id: 'aBcDeFgHiJkLmNoP', name: 'Support Triage' }),
			);
			const artifactPersistAgent = vi
				.fn()
				.mockResolvedValue(makeAgentResponse({ id: 'aBcDeFgHiJkLmNoP', name: 'Support Triage' }));
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			expect(editor.props('agentUnsaved')).toBe(false);
			expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'aBcDeFgHiJkLmNoP');
			// The host is told, so it can retire the stale pending marker.
			await vi.waitFor(() => expect(artifactPersistAgent).toHaveBeenCalledTimes(1));

			editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
			await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalled());
			// No second persist: the row already exists.
			expect(createAgentMock).not.toHaveBeenCalled();
			expect(artifactPersistAgent).toHaveBeenCalledTimes(1);
		});

		// The row is real and hydrated, so re-showing a blank draft would undo the
		// probe — but the binding must not be silently abandoned either.
		it('retries a failed binding on the next edit without reverting to a draft', async () => {
			const persisted = makeAgentResponse({ id: 'aBcDeFgHiJkLmNoP', name: 'Support Triage' });
			getAgentMock.mockReset();
			getAgentMock.mockResolvedValue(persisted);
			const artifactPersistAgent = vi
				.fn()
				.mockRejectedValueOnce(new Error('binding failed'))
				.mockResolvedValue(persisted);
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			await vi.waitFor(() => expect(artifactPersistAgent).toHaveBeenCalledTimes(1));
			// Hydrated, not drafting — the failed bind must not undo that.
			expect(editor.props('agentUnsaved')).toBe(false);

			editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
			await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalled());

			expect(artifactPersistAgent).toHaveBeenCalledTimes(2);
		});

		// The retry lives in `ensureAgentPersisted` — the funnel every mutating path
		// awaits — so a skill-only or MCP-only edit retries it too, not just a config
		// save.
		it('retries a failed binding from the shared persistence funnel', async () => {
			const persisted = makeAgentResponse({ id: 'aBcDeFgHiJkLmNoP', name: 'Support Triage' });
			getAgentMock.mockReset();
			getAgentMock.mockResolvedValue(persisted);
			const artifactPersistAgent = vi
				.fn()
				.mockRejectedValueOnce(new Error('binding failed'))
				.mockResolvedValue(persisted);
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			await vi.waitFor(() => expect(artifactPersistAgent).toHaveBeenCalledTimes(1));

			const ensureAgentPersisted = editor.props('ensureAgentPersisted') as () => Promise<void>;
			await ensureAgentPersisted();

			expect(artifactPersistAgent).toHaveBeenCalledTimes(2);
			// A satisfied binding is not retried again.
			await ensureAgentPersisted();
			expect(artifactPersistAgent).toHaveBeenCalledTimes(2);
		});

		it('creates the pending agent once and refreshes validation after the first save', async () => {
			const wrapper = await renderView({ props: pendingProps });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			editor.vm.$emit('update:config', {
				name: 'Support Agent',
				instructions: 'Answer support mail',
			});
			editor.vm.$emit('update:config', { model: 'anthropic/claude-sonnet-5-5' });
			await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

			expect(createAgentMock).toHaveBeenCalledTimes(1);
			expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
				id: 'aBcDeFgHiJkLmNoP',
				config: expect.objectContaining({ instructions: 'Answer support mail' }),
			});
			expect(updateConfigMock).not.toHaveBeenCalled();
			await vi.waitFor(() =>
				expect(
					wrapper
						.find('[data-testid="stub-agent-builder-header"]')
						.attributes('data-config-validation-status'),
				).toBe('valid'),
			);
			expect(wrapper.emitted('name-saved')).toContainEqual(['Support Agent']);
		});

		it('persists the icon and gradient with the first save, so a new agent keeps them', async () => {
			const wrapper = await renderView({ props: pendingProps });

			wrapper
				.findComponent({ name: 'AgentBuilderEditorColumn' })
				.vm.$emit('update:config', { instructions: 'Answer support mail' });
			await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());

			expect(createAgentMock).toHaveBeenCalledWith(expect.anything(), 'p1', expect.any(String), {
				id: 'aBcDeFgHiJkLmNoP',
				config: expect.objectContaining({
					personalisation: expect.objectContaining({
						icon: expect.any(String),
						gradient: expect.objectContaining({ angle: expect.any(Number) }),
					}),
				}),
			});
		});

		// The host's persist call creates AND durably binds the agent, so it stands
		// in for the plain create — and only its resolution retires the draft.
		it('persists a hosted artifact through the host, not the strict create', async () => {
			const artifactPersistAgent = vi.fn(
				async ({ config }: Parameters<typeof persistPendingAgent>[2]) =>
					makeCreationResponse(config, { id: 'aBcDeFgHiJkLmNoP' }),
			);
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			editor.vm.$emit('update:config', { name: 'Support Agent' });
			await vi.waitFor(() => expect(editor.props('agentUnsaved')).toBe(false));

			expect(artifactPersistAgent).toHaveBeenCalledTimes(1);
			expect(artifactPersistAgent).toHaveBeenCalledWith({
				projectId: 'p1',
				agentId: 'aBcDeFgHiJkLmNoP',
				name: 'Support Agent',
				config: expect.objectContaining({ name: 'Support Agent' }),
			});
			expect(createAgentMock).not.toHaveBeenCalled();
			expect(updateConfigMock).not.toHaveBeenCalled();
			expect(editor.props('agentUnsaved')).toBe(false);
		});

		it('keeps queued creation retries on their original artifact after switching targets', async () => {
			const firstCreate = Promise.withResolvers<ReturnType<typeof makeCreationResponse>>();
			const artifactPersistAgent = vi
				.fn()
				.mockReturnValueOnce(firstCreate.promise)
				.mockResolvedValue(makeCreationResponse(undefined, { id: pendingProps.artifactAgentId }));
			mockPendingAgentRow(pendingProps.artifactAgentId, 'otherPendingId12');
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			vi.useFakeTimers();
			try {
				editor.vm.$emit('update:config', { instructions: 'First edit' });
				await nextTick();
				await vi.advanceTimersByTimeAsync(500);
				expect(artifactPersistAgent).toHaveBeenCalledTimes(1);

				editor.vm.$emit('update:config', { instructions: 'Queued edit' });
				await nextTick();
				await vi.advanceTimersByTimeAsync(500);
				expect(artifactPersistAgent).toHaveBeenCalledTimes(1);

				await wrapper.setProps({ artifactAgentId: 'otherPendingId12' });
				firstCreate.reject(new Error('Creation failed'));
				await flushPromises();

				expect(artifactPersistAgent).toHaveBeenCalledTimes(2);
				expect(artifactPersistAgent).toHaveBeenLastCalledWith({
					projectId: 'p1',
					agentId: pendingProps.artifactAgentId,
					name: expect.any(String),
					config: expect.objectContaining({ instructions: 'Queued edit' }),
				});
				expect(
					wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('agentUnsaved'),
				).toBe(true);
				expect(updateConfigMock).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
				wrapper.unmount();
			}
		});

		it('adopts and reloads after a binding retry without overwriting the committed configuration', async () => {
			const persisted = makeCreationResponse(undefined, { id: 'aBcDeFgHiJkLmNoP', adopted: true });
			const artifactPersistAgent = vi
				.fn()
				.mockRejectedValueOnce(new Error('binding failed'))
				.mockResolvedValue(persisted);
			const wrapper = await renderView({
				props: { ...pendingProps, artifactPersistAgent },
			});
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

			editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
			await vi.waitFor(() => expect(artifactPersistAgent).toHaveBeenCalledTimes(1));
			await flushPromises();

			// Creation committed, but the binding failed. The next edit retries the binding.
			expect(updateConfigMock).not.toHaveBeenCalled();
			expect(editor.props('agentUnsaved')).toBe(true);
			getAgentMock.mockResolvedValue(persisted);

			editor.vm.$emit('update:config', { instructions: 'Answer support mail, politely' });
			await vi.waitFor(() =>
				expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' })),
			);

			expect(artifactPersistAgent).toHaveBeenCalledTimes(2);
			expect(editor.props('agentUnsaved')).toBe(false);
			expect(updateConfigMock).not.toHaveBeenCalled();
			expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'aBcDeFgHiJkLmNoP');
		});

		it('keeps the editor mounted while a newly persisted artifact hydrates', async () => {
			const wrapper = await renderView({ props: pendingProps });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const ensureAgentPersisted = editor.props('ensureAgentPersisted') as () => Promise<void>;

			await ensureAgentPersisted();

			let finishHydrating = () => {};
			getAgentMock.mockReturnValueOnce(
				new Promise((resolve) => {
					finishHydrating = () => resolve(makeAgentResponse());
				}),
			);

			await wrapper.setProps({ artifactAgentPending: false });
			await nextTick();

			expect(wrapper.find('[data-spinner="brand"]').exists()).toBe(false);
			expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).exists()).toBe(true);

			finishHydrating();
			await flushPromises();
		});

		it('flushes a pending config edit before same-agent artifact hydration', async () => {
			const wrapper = await renderView({ props: pendingProps });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const ensureAgentPersisted = editor.props('ensureAgentPersisted') as () => Promise<void>;

			vi.useFakeTimers();
			try {
				editor.vm.$emit('update:config', { instructions: 'Keep these instructions' });
				await nextTick();

				await ensureAgentPersisted();

				let resolveUpdate!: (value: {
					config: TestAgentConfig | null;
					versionId: string;
					stale: boolean;
				}) => void;
				updateConfigMock.mockReset();
				updateConfigMock.mockImplementation(
					() =>
						new Promise((resolve) => {
							resolveUpdate = resolve;
						}),
				);
				intendedConfig = {
					name: 'agents.new.defaultName',
					instructions: 'Keep these instructions',
				};
				fetchConfigMock.mockClear();

				await wrapper.setProps({ artifactAgentPending: false });
				await flushPromises();

				expect(updateConfigMock).toHaveBeenCalledWith(
					'p1',
					'aBcDeFgHiJkLmNoP',
					expect.objectContaining({ instructions: 'Keep these instructions' }),
					'hash-1',
				);
				expect(fetchConfigMock).not.toHaveBeenCalled();

				resolveUpdate({
					config: withDefaultLlm({
						name: 'agents.new.defaultName',
						instructions: 'Keep these instructions',
					}),
					versionId: 'v2',
					stale: false,
				});
				await flushPromises();

				expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'aBcDeFgHiJkLmNoP');
				expect(
					wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('localConfig'),
				).toEqual(expect.objectContaining({ instructions: 'Keep these instructions' }));

				updateConfigMock.mockClear();
				await vi.advanceTimersByTimeAsync(500);
				await flushPromises();
				expect(updateConfigMock).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
				wrapper.unmount();
			}
		});

		it('keeps a channel added while the persisted artifact trigger baseline finishes', async () => {
			let finishBaseline = () => {};
			const pendingBaseline = new Promise<string[]>((resolve) => {
				finishBaseline = () => resolve([]);
			});
			builderTelemetryMock.fetchInitialTriggersBaseline
				.mockResolvedValueOnce([])
				.mockReturnValueOnce(pendingBaseline);
			const wrapper = await renderView({ props: pendingProps });
			const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });
			const ensureAgentPersisted = editor.props('ensureAgentPersisted') as () => Promise<void>;

			await ensureAgentPersisted();
			await wrapper.setProps({ artifactAgentPending: false });
			await vi.waitFor(() =>
				expect(builderTelemetryMock.fetchInitialTriggersBaseline).toHaveBeenCalledTimes(2),
			);

			editor.vm.$emit('update:connected-triggers', ['slack']);
			await nextTick();
			finishBaseline();
			await flushPromises();

			expect(editor.props('connectedTriggers')).toEqual(['slack']);
		});
	});

	it('updates the favorite name in the sidebar when the agent is renamed', async () => {
		const wrapper = await renderView();

		wrapper
			.findComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:config', { name: 'Renamed Agent' });

		expect(favoritesStoreMock.renameFavorite).toHaveBeenCalledWith('a1', 'agent', 'Renamed Agent');
	});

	it('exports the current agent config as a JSON file from the header menu', async () => {
		Object.defineProperty(URL, 'createObjectURL', {
			configurable: true,
			value: vi.fn(),
		});
		Object.defineProperty(URL, 'revokeObjectURL', {
			configurable: true,
			value: vi.fn(),
		});
		createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:agent-json');
		revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
		anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		const createdAnchors: HTMLAnchorElement[] = [];
		const originalCreateElement = document.createElement.bind(document);
		const createElementSpy = vi.spyOn(document, 'createElement').mockImplementation((tagName) => {
			const element = originalCreateElement(tagName);
			if (tagName === 'a') {
				createdAnchors.push(element as HTMLAnchorElement);
			}
			return element;
		});

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentBuilderHeader' }).vm.$emit('header-action', 'export-json');
		await flushPromises();

		expect(createObjectURLSpy).toHaveBeenCalledWith(expect.any(Blob));
		const blob = createObjectURLSpy.mock.calls[0][0] as Blob;
		await expect(readBlobText(blob)).resolves.toBe(
			`${JSON.stringify(withDefaultLlm(intendedConfig), null, 2)}\n`,
		);
		expect(createdAnchors[0]?.download).toBe('Agent One.json');
		expect(anchorClickSpy).toHaveBeenCalled();
		expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:agent-json');

		createElementSpy.mockRestore();
	});

	it('saves the description from the header menu through the write-locked config path', async () => {
		getAgentWriteLockMock.mockResolvedValue(null);
		rootStoreMock.pushRef = 'tab-1';
		const wrapper = await renderView();
		await flushPromises();
		pushSendMock.mockClear();

		wrapper
			.findComponent({ name: 'AgentBuilderHeader' })
			.vm.$emit('header-action', 'edit-description');
		await nextTick();
		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({ name: 'agentDescriptionModal' }),
		);

		openModalWithDataMock.mock.calls[0][0].data.onConfirm('Answers support tickets');
		await flushPromises();

		expect(pushSendMock).toHaveBeenCalledWith({
			type: 'agentWriteAccessRequested',
			agentId: 'a1',
		});
		await vi.waitFor(() =>
			expect(updateConfigMock).toHaveBeenCalledWith(
				'p1',
				'a1',
				expect.objectContaining({ description: 'Answers support tickets' }),
				'hash-1',
			),
		);
	});

	it('saves the n8n Chat description through the write-locked config path and flushes before returning', async () => {
		const wrapper = await renderView();
		await flushPromises();

		await (
			wrapper.vm as unknown as { saveN8nChatDescription: (description: string) => Promise<void> }
		).saveN8nChatDescription('Handles support tickets');

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({ description: 'Handles support tickets' }),
			'hash-1',
		);
	});

	it('skips the n8n Chat description save when nothing changed', async () => {
		const wrapper = await renderView();
		await flushPromises();
		updateConfigMock.mockClear();

		await (
			wrapper.vm as unknown as { saveN8nChatDescription: (description: string) => Promise<void> }
		).saveN8nChatDescription('');

		expect(updateConfigMock).not.toHaveBeenCalled();
	});

	it('rejects the n8n Chat description save when the config save fails', async () => {
		const wrapper = await renderView();
		await flushPromises();
		updateConfigMock.mockRejectedValueOnce(new Error('network'));

		await expect(
			(
				wrapper.vm as unknown as { saveN8nChatDescription: (description: string) => Promise<void> }
			).saveN8nChatDescription('Handles support tickets'),
		).rejects.toThrow();
	});

	it('rejects the n8n Chat description save after a failed debounced save of it', async () => {
		const wrapper = await renderView();
		await flushPromises();
		const vm = wrapper.vm as unknown as {
			onConfigFieldUpdate: (updates: { description: string }) => void;
			saveN8nChatDescription: (description: string) => Promise<void>;
		};
		updateConfigMock.mockRejectedValueOnce(new Error('network'));
		vm.onConfigFieldUpdate({ description: 'Handles support tickets' });
		await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalled());
		await flushPromises();

		await expect(vm.saveN8nChatDescription('Handles support tickets')).rejects.toThrow();
	});

	it('includes n8n Chat in the initial trigger baseline when its flag is on', async () => {
		n8nChatFlag.value = true;
		await renderView();

		expect(builderTelemetryMock.fetchInitialTriggersBaseline).toHaveBeenCalledWith(
			expect.arrayContaining(['n8n_chat']),
		);
	});

	it('excludes n8n Chat from the initial trigger baseline when its flag is off', async () => {
		n8nChatFlag.value = false;
		await renderView();

		expect(builderTelemetryMock.fetchInitialTriggersBaseline).not.toHaveBeenCalledWith(
			expect.arrayContaining(['n8n_chat']),
		);
	});

	it('opens the JSON import modal and saves imported config from the header menu', async () => {
		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentBuilderHeader' }).vm.$emit('header-action', 'import-json');
		await nextTick();

		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'agentJsonImportModal',
				data: expect.objectContaining({
					onConfirm: expect.any(Function),
				}),
			}),
		);

		const importedConfig = {
			name: 'Imported agent',
			model: 'openai/gpt-4o-mini',
			credential: 'cred-openai',
			instructions: 'Use the imported settings.',
		};
		openModalWithDataMock.mock.calls[0][0].data.onConfirm(importedConfig);
		await nextTick();

		expect((wrapper.vm as unknown as { localConfig: unknown }).localConfig).toMatchObject(
			importedConfig,
		);
		expect((wrapper.vm as unknown as { agent: { name: string } }).agent.name).toBe(
			'Imported agent',
		);
		expect(favoritesStoreMock.renameFavorite).toHaveBeenLastCalledWith(
			'a1',
			'agent',
			'Imported agent',
		);

		await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();

		expect(updateConfigMock).toHaveBeenCalledWith(
			'p1',
			'a1',
			expect.objectContaining({
				...importedConfig,
				memory: { enabled: true, storage: 'n8n' },
			}),
			'hash-1',
		);
	});

	it('no longer renders the old editor-column action dropdown', async () => {
		const wrapper = await renderView();
		expect(wrapper.find('[data-testid="agent-header-actions"]').exists()).toBe(false);
	});

	it('passes the personal label instead of the personal project owner name', async () => {
		const wrapper = await renderView();
		const header = wrapper.findComponent({ name: 'AgentBuilderHeader' });
		expect(header.props('projectName')).toBe('Personal');
		expect(header.props('projectIcon')).toEqual({ type: 'icon', value: 'user' });
	});

	it('opens the tool config modal with the custom tool source', async () => {
		const validationIssue = {
			code: 'missing_reference' as const,
			path: 'tools.0.id',
			capability: {
				kind: 'tool' as const,
				id: 'custom_tool',
				index: 0,
				toolType: 'custom' as const,
			},
		};
		getAgentConfigValidationMock.mockResolvedValue({
			status: 'invalid',
			issues: [validationIssue],
		});
		const customTool: CustomToolEntry = {
			code: 'export async function run() {\n\treturn "ok";\n}',
			descriptor: {
				name: 'Lookup customer',
				description: 'Finds a customer',
				systemInstruction: null,
				inputSchema: null,
				outputSchema: null,
				hasSuspend: false,
				hasResume: false,
				hasToMessage: false,
				requireApproval: false,
				providerOptions: null,
			},
		};
		const toolRef: AgentJsonToolRef = { type: 'custom', id: 'custom_tool' };
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			tools: [toolRef],
		};
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValueOnce(
			makeAgentResponse({
				tools: {
					custom_tool: customTool,
				},
			}),
		);

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentCapabilitiesSection' }).vm.$emit('open-tool', {
			kind: 'tool',
			toolType: 'custom',
			id: 'custom_tool',
		});
		await nextTick();

		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'agentToolConfigModal',
				data: expect.objectContaining({ toolRef, customTool }),
			}),
		);
		const [{ data }] = openModalWithDataMock.mock.calls[0] as [
			{ data: { validationIssues: () => unknown[] } },
		];
		expect(data.validationIssues()).toEqual([validationIssue]);
	});

	it('applies the tools modal confirm payload as arrays to the local config', async () => {
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
		};
		mockConfig.value = withDefaultLlm(intendedConfig);

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentCapabilitiesSection' }).vm.$emit('add-tool');
		await nextTick();

		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'agentToolsModal',
				data: expect.objectContaining({
					projectId: 'p1',
					agentId: 'a1',
				}),
			}),
		);

		// The modal confirms with a single object payload — a positional handler
		// would land the whole object in `config.tools` and fail backend validation.
		const modalData = openModalWithDataMock.mock.calls[0][0].data as {
			onConfirm: (payload: { tools?: AgentJsonToolRef[]; mcpServers?: unknown[] }) => void;
		};
		const tools: AgentJsonToolRef[] = [{ type: 'custom', id: 'custom_tool' }];
		modalData.onConfirm({ tools, mcpServers: [] });
		await nextTick();

		const vm = wrapper.vm as unknown as {
			localConfig: { tools?: AgentJsonToolRef[]; mcpServers?: unknown[] };
		};
		expect(Array.isArray(vm.localConfig.tools)).toBe(true);
		expect(vm.localConfig.tools).toEqual(tools);
	});

	it('shows applied skills and opens a skill modal from the Skills section', async () => {
		const skill = {
			name: 'summarize_notes',
			description: 'Summarize notes before replying',
			instructions: 'Read the notes and produce a concise summary.',
		};
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			skills: [{ type: 'skill', id: 'summarize_notes' }],
		};
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValueOnce(
			makeAgentResponse({
				skills: {
					summarize_notes: skill,
				},
			}),
		);

		const wrapper = await renderView();

		const skillsSection = wrapper.findComponent({ name: 'AgentSkillsSection' });
		expect(skillsSection.exists()).toBe(true);
		expect(skillsSection.props('skills')).toEqual([{ id: 'summarize_notes', skill }]);

		skillsSection.vm.$emit('open-skill', 'summarize_notes');
		await nextTick();

		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'agentSkillModal',
				data: expect.objectContaining({
					skill,
					skillId: 'summarize_notes',
				}),
			}),
		);
	});

	it('removes an applied skill from the config skills list', async () => {
		const skill = {
			name: 'summarize_notes',
			description: 'Use when summarizing notes',
			instructions: 'Read the notes and produce a concise summary.',
		};
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			tools: [{ type: 'custom', id: 'custom_tool' }],
			skills: [{ type: 'skill', id: 'summarize_notes' }],
		};
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValueOnce(
			makeAgentResponse({
				skills: {
					summarize_notes: skill,
				},
			}),
		);

		const wrapper = await renderView();
		wrapper
			.findComponent({ name: 'AgentSkillsSection' })
			.vm.$emit('remove-skill', 'summarize_notes');
		await nextTick();

		const vm = wrapper.vm as unknown as {
			localConfig: { tools?: AgentJsonToolRef[]; skills?: AgentJsonSkillRef[] };
		};
		expect(vm.localConfig.tools).toEqual([{ type: 'custom', id: 'custom_tool' }]);
		expect(vm.localConfig.skills).toEqual([]);
		expect(wrapper.findComponent({ name: 'AgentSkillsSection' }).props('skills')).toEqual([]);
	});

	it('adds a skill without a duplicate config save or success toast', async () => {
		const skill = {
			name: 'Summarize Meetings',
			description: 'Use when summarizing meeting notes',
			instructions: 'Extract decisions and action items.',
		};
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			tools: [{ type: 'custom', id: 'custom_tool' }],
		};
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValueOnce(makeAgentResponse({ skills: {} }));
		createAgentSkillMock.mockResolvedValueOnce({
			id: 'skill_0Ab9ZkLm3Pq7Xy2N',
			skill,
			skillHash: 'skill-hash-1',
			versionId: 'v2',
		});
		getAgentMock.mockResolvedValueOnce(
			makeAgentResponse({
				skills: { skill_0Ab9ZkLm3Pq7Xy2N: skill },
				skillHashes: { skill_0Ab9ZkLm3Pq7Xy2N: 'skill-hash-1' },
			}),
		);

		const wrapper = await renderView();
		fetchConfigMock.mockClear();
		wrapper.findComponent({ name: 'AgentSkillsSection' }).vm.$emit('add-skill');
		// The modal opens once the agent is persisted.
		await flushPromises();

		expect(openModalWithDataMock).toHaveBeenCalledWith(
			expect.objectContaining({
				name: 'agentSkillModal',
				data: expect.objectContaining({
					projectId: 'p1',
					agentId: 'a1',
				}),
			}),
		);

		const modalData = openModalWithDataMock.mock.calls[0][0].data as {
			onConfirm: (payload: { skill: typeof skill }) => Promise<unknown>;
		};
		await modalData.onConfirm({ skill });

		const vm = wrapper.vm as unknown as {
			localConfig: { tools?: AgentJsonToolRef[]; skills?: AgentJsonSkillRef[] };
		};
		// The modal resolves before the agent refresh finishes.
		await vi.waitFor(() =>
			expect(vm.localConfig.skills).toEqual([{ type: 'skill', id: 'skill_0Ab9ZkLm3Pq7Xy2N' }]),
		);
		expect(vm.localConfig.tools).toEqual([{ type: 'custom', id: 'custom_tool' }]);
		expect(wrapper.findComponent({ name: 'AgentSkillsSection' }).props('skills')).toEqual([
			{ id: 'skill_0Ab9ZkLm3Pq7Xy2N', skill },
		]);
		expect(fetchConfigMock).toHaveBeenCalledWith('p1', 'a1');
		expect(updateConfigMock).not.toHaveBeenCalled();
		expect(showMessageMock).not.toHaveBeenCalled();
	});

	it('applies skill modal edits to the local config and agent resource', async () => {
		const skill = {
			name: 'summarize_notes',
			description: 'Use when summarizing notes',
			instructions: 'Read the notes and produce a concise summary.',
		};
		const updatedSkill = {
			name: 'meeting_summary',
			description: 'Use when extracting decisions from meeting notes',
			instructions: 'Extract decisions, risks, and action items.',
			references: [
				{
					path: 'references/guide.md',
					content: '# Guide',
				},
			],
		};
		// Skills drop allowed tools: the edit keeps everything else.
		intendedConfig = {
			name: 'Agent One',
			instructions: 'You are a helpful assistant.',
			tools: [{ type: 'workflow', workflow: 'load_workflow' }],
			skills: [{ type: 'skill', id: 'summarize_notes' }],
		};
		mockConfig.value = withDefaultLlm(intendedConfig);
		getAgentMock.mockResolvedValueOnce(
			makeAgentResponse({
				skills: {
					summarize_notes: skill,
				},
				skillHashes: { summarize_notes: 'skill-hash-1' },
			}),
		);
		updateAgentSkillMock.mockResolvedValueOnce({
			id: 'summarize_notes',
			skill: updatedSkill,
			skillHash: 'skill-hash-2',
			versionId: 'v2',
		});

		const wrapper = await renderView();
		wrapper.findComponent({ name: 'AgentSkillsSection' }).vm.$emit('open-skill', 'summarize_notes');
		await nextTick();

		const modalData = openModalWithDataMock.mock.calls[0][0].data as {
			onConfirm: (payload: { id: string; skill: typeof updatedSkill }) => void;
		};
		modalData.onConfirm({ id: 'summarize_notes', skill: updatedSkill });
		await nextTick();

		expect(
			(wrapper.vm as unknown as { agent: { skills: Record<string, unknown> } }).agent.skills,
		).toEqual({
			summarize_notes: updatedSkill,
		});
		expect(wrapper.findComponent({ name: 'AgentSkillsSection' }).props('skills')).toEqual([
			{ id: 'summarize_notes', skill: updatedSkill },
		]);

		await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();
		await nextTick();

		expect(updateAgentSkillMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			'summarize_notes',
			updatedSkill,
			'skill-hash-1',
			undefined,
		);
	});

	it.each([
		{ pinned: false, expected: { draft: 3, published: 1, latest: 3, pinned: false } },
		{ pinned: true, expected: { draft: 1, published: 1, latest: 3, pinned: true } },
	])(
		'counts the new skill version after a save that changed it (pinned: $pinned)',
		async ({ pinned, expected }) => {
			const skill = {
				name: 'summarize_notes',
				description: 'Use when summarizing notes',
				instructions: 'Read the notes and produce a concise summary.',
			};
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				skills: [{ type: 'skill', id: 'summarize_notes' }],
			};
			mockConfig.value = withDefaultLlm(intendedConfig);
			getAgentMock.mockResolvedValueOnce(
				makeAgentResponse({
					skills: { summarize_notes: skill },
					skillHashes: { summarize_notes: 'skill-hash-1' },
					skillVersions: {
						summarize_notes: { draft: pinned ? 1 : 2, published: 1, latest: 2, pinned },
					},
				}),
			);
			const editedSkill = { ...skill, instructions: 'Summarize in one line.' };
			updateAgentSkillMock.mockResolvedValueOnce({
				id: 'summarize_notes',
				skill: editedSkill,
				skillHash: 'skill-hash-2',
				versionId: 'v2',
			});

			const wrapper = await renderView();
			wrapper
				.findComponent({ name: 'AgentSkillsSection' })
				.vm.$emit('open-skill', 'summarize_notes');
			await nextTick();
			openModalWithDataMock.mock.calls[0][0].data.onConfirm({
				id: 'summarize_notes',
				skill: editedSkill,
			});
			await (wrapper.vm as unknown as { flushAutosave: () => Promise<void> }).flushAutosave();
			await nextTick();

			expect(
				(wrapper.vm as unknown as { agent: { skillVersions: Record<string, unknown> } }).agent
					.skillVersions.summarize_notes,
			).toEqual(expected);
		},
	);

	it('shows the loading spinner while initialize() is in flight and hides it after', async () => {
		// A promise that we control — lets us capture the intermediate loading state.
		let resolveAgent!: (v: unknown) => void;
		getAgentMock.mockReturnValueOnce(new Promise((r) => (resolveAgent = r)));

		const wrapper = await renderView({ waitForAsyncSetup: false });

		// initialize() hasn't resolved yet → spinner visible, content hidden.
		await nextTick();
		expect(wrapper.find('[data-spinner="brand"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-chat-column"]').exists()).toBe(false);

		// Let initialize() complete.
		resolveAgent(makeAgentResponse());
		await flushPromises();

		// Spinner gone, content rendered.
		expect(wrapper.find('[data-spinner="brand"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(true);
	});

	it('clears the loading spinner and shows an error when initialize() throws (finally path)', async () => {
		getAgentMock.mockRejectedValueOnce(new Error('network error'));

		const wrapper = await renderView({ waitForAsyncSetup: false });

		await flushPromises();

		// initialized is set in the `finally` block, so the spinner must be gone.
		expect(wrapper.find('[data-spinner="brand"]').exists()).toBe(false);
		// The catch block must have surfaced the error to the user.
		expect(showErrorMock).toHaveBeenCalledWith(expect.any(Error), expect.any(String));
	});
});

describe('AgentBuilderView — evals focus request', () => {
	beforeEach(() => {
		resetViewMocks();
		agentEvalsFlagMock.enabled = true;
	});

	async function seedFocusRequest(
		agentId: string,
		generate: boolean,
		props?: Record<string, unknown>,
	) {
		const { useAgentEvalsStore } = await import('../agentEvals.store');
		return await renderView({
			props,
			seedStores: () => {
				useAgentEvalsStore().requestEvalsFocus(agentId, generate);
			},
		});
	}

	/**
	 * Settle by pumping ticks rather than wall-clock polling: earlier blocks in
	 * this file install fake timers, under which `vi.waitFor` stalls.
	 *
	 * Condition-based rather than a fixed tick budget because the watcher holds
	 * the request until `initialize()` resolves, and how many ticks that takes
	 * varies with how the mocked fetches interleave. Stops early once `settled`
	 * holds; on a negative assertion it runs the full budget, which is what makes
	 * "still not shown" mean quiesced rather than merely not-yet-processed.
	 */
	async function settle(settled: () => boolean) {
		// Budget is generous because pumping microtasks is cheap and this file's
		// mocked fetch chains settle over a variable number of ticks under load.
		for (let i = 0; i < 200; i++) {
			if (settled()) return;
			await flushPromises();
			await nextTick();
		}
	}

	function evalsTabShown(wrapper: Awaited<ReturnType<typeof renderView>>) {
		return () => wrapper.find('[data-testid="agent-evals-tab-content"]').exists();
	}

	function savedGenerationCalls() {
		return generateDraftCasesMock.mock.calls.filter(([, , , options]) => options?.save !== false);
	}

	it('selects the evals tab and prepares unsaved examples for a request raised before it mounted', async () => {
		const wrapper = await seedFocusRequest('a1', false);
		await settle(() => evalsTabShown(wrapper)() && generateDraftCasesMock.mock.calls.length > 0);

		expect(evalsTabShown(wrapper)()).toBe(true);
		expect(generateDraftCasesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', {
			count: 10,
			save: false,
		});
		expect(savedGenerationCalls()).toEqual([]);
	});

	it('starts one saved generation when the request asks for it', async () => {
		await seedFocusRequest('a1', true);
		await settle(() => savedGenerationCalls().length > 0);

		// The empty-state preview can also request unsaved examples. Those must
		// not be mistaken for a second request to persist a dataset.
		expect(savedGenerationCalls()).toEqual([[expect.anything(), 'p1', 'a1', {}]]);
	});

	it('ignores a request naming a different agent', async () => {
		const wrapper = await seedFocusRequest('some-other-agent', true);
		await settle(evalsTabShown(wrapper));

		expect(evalsTabShown(wrapper)()).toBe(false);
		expect(generateDraftCasesMock).not.toHaveBeenCalled();
	});

	it('ignores the request while the evals tab is absent from the row', async () => {
		agentEvalsFlagMock.enabled = false;

		const wrapper = await seedFocusRequest('a1', true);
		await settle(evalsTabShown(wrapper));

		expect(evalsTabShown(wrapper)()).toBe(false);
		expect(generateDraftCasesMock).not.toHaveBeenCalled();
	});

	it('ignores the request while the agent is still unsaved', async () => {
		// Keep the Assistant generation request pending until the Agent exists.
		mockPendingAgentRow('aBcDeFgHiJkLmNoP');
		const wrapper = await seedFocusRequest('aBcDeFgHiJkLmNoP', true, {
			artifactMode: true,
			artifactProjectId: 'p1',
			artifactAgentId: 'aBcDeFgHiJkLmNoP',
			artifactAgentPending: true,
		});
		await settle(evalsTabShown(wrapper));

		expect(evalsTabShown(wrapper)()).toBe(false);
		expect(generateDraftCasesMock).not.toHaveBeenCalled();
	});

	// Not covered here: a request raised *after* this view mounted. It is the same
	// watcher on a different trigger, and a view-level test for it proved
	// irreducibly flaky in CI — this file's mounted views leave async work in
	// flight, so whether the request is served or still legitimately held within a
	// bounded settle is not deterministic. The store tests pin the hold/consume
	// semantics instead; see `agentEvals.store.test.ts`.
});

describe('AgentBuilderView — collaboration write lock', { timeout: 60_000 }, () => {
	beforeEach(() => {
		resetViewMocks();
		vi.restoreAllMocks();
		agentPermissionsMock.canCreate.value = true;
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canPublish.value = true;
		agentPermissionsMock.canUnpublish.value = true;
	});

	it('shows a read-only banner and disables editing when another user holds the lock', async () => {
		// Simulate an existing lock held by a different user and tab.
		getAgentWriteLockMock.mockResolvedValue({
			userId: 'user-2',
			clientId: 'tab-2',
		});
		rootStoreMock.pushRef = 'tab-1';
		usersStoreMock.currentUserId = 'user-1';

		const wrapper = await renderView();
		await flushPromises();

		// The collaboration banner is visible.
		expect(wrapper.find('[data-test-id="agent-collaboration-banner"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);

		// Editing is disabled via effectiveCanEditAgent → isEditingLocked.
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('canEditAgent')).toBe(
			false,
		);

		wrapper.unmount();
	});

	it('hides the assistant toggle behind the take-over banner for another tab', async () => {
		getAgentWriteLockMock.mockResolvedValue({ userId: 'user-1', clientId: 'tab-2' });
		rootStoreMock.pushRef = 'tab-1';
		usersStoreMock.currentUserId = 'user-1';

		const wrapper = await renderView();
		await flushPromises();

		expect(wrapper.find('[data-test-id="agent-collaboration-banner"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-collaboration-take-over"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);

		wrapper.unmount();
	});

	it('reacts to writeAccessAcquired from another client by showing the read-only banner', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ activeVersionId: 'v1' }));
		// Start with no lock — lazy acquisition means the tab is writable
		// until someone else acquires the lock.
		getAgentWriteLockMock.mockResolvedValue(null);
		rootStoreMock.pushRef = 'tab-1';
		usersStoreMock.currentUserId = 'user-1';

		const wrapper = await renderView();
		await flushPromises();

		// No lock held by anyone — the tab is writable (lazy acquisition).
		expect(wrapper.find('[data-test-id="agent-collaboration-banner"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('canEditAgent')).toBe(
			true,
		);

		// Another client acquires the lock (takeover).
		const acquireOther: PushMessage = {
			type: 'writeAccessAcquired',
			data: {
				agentId: 'a1',
				userId: 'user-2',
				clientId: 'tab-2',
			},
		};
		for (const listener of pushListeners) listener(acquireOther);
		await flushPromises();

		// The banner appears and editing is disabled.
		expect(wrapper.find('[data-test-id="agent-collaboration-banner"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-builder-instance-ai-btn"]').exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).props('canEditAgent')).toBe(
			false,
		);

		wrapper.unmount();
	});

	it('requests the lock on the first edit while staying editable and autosaving', async () => {
		getAgentWriteLockMock.mockResolvedValue(null);
		rootStoreMock.pushRef = 'tab-1';
		usersStoreMock.currentUserId = 'user-1';

		const wrapper = await renderView();
		await flushPromises();
		pushSendMock.mockClear();
		const editor = wrapper.findComponent({ name: 'AgentBuilderEditorColumn' });

		editor.vm.$emit('update:config', { instructions: 'Answer support mail' });
		await flushPromises();

		// The edit requests the lazy lock…
		expect(pushSendMock).toHaveBeenCalledWith({
			type: 'agentWriteAccessRequested',
			agentId: 'a1',
		});
		// …but the round-trip must not disable the editor or cancel the
		// autosave the same edit scheduled.
		expect(editor.props('canEditAgent')).toBe(true);
		await vi.waitFor(() => expect(updateConfigMock).toHaveBeenCalled());

		// Once acknowledged, this tab is the writer and stays editable.
		const acquired: PushMessage = {
			type: 'writeAccessAcquired',
			data: { agentId: 'a1', userId: 'user-1', clientId: 'tab-1' },
		};
		for (const listener of pushListeners) listener(acquired);
		await flushPromises();
		expect(wrapper.find('[data-test-id="agent-collaboration-banner"]').exists()).toBe(false);
		expect(editor.props('canEditAgent')).toBe(true);

		wrapper.unmount();
	});
});

describe(
	'AgentBuilderView — budget cap increase from the preview dock',
	{ timeout: 60_000 },
	() => {
		beforeEach(() => {
			resetViewMocks();
			vi.restoreAllMocks();
			agentPermissionsMock.canCreate.value = true;
			agentPermissionsMock.canUpdate.value = true;
			agentPermissionsMock.canPublish.value = true;
			agentPermissionsMock.canUnpublish.value = true;
		});

		type IncreaseBudget = (payload: {
			field: 'monthlyBudgetUsd' | 'sessionCostCapUsd';
			amount: number;
		}) => Promise<boolean>;

		function dockIncreaseBudget(
			wrapper: Awaited<ReturnType<typeof renderView>>,
		): IncreaseBudget | undefined {
			return wrapper.findComponent({ name: 'AgentTestDock' }).props('increaseBudget') as
				| IncreaseBudget
				| undefined;
		}

		it('passes an increaseBudget handler to the preview dock while editing is allowed', async () => {
			const wrapper = await renderView();
			await flushPromises();

			expect(dockIncreaseBudget(wrapper)).toBeTypeOf('function');

			wrapper.unmount();
		});

		it('omits the increaseBudget handler when another user holds the lock', async () => {
			getAgentWriteLockMock.mockResolvedValue({
				userId: 'user-2',
				clientId: 'tab-2',
			});
			rootStoreMock.pushRef = 'tab-1';
			usersStoreMock.currentUserId = 'user-1';

			const wrapper = await renderView();
			await flushPromises();

			expect(dockIncreaseBudget(wrapper)).toBeUndefined();

			wrapper.unmount();
		});

		it('persists the raised cap before resolving true', async () => {
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockClear();

			const saved = await dockIncreaseBudget(wrapper)?.({
				field: 'sessionCostCapUsd',
				amount: 5,
			});

			expect(saved).toBe(true);
			expect(updateConfigMock).toHaveBeenCalledWith(
				'p1',
				'a1',
				expect.objectContaining({
					config: expect.objectContaining({
						guardrails: expect.objectContaining({
							budget: expect.objectContaining({ enabled: true, sessionCostCapUsd: 5 }),
						}),
					}),
				}),
				'hash-1',
			);

			wrapper.unmount();
		});

		it('resolves false when the save fails', async () => {
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockRejectedValueOnce(new Error('save failed'));

			const saved = await dockIncreaseBudget(wrapper)?.({
				field: 'sessionCostCapUsd',
				amount: 5,
			});

			expect(saved).toBe(false);

			wrapper.unmount();
		});

		it('resolves false when the save conflicts and the server config is reloaded', async () => {
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockRejectedValueOnce(
				new ResponseError('Agent config was changed elsewhere', { httpStatusCode: 409 }),
			);

			const saved = await dockIncreaseBudget(wrapper)?.({
				field: 'sessionCostCapUsd',
				amount: 5,
			});

			expect(saved).toBe(false);

			wrapper.unmount();
		});

		it('rejects an increase that is not above the current cap', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockClear();

			const saved = await dockIncreaseBudget(wrapper)?.({
				field: 'sessionCostCapUsd',
				amount: 5,
			});

			expect(saved).toBe(false);
			expect(updateConfigMock).not.toHaveBeenCalled();

			wrapper.unmount();
		});

		it('clears the matching budget stop after a settings save persists a raised cap', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			const wrapper = await renderView();
			await flushPromises();

			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:budget-config', {
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 10 } } },
			});
			await flushPromises();

			expect(updateConfigMock).toHaveBeenCalledWith(
				'p1',
				'a1',
				expect.objectContaining({
					config: expect.objectContaining({
						guardrails: expect.objectContaining({
							budget: expect.objectContaining({ sessionCostCapUsd: 10 }),
						}),
					}),
				}),
				'hash-1',
			);
			expect(clearBudgetStopsMock).toHaveBeenCalledExactlyOnceWith(['sessionCostCapUsd']);

			wrapper.unmount();
		});

		it('keeps the budget stop when a settings save lowers the cap', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockClear();

			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:budget-config', {
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 2 } } },
			});
			await flushPromises();

			expect(clearBudgetStopsMock).not.toHaveBeenCalled();
			// The lowered cap still persists through the regular debounced autosave.
			expect(updateConfigMock).not.toHaveBeenCalled();

			wrapper.unmount();
		});

		it('lifts the budget stop when the cap persists after an MCP save failed', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			const wrapper = await renderView();
			await flushPromises();
			const { useMCPStore } = await import('@n8n/frontend-module-mcp');
			vi.spyOn(useMCPStore(), 'toggleAgentMcpAccess').mockRejectedValue(
				new Error('mcp save failed'),
			);

			// The failed MCP save leaves its loop rejecting later flushes.
			vi.useFakeTimers();
			try {
				wrapper
					.findComponent({ name: 'AgentBuilderEditorColumn' })
					.vm.$emit('toggle-mcp-access', true);
				await vi.advanceTimersByTimeAsync(500);
				await flushPromises();
			} finally {
				vi.useRealTimers();
			}
			expect(showErrorMock).toHaveBeenCalled();
			updateConfigMock.mockClear();
			clearBudgetStopsMock.mockClear();

			const saved = await dockIncreaseBudget(wrapper)?.({
				field: 'sessionCostCapUsd',
				amount: 10,
			});

			expect(saved).toBe(true);
			expect(updateConfigMock).toHaveBeenCalled();

			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:budget-config', {
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 20 } } },
			});
			await flushPromises();

			expect(clearBudgetStopsMock).toHaveBeenCalledExactlyOnceWith(['sessionCostCapUsd']);

			wrapper.unmount();
		});

		it('keeps the budget stop when the preview session changes during the settings save', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			routeQuery.continueSessionId = 'thread-1';
			const wrapper = await renderView();
			await flushPromises();
			const save = Promise.withResolvers<{
				config: TestAgentConfig;
				versionId: string;
				stale: boolean;
			}>();
			updateConfigMock.mockImplementationOnce(() => save.promise);

			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:budget-config', {
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 10 } } },
			});
			routeQuery.continueSessionId = 'thread-2';
			save.resolve({
				config: {
					name: 'Agent One',
					instructions: 'You are a helpful assistant.',
					config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 10 } } },
				},
				versionId: 'v1',
				stale: false,
			});
			await flushPromises();

			expect(clearBudgetStopsMock).not.toHaveBeenCalled();

			wrapper.unmount();
		});

		it('keeps the budget stop when the settings save conflicts', async () => {
			intendedConfig = {
				name: 'Agent One',
				instructions: 'You are a helpful assistant.',
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } },
			};
			const wrapper = await renderView();
			await flushPromises();
			updateConfigMock.mockRejectedValueOnce(
				new ResponseError('Agent config was changed elsewhere', { httpStatusCode: 409 }),
			);

			wrapper.findComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:budget-config', {
				config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 10 } } },
			});
			await flushPromises();

			expect(clearBudgetStopsMock).not.toHaveBeenCalled();

			wrapper.unmount();
		});
	},
);

describe('chat-first builder', () => {
	beforeEach(() => {
		builderExperimentMock.layout = { chatWidth: 'wide', testChat: 'inline' };
	});
	afterEach(() => {
		builderExperimentMock.layout = { chatWidth: 'current', testChat: 'dock' };
	});
	beforeEach(() => {
		resetViewMocks();
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canExecute.value = true;
	});
	async function renderWithPreviewLink(href: string) {
		return await renderView({
			props: { builderLayout: undefined },
			stubs: {
				InstanceAiChatPanel: {
					...commonStubs.InstanceAiChatPanel,
					components: { AgentMarkdownChunk },
					template: `<div><AgentMarkdownChunk source="[Preview](${href})" /><slot name="composer-header" /><slot name="composer-footer-start" /></div>`,
				},
			},
		});
	}
	it.each(['/projects/p1/agents/a1/preview', '/projects/p1/agents/a1?openPreview=true'])(
		'selects Test from an Assistant Preview link without navigation: %s',
		async (href) => {
			const wrapper = await renderWithPreviewLink(href);
			const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			const preview = wrapper.getComponent({ name: 'AgentTestDock' });
			await assistant.get('a').trigger('click');
			await flushPromises();
			expect(preview.props('isOpen')).toBe(true);
			expect(assistant.props('visible')).toBe(false);
			expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm).toBe(assistant.vm);
			expect(routerPush).not.toHaveBeenCalled();
		},
	);
	it.each(['building', 'not runnable', 'no permission'])(
		'keeps Build selected when a Preview link is blocked: %s',
		async (reason) => {
			if (reason === 'not runnable') {
				getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
			}
			if (reason === 'no permission') agentPermissionsMock.canExecute.value = false;
			const wrapper = await renderWithPreviewLink('/projects/p1/agents/a1/preview');
			const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			if (reason === 'building') assistant.vm.$emit('update:working', true);
			await nextTick();
			await assistant.get('a').trigger('click');
			await flushPromises();
			expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
			expect(assistant.props('visible')).toBe(true);
			expect(routerPush).not.toHaveBeenCalled();
		},
	);
	it('routes Preview links for another agent without opening the current Test chat', async () => {
		const wrapper = await renderWithPreviewLink('/projects/p2/agents/a2/preview');
		await wrapper.getComponent({ name: 'InstanceAiChatPanel' }).get('a').trigger('click');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		expect(routerPush).toHaveBeenCalledExactlyOnceWith('/projects/p2/agents/a2?openPreview=true');
	});
	it('opens the wide builder by default and keeps both chats mounted across mode changes', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		const preview = wrapper.getComponent({ name: 'AgentTestDock' });
		expect(assistant.props('closable')).toBe(true);
		expect(assistant.props('showOpenFullAssistant')).toBe(false);
		expect(preview.props('inline')).toBe(true);
		expect(assistant.props('visible')).toBe(true);
		await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
		await flushPromises();
		expect(preview.props('isOpen')).toBe(true);
		expect(assistant.props('visible')).toBe(false);
		expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm).toBe(assistant.vm);
		await preview.get('[data-testid="agent-builder-mode-build"]').trigger('click');
		await flushPromises();
		expect(assistant.props('visible')).toBe(true);
		expect(preview.props('isOpen')).toBe(false);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).vm).toBe(preview.vm);
	});
	it('ignores a pending Test transition after the user selects Build', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const save = Promise.withResolvers<{
			config: TestAgentConfig;
			versionId: string;
			stale: boolean;
		}>();
		updateConfigMock.mockImplementationOnce(() => save.promise);
		wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:config', {
			instructions: 'Answer support questions.',
		});
		await nextTick();
		const transition = wrapper.vm.setChatMode('test');
		await flushPromises();
		expect(updateConfigMock).toHaveBeenCalled();
		await wrapper.vm.setChatMode('build');
		if (!mockConfig.value) throw new Error('Agent config is missing');
		save.resolve({ config: mockConfig.value, versionId: 'v2', stale: false });
		expect(await transition).toBe(false);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});

	it.each(['target', 'session', 'new session', 'close', 'newer request'] as const)(
		'ignores a pending artifact preview after a change to %s',
		async (change) => {
			fetchedSessionThreads.push({ id: 'new-session', updatedAt: '2026-01-02T00:00:00Z' });
			const wrapper = await renderView({
				props: {
					artifactMode: true,
					artifactProjectId: 'p2',
					artifactAgentId: 'a2',
				},
			});
			const save = Promise.withResolvers<{
				config: TestAgentConfig;
				versionId: string;
				stale: boolean;
			}>();
			updateConfigMock.mockImplementationOnce(() => save.promise);
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).vm.$emit('update:config', {
				instructions: 'Answer support questions.',
			});
			await nextTick();
			const vm = wrapper.vm as unknown as {
				onOpenPreview: (
					source?: undefined,
					target?: undefined,
					sessionId?: string,
				) => Promise<boolean>;
			};
			const opening = vm.onOpenPreview(undefined, undefined, 'old-session');
			await flushPromises();
			expect(updateConfigMock).toHaveBeenCalled();
			const preview = wrapper.getComponent({ name: 'AgentTestDock' });
			let newer: Promise<boolean> | undefined;
			if (change === 'target') await wrapper.setProps({ artifactAgentId: 'a3' });
			if (change === 'session') preview.vm.$emit('session-select', 'new-session');
			if (change === 'new session') preview.vm.$emit('new-session');
			if (change === 'close') preview.vm.$emit('close');
			if (change === 'newer request') newer = vm.onOpenPreview(undefined, undefined, 'new-session');
			await nextTick();
			if (!mockConfig.value) throw new Error('Agent config is missing');
			save.resolve({ config: mockConfig.value, versionId: 'v2', stale: false });
			expect(await opening).toBe(false);
			if (newer) expect(await newer).toBe(true);
			await flushPromises();
			if (change === 'session' || change === 'newer request')
				expect(preview.props('effectiveSessionId')).toBe('new-session');
			expect(preview.props('effectiveSessionId')).not.toBe('old-session');
		},
	);

	it('keeps the standalone selector visible when the agent cannot run', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const selector = wrapper.getComponent({ name: 'AgentBuilderChatMode' });
		expect(selector.props('testDisabled')).toBe(true);
		expect(selector.props('testDisabledReason')).toBe('agents.builder.preview.disabledTooltip');
		expect(
			selector.get('[data-testid="agent-builder-mode-test"]').attributes('disabled'),
		).toBeDefined();
		expect(
			selector.get('[data-testid="agent-builder-mode-build"]').attributes('disabled'),
		).toBeUndefined();
	});

	it.each([
		{ chatWidth: 'current', testChat: 'inline' },
		{ chatWidth: 'wide', testChat: 'inline' },
		{ chatWidth: 'wide', testChat: 'dock' },
	])('keeps the Assistant artifact layout unchanged for $chatWidth / $testChat', async (layout) => {
		builderExperimentMock.layout = layout;
		trackExperimentExposure.mockClear();
		const wrapper = await renderView({
			props: {
				builderLayout: undefined,
				artifactMode: true,
				artifactProjectId: 'p1',
				artifactAgentId: 'a1',
			},
		});
		expect(wrapper.findComponent({ name: 'AgentBuilderChatMode' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'InstanceAiChatPanel' }).exists()).toBe(false);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('inline')).toBe(false);
		expect(wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('chatFirst')).toBe(
			false,
		);
		expect(trackExperimentExposure).not.toHaveBeenCalled();
	});

	it('keeps both mode selectors visible and disabled while the Assistant works', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		assistant.vm.$emit('update:working', true);
		await nextTick();
		for (const selector of wrapper.findAllComponents({ name: 'AgentBuilderChatMode' })) {
			expect(selector.props('disabled')).toBe(true);
			for (const button of selector.findAll('button'))
				expect(button.attributes('disabled')).toBeDefined();
		}
		await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		assistant.vm.$emit('update:working', false);
		await nextTick();
		await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
	});

	it.each([true, false])(
		'switches from Test to Build only after an accepted handoff (%s)',
		async (accepted) => {
			handoffMock.mockReturnValueOnce(accepted);
			const wrapper = await renderView({ props: { builderLayout: undefined } });
			const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
			await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
			await flushPromises();
			const preview = wrapper.getComponent({ name: 'AgentTestDock' });
			preview.vm.$emit('send-to-assistant');
			await flushPromises();
			expect(handoffMock).toHaveBeenCalled();
			expect(preview.props('isOpen')).toBe(!accepted);
			expect(assistant.props('visible')).toBe(accepted);
			expect(
				assistant.get('[data-testid="agent-builder-mode-build"]').attributes('aria-pressed'),
			).toBe(String(accepted));
		},
	);

	it('keeps width and test placement independent', async () => {
		const wrapper = await renderView({
			props: { builderLayout: { chatWidth: 'current', testChat: 'inline' } },
		});
		(wrapper.vm as unknown as { builderContainerWidth: number }).builderContainerWidth = 1440;
		await nextTick();
		expect(wrapper.get('[data-testid="agent-builder-container"]').attributes('style')).toContain(
			'--agent-ai-panel-width: 432px',
		);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('inline')).toBe(true);
		await wrapper.setProps({ builderLayout: { chatWidth: 'wide', testChat: 'dock' } });
		expect(wrapper.get('[data-testid="agent-builder-container"]').attributes('style')).toContain(
			'--agent-ai-panel-width: 936px',
		);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('inline')).toBe(false);
	});

	it('keeps chat closed if the user closes it during a pending Test transition', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		const save = Promise.withResolvers<{
			config: TestAgentConfig;
			versionId: string;
			stale: boolean;
		}>();
		updateConfigMock.mockImplementationOnce(() => save.promise);
		wrapper
			.getComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:config', { instructions: 'Answer support questions.' });
		await nextTick();
		const transition = wrapper.vm.setChatMode('test');
		await flushPromises();
		const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		assistant.vm.$emit('close');
		await nextTick();
		if (!mockConfig.value) throw new Error('Agent config is missing');
		save.resolve({ config: mockConfig.value, versionId: 'v2', stale: false });
		expect(await transition).toBe(false);
		expect(assistant.props('visible')).toBe(false);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});
	it('keeps configuration accessible on a narrow screen without unmounting chat', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		(wrapper.vm as unknown as { builderHostWidth: number }).builderHostWidth = 375;
		await nextTick();
		const assistant = wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		expect(assistant.props('closable')).toBe(true);
		assistant.vm.$emit('close');
		await nextTick();
		expect(assistant.props('visible')).toBe(false);
		await wrapper.get('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
		expect(assistant.props('visible')).toBe(true);
		expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm).toBe(assistant.vm);
		await assistant.get('[data-testid="agent-builder-mode-test"]').trigger('click');
		await flushPromises();
		const preview = wrapper.getComponent({ name: 'AgentTestDock' });
		expect(preview.props('closable')).toBe(true);
		preview.vm.$emit('close');
		await nextTick();
		expect(preview.props('isOpen')).toBe(false);
		await wrapper.get('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
		expect(assistant.props('visible')).toBe(false);
		expect(preview.props('isOpen')).toBe(true);
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).vm).toBe(preview.vm);
	});

	it('shows the same disclaimer in both empty chats', async () => {
		const wrapper = await renderView({ props: { builderLayout: undefined } });
		for (const name of ['InstanceAiChatPanel', 'AgentTestDock']) {
			expect(
				wrapper.getComponent({ name }).get('[data-testid="agent-builder-chat-disclaimer"]').text(),
			).toBe('instanceAi.input.disclaimer');
		}
	});

	it.each(['InstanceAiChatPanel', 'AgentTestDock'])(
		'ends the discovery hint after a message from %s',
		async (source) => {
			const wrapper = await renderView({ props: { builderLayout: undefined } });
			if (source === 'AgentTestDock') await wrapper.vm.setChatMode('test');
			const chat = wrapper.getComponent({ name: source });
			expect(chat.getComponent({ name: 'AgentBuilderChatMode' }).props('discovery')).toBe(true);
			chat.vm.$emit('message-sent');
			await nextTick();
			for (const mode of wrapper.findAllComponents({ name: 'AgentBuilderChatMode' })) {
				expect(mode.props('discovery')).toBe(false);
			}
		},
	);
});

describe('AgentBuilderView — safe testing Hold & Replay (V1)', () => {
	beforeEach(() => {
		resetViewMocks();
		commitAgentTestRunActionsMock.mockReset();
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canExecute.value = true;
	});

	it('is a complete no-op when the safe-testing flag is off', async () => {
		const wrapper = await renderView();
		const dock = wrapper.getComponent({ name: 'AgentTestDock' });

		expect(dock.props('chatMode')).toBeUndefined();
		expect(wrapper.find('[data-testid="agent-test-run-empty-state"]').exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentRunHeldActionsModal' }).exists()).toBe(false);
		wrapper.unmount();
	});

	it('runs in test mode with the safe testing empty state and starter chips when the flag is on', async () => {
		const sendPrompt = vi.fn();
		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentTestDock: {
					...commonStubs.AgentTestDock,
					template:
						'<aside data-testid="stub-agent-preview-dock"><slot name="empty-state" :send-prompt="sendPrompt" /></aside>',
					setup: () => ({ sendPrompt }),
				},
			},
		});

		const dock = wrapper.getComponent({ name: 'AgentTestDock' });
		expect(dock.props('chatMode')).toBe('test');
		expect(wrapper.get('[data-testid="agent-test-run-empty-title"]').text()).toBe(
			'agents.testRun.holdReplay.emptyState.title',
		);
		expect(wrapper.get('[data-testid="agent-test-run-empty-bullets"]').text()).toContain(
			'agents.testRun.holdReplay.emptyState.bulletReads',
		);
		expect(wrapper.get('[data-testid="agent-test-run-empty-bullets"]').text()).toContain(
			'agents.testRun.holdReplay.emptyState.bulletHolds',
		);

		const firstChip = wrapper.findAll('[data-testid="agent-test-run-starter-chip"]')[0];
		expect(firstChip).toBeDefined();
		await firstChip.trigger('click');
		await nextTick();
		// Starters go through the host send, so the composer draft stays as it is.
		expect(sendPrompt).toHaveBeenCalledExactlyOnceWith(firstChip.text());
		expect(dock.props('initialPrompt')).toBeUndefined();
		wrapper.unmount();
	});

	it('opens the confirm modal and commits held actions via POST /test-run/commit', async () => {
		const committedAt = new Date(2026, 10, 20, 14, 12, 0).toISOString();
		commitAgentTestRunActionsMock.mockResolvedValueOnce({
			committedAt,
			results: [{ actionId: 'call-1', toolName: 'slack__post_message', status: 'done' }],
		});

		const heldToolCalls = [
			{
				tool: 'slack__post_message',
				toolCallId: 'call-1',
				input: { channel: '#ops', text: 'Shipped' },
				state: 'done',
				simulation: {
					route: 'simulated',
					reason: 'served_from_world',
					evidence: ['world_write'],
				},
			},
		];

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentTestDock: {
					...commonStubs.AgentTestDock,
					data: () => ({ heldToolCalls }),
					template:
						'<aside data-testid="stub-agent-preview-dock"><slot name="after-reply" group-id="reply-1" :tool-calls="heldToolCalls" :complete="true" /></aside>',
				},
			},
		});

		// Ensure a session ID is bound so commit has a testChatId.
		await wrapper.getComponent({ name: 'AgentTestDock' }).vm.$emit('new-session');
		await nextTick();

		expect(wrapper.get('[data-testid="agent-held-actions-count"]').text()).toBe(
			'agents.testRun.holdReplay.onHold',
		);
		await wrapper.get('[data-testid="agent-held-actions-toggle"]').trigger('click');
		await nextTick();
		expect(wrapper.get('[data-testid="agent-held-actions-note"]').text()).toBe(
			'agents.testRun.holdReplay.nothingSent',
		);

		await wrapper.get('[data-testid="agent-held-actions-run-btn"]').trigger('click');
		await nextTick();

		const modal = wrapper.getComponent({ name: 'AgentRunHeldActionsModal' });
		expect(modal.props('open')).toBe(true);

		modal.vm.$emit('confirm');
		await flushPromises();

		expect(commitAgentTestRunActionsMock).toHaveBeenCalledWith(
			expect.anything(),
			'p1',
			'a1',
			expect.objectContaining({
				testChatId: expect.any(String),
				actionIds: ['call-1'],
			}),
		);
		expect(wrapper.get('[data-testid="agent-held-actions-committed-banner"]').text()).toBe(
			'agents.testRun.holdReplay.doneCount',
		);
		expect(wrapper.get('[data-testid="agent-held-actions-done-summary"]').text()).toBe(
			'agents.testRun.holdReplay.doneSummary',
		);
		wrapper.unmount();
	});

	it('does not open the confirm modal while the test reply is not complete', async () => {
		const heldToolCalls = [
			{
				tool: 'slack__post_message',
				toolCallId: 'call-1',
				input: { channel: '#ops', text: 'Shipped' },
				state: 'done',
				simulation: {
					route: 'simulated',
					reason: 'served_from_world',
					evidence: ['world_write'],
				},
			},
		];

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentTestDock: {
					...commonStubs.AgentTestDock,
					data: () => ({ heldToolCalls, complete: false }),
					template:
						'<aside data-testid="stub-agent-preview-dock"><button data-testid="finish-reply" @click="complete = true" /><slot name="after-reply" group-id="reply-1" :tool-calls="heldToolCalls" :complete="complete" /></aside>',
				},
			},
		});

		await wrapper.getComponent({ name: 'AgentTestDock' }).vm.$emit('new-session');
		await nextTick();
		await wrapper.get('[data-testid="agent-held-actions-toggle"]').trigger('click');
		await nextTick();

		const runButton = () => wrapper.get('[data-testid="agent-held-actions-run-btn"]');
		const modal = wrapper.getComponent({ name: 'AgentRunHeldActionsModal' });
		expect(runButton().attributes('disabled')).toBeDefined();
		await runButton().trigger('click');
		await nextTick();
		expect(modal.props('open')).toBe(false);

		await wrapper.get('[data-testid="finish-reply"]').trigger('click');
		await nextTick();
		expect(runButton().attributes('disabled')).toBeUndefined();
		await runButton().trigger('click');
		await nextTick();
		expect(modal.props('open')).toBe(true);
		wrapper.unmount();
	});

	it('disables Run until the test chat has a session', async () => {
		const heldToolCalls = [
			{
				tool: 'slack__post_message',
				toolCallId: 'call-1',
				state: 'done',
				simulation: {
					route: 'simulated',
					reason: 'served_from_world',
					evidence: ['world_write'],
				},
			},
		];

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentTestDock: {
					...commonStubs.AgentTestDock,
					data: () => ({ heldToolCalls }),
					template:
						'<aside data-testid="stub-agent-preview-dock"><slot name="after-reply" group-id="reply-1" :tool-calls="heldToolCalls" :complete="true" /></aside>',
				},
			},
		});

		await wrapper.get('[data-testid="agent-held-actions-toggle"]').trigger('click');
		await nextTick();
		const runButton = () => wrapper.get('[data-testid="agent-held-actions-run-btn"]');
		expect(runButton().attributes('disabled')).toBeDefined();
		await runButton().trigger('click');
		await nextTick();
		const modal = wrapper.getComponent({ name: 'AgentRunHeldActionsModal' });
		expect(modal.props('open')).toBe(false);

		await wrapper.getComponent({ name: 'AgentTestDock' }).vm.$emit('new-session');
		await nextTick();
		expect(runButton().attributes('disabled')).toBeUndefined();
		wrapper.unmount();
	});

	it('shows the held line for a send that the LLM mock made up, and not for its reads', async () => {
		const toolCalls = [
			{
				tool: 'slack__list_channels',
				toolCallId: 'call-read',
				state: 'done',
				simulation: { route: 'simulated_made_up', reason: 'invented_by_llm' },
			},
			{
				tool: 'slack__post_message',
				toolCallId: 'call-send',
				input: { channel: '#ops', text: 'Shipped' },
				state: 'done',
				simulation: {
					route: 'simulated_made_up',
					reason: 'invented_by_llm',
					evidence: ['world_write'],
				},
			},
		];

		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentTestDock: {
					...commonStubs.AgentTestDock,
					data: () => ({ toolCalls }),
					template:
						'<aside data-testid="stub-agent-preview-dock"><slot name="after-reply" group-id="reply-1" :tool-calls="toolCalls" :complete="true" /></aside>',
				},
			},
		});
		await wrapper.getComponent({ name: 'AgentTestDock' }).vm.$emit('new-session');
		await nextTick();

		expect(wrapper.find('[data-testid="agent-held-actions-count"]').exists()).toBe(true);
		expect(
			wrapper
				.getComponent({ name: 'AgentHeldActionsTray' })
				.props('actions')
				.map((action: { actionId: string }) => action.actionId),
		).toEqual(['call-send']);
		await wrapper.get('[data-testid="agent-held-actions-toggle"]').trigger('click');
		await nextTick();
		expect(wrapper.find('[data-testid="agent-held-actions-run-btn"]').exists()).toBe(true);
		wrapper.unmount();
	});

	it('sends a starter prompt from the standalone preview page without the composer', async () => {
		routeState.name = AGENT_PREVIEW_VIEW;
		const sendHostMessage = vi.fn().mockResolvedValue('accepted');
		const sendMessageFromOutside = vi.fn();
		const wrapper = await renderView({
			seedStores: () => {
				usePostHog().overrides = { [AGENT_SAFE_TESTING_FLAG]: { value: true } };
			},
			stubs: {
				AgentChatPanel: {
					name: 'AgentChatPanel',
					template: '<div><slot name="empty-state" /></div>',
					methods: { sendHostMessage, sendMessageFromOutside },
				},
			},
		});

		const page = wrapper.getComponent({ name: 'AgentTestChatPage' });
		const firstChip = wrapper.findAll('[data-testid="agent-test-run-starter-chip"]')[0];
		expect(firstChip).toBeDefined();
		await firstChip.trigger('click');
		await flushPromises();

		// A host send leaves the user's composer draft alone.
		expect(sendHostMessage).toHaveBeenCalledExactlyOnceWith(firstChip.text());
		expect(sendMessageFromOutside).not.toHaveBeenCalled();
		expect(page.props('initialPrompt')).toBeUndefined();

		await firstChip.trigger('click');
		await flushPromises();
		expect(sendHostMessage).toHaveBeenCalledTimes(2);
		wrapper.unmount();
	});
});

describe('AgentBuilderView — session list Open session action', () => {
	// AGENT-1812: Hide "Open session" in AgentSessionsListView when the preview cannot open.
	beforeEach(() => {
		resetViewMocks();
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canExecute.value = true;
	});

	afterEach(() => {
		agentPermissionsMock.canExecute.value = true;
	});

	async function renderSessionsTab({
		artifactMode = false,
		openAssistant = false,
	}: {
		artifactMode?: boolean;
		openAssistant?: boolean;
	} = {}) {
		fetchedSessionThreads.push({
			id: 'thread-1',
			title: 'Preview session',
			canContinueInPreview: true,
			status: 'succeeded',
			source: 'chat',
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:05:00Z',
			totalPromptTokens: 100,
			totalCompletionTokens: 50,
			totalCost: 0,
			totalDuration: 2_000,
			parentThreadId: null,
			parentAgentId: null,
			taskId: null,
			failureSummary: null,
		});

		const wrapper = await renderView({
			props: artifactMode
				? { artifactMode: true, artifactProjectId: 'p1', artifactAgentId: 'a1' }
				: {},
			stubs: {
				AgentSessionsListView: false,
			},
		});

		if (openAssistant && !wrapper.findComponent({ name: 'InstanceAiChatPanel' }).exists()) {
			await wrapper.get('[data-testid="agent-builder-instance-ai-btn"]').trigger('click');
			await nextTick();
		}

		wrapper
			.getComponent({ name: 'AgentBuilderEditorColumn' })
			.vm.$emit('update:activeMainTab', 'sessions');
		await flushPromises();

		return wrapper;
	}

	function rowMenu(wrapper: Awaited<ReturnType<typeof renderView>>) {
		return wrapper
			.getComponent({ name: 'AgentSessionListItem' })
			.getComponent(N8nDropdownMenu as Component);
	}

	function rowActionIds(wrapper: Awaited<ReturnType<typeof renderView>>): string[] {
		const { items } = rowMenu(wrapper).props() as { items: Array<DropdownMenuItemProps<string>> };
		return items.map((item) => item.id);
	}

	it.each([false, true])(
		'shows Open session and opens the preview dock when preview can open (artifactMode: %s)',
		async (artifactMode) => {
			const wrapper = await renderSessionsTab({ artifactMode });

			expect(rowActionIds(wrapper)).toContain('openSession');

			rowMenu(wrapper).vm.$emit('select', 'openSession');
			await flushPromises();

			expect(wrapper.getComponent({ name: 'AgentTestDock' }).props()).toMatchObject({
				isOpen: true,
				effectiveSessionId: 'thread-1',
			});
		},
	);

	it.each([
		'not runnable',
		'archived',
		'no execute permission',
		'assistant working',
		'assistant building',
	] as const)('hides Open session when preview cannot open: %s', async (reason) => {
		if (reason === 'not runnable') {
			getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		}
		if (reason === 'archived') {
			getAgentMock.mockResolvedValue(makeAgentResponse({ isArchived: true }));
		}
		if (reason === 'no execute permission') {
			agentPermissionsMock.canExecute.value = false;
		}

		const isAssistantBusy = reason === 'assistant working' || reason === 'assistant building';
		const wrapper = await renderSessionsTab({ openAssistant: isAssistantBusy });

		if (reason === 'assistant working') {
			wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:working', true);
			await nextTick();
		}
		if (reason === 'assistant building') {
			wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:building', true);
			await nextTick();
		}

		rowMenu(wrapper).vm.$emit('select', 'openSession');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		expect(rowActionIds(wrapper)).not.toContain('openSession');

		if (reason === 'assistant working') {
			wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:working', false);
			await nextTick();
			expect(rowActionIds(wrapper)).toContain('openSession');
		}
		if (reason === 'assistant building') {
			wrapper.getComponent({ name: 'InstanceAiChatPanel' }).vm.$emit('update:building', false);
			await nextTick();
			expect(rowActionIds(wrapper)).toContain('openSession');
		}
	});

	it('hides Open session in artifact mode when the agent is not runnable', async () => {
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		const wrapper = await renderSessionsTab({ artifactMode: true });

		rowMenu(wrapper).vm.$emit('select', 'openSession');
		await flushPromises();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
		expect(rowActionIds(wrapper)).not.toContain('openSession');
	});

	it('keeps Open session available in artifact mode when the agent is runnable without execute scope', async () => {
		agentPermissionsMock.canExecute.value = false;
		const wrapper = await renderSessionsTab({ artifactMode: true });

		expect(rowActionIds(wrapper)).toContain('openSession');

		rowMenu(wrapper).vm.$emit('select', 'openSession');
		await flushPromises();

		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props()).toMatchObject({
			isOpen: true,
			effectiveSessionId: 'thread-1',
		});
	});
});

describe('AgentBuilderView — full-width AI panel', () => {
	type ViewWrapper = Awaited<ReturnType<typeof renderView>>;

	beforeEach(() => {
		resetViewMocks();
		fullWidthAiPanelEnabled.value = true;
		localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a1', 'true');
	});

	function useBlankSavedAgent() {
		intendedConfig = { name: 'Agent One', instructions: '' };
		mockConfig.value = withDefaultLlm(intendedConfig);
	}

	async function emitAssistantAgentUpdate() {
		vi.useFakeTimers();
		try {
			agentsEventBus.emit('agentUpdated', { agentId: 'a1', source: 'instance-ai' });
			await vi.advanceTimersByTimeAsync(400);
		} finally {
			vi.useRealTimers();
		}
		await flushPromises();
	}

	async function finishFirstBuild(wrapper: ViewWrapper) {
		await wrapper.get('[data-testid="ai-panel-emit-building"]').trigger('click');
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: true }));
		await emitAssistantAgentUpdate();
		await wrapper.get('[data-testid="ai-panel-stop-building"]').trigger('click');
		await flushPromises();
	}

	const dockOf = (wrapper: ViewWrapper) => wrapper.get('[data-testid="agent-ai-dock"]');
	const versionHistoryActionOf = (wrapper: ViewWrapper) =>
		wrapper
			.getComponent({ name: 'AgentBuilderHeader' })
			.props('headerActions')
			.find((item: { id: string }) => item.id === 'version-history');

	it('should start full width when the agent is new', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(wrapper.get('[data-testid="agent-ai-dock"]').attributes('data-full-width')).toBe('true');
	});

	it('should be full width before a new agent finishes loading', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView({ waitForAsyncSetup: false });

		expect(wrapper.find('[data-testid="agent-builder-editor-column"]').exists()).toBe(false);
		expect(wrapper.get('[data-testid="agent-ai-dock"]').attributes('data-full-width')).toBe('true');
	});

	it('should not start full width when the agent has config', async () => {
		const wrapper = await renderView();

		expect(
			wrapper.get('[data-testid="agent-ai-dock"]').attributes('data-full-width'),
		).toBeUndefined();
	});

	it('should start full width when a saved agent is blank', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();

		expect(dockOf(wrapper).attributes('data-full-width')).toBe('true');
	});

	it('should show the agent empty state with a centered composer while full width', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(wrapper.find('[data-test-id="instance-ai-embed-agent-empty-state"]').exists()).toBe(
			true,
		);
		expect(wrapper.findComponent({ name: 'AgentBuilderIntro' }).exists()).toBe(false);
		expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).props('centerEmptyState')).toBe(
			true,
		);
	});

	it('should show the template intro without centering for users outside the variant', async () => {
		fullWidthAiPanelEnabled.value = false;
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(wrapper.findComponent({ name: 'AgentBuilderIntro' }).exists()).toBe(true);
		expect(wrapper.find('[data-test-id="instance-ai-embed-agent-empty-state"]').exists()).toBe(
			false,
		);
		expect(wrapper.getComponent({ name: 'InstanceAiChatPanel' }).props('centerEmptyState')).toBe(
			false,
		);
	});

	it('should stop centering the chat after the first build finishes', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const panel = () => wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		expect(panel().props('centerEmptyState')).toBe(true);

		await finishFirstBuild(wrapper);
		expect(panel().props('centerEmptyState')).toBe(false);
		expect(wrapper.find('[data-test-id="instance-ai-embed-agent-empty-state"]').exists()).toBe(
			false,
		);
	});

	it('should not start full width for users outside the variant', async () => {
		fullWidthAiPanelEnabled.value = false;
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();

		expect(dockOf(wrapper).attributes('data-full-width')).toBeUndefined();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).attributes('inert'),
		).toBeUndefined();
	});

	it('should hide the editor column until the first build finishes', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const editor = () => wrapper.getComponent({ name: 'AgentBuilderEditorColumn' });
		expect(editor().attributes('inert')).toBeDefined();

		await finishFirstBuild(wrapper);
		expect(editor().attributes('inert')).toBeUndefined();
	});

	it('should not let the user close the chat until the first build finishes', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const panel = () => wrapper.getComponent({ name: 'InstanceAiChatPanel' });
		expect(panel().props('closable')).toBe(false);

		await finishFirstBuild(wrapper);
		expect(panel().props('closable')).toBe(true);
	});

	it('when agent is initally building, ai panel should be full width', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const dock = () => wrapper.get('[data-testid="agent-ai-dock"]');

		await wrapper.get('[data-testid="ai-panel-emit-building"]').trigger('click');
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		await emitAssistantAgentUpdate();
		expect(dock().attributes('data-full-width')).toBe('true');

		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: true }));
		await emitAssistantAgentUpdate();
		expect(dock().attributes('data-full-width')).toBe('true');

		await wrapper.get('[data-testid="ai-panel-stop-building"]').trigger('click');
		expect(dock().attributes('data-full-width')).toBeUndefined();
	});

	it('should end full width when a build ends and the agent is not runnable', async () => {
		useBlankSavedAgent();
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		const wrapper = await renderView();
		expect(dockOf(wrapper).attributes('data-full-width')).toBe('true');

		await wrapper.get('[data-testid="ai-panel-emit-building"]').trigger('click');
		await wrapper.get('[data-testid="ai-panel-stop-building"]').trigger('click');
		await flushPromises();

		expect(dockOf(wrapper).attributes('data-full-width')).toBeUndefined();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).attributes('inert'),
		).toBeUndefined();
	});

	it('should not return to full width when the user reopens the closed assistant', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const vm = wrapper.vm as unknown as { toggleAiPanel: () => void };
		expect(dockOf(wrapper).attributes('data-full-width')).toBe('true');

		vm.toggleAiPanel();
		await nextTick();
		vm.toggleAiPanel();
		await nextTick();

		expect(dockOf(wrapper).attributes('data-full-width')).toBeUndefined();
		expect(
			wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).attributes('inert'),
		).toBeUndefined();
	});

	it('should not carry full width over to the next agent while it loads', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		expect(dockOf(wrapper).attributes('data-full-width')).toBe('true');

		getAgentMock.mockReturnValue(new Promise(() => {}));
		localStorage.setItem('N8N_AGENT_AI_PANEL_OPEN:p1:a2', 'true');
		routeParams.agentId = 'a2';
		await flushPromises();

		expect(dockOf(wrapper).attributes('data-full-width')).toBeUndefined();
	});

	it('should not start full width when a blank agent is archived', async () => {
		useBlankSavedAgent();
		getAgentMock.mockResolvedValue(makeAgentResponse({ isArchived: true }));
		const wrapper = await renderView();

		expect(dockOf(wrapper).attributes('data-full-width')).toBeUndefined();
	});

	it('when isRunnable is reset ai panel shouldnt be full width', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		const wrapper = await renderView();
		const dock = () => wrapper.get('[data-testid="agent-ai-dock"]');

		await wrapper.get('[data-testid="ai-panel-emit-building"]').trigger('click');
		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: true }));
		await emitAssistantAgentUpdate();
		await wrapper.get('[data-testid="ai-panel-stop-building"]').trigger('click');
		expect(dock().attributes('data-full-width')).toBeUndefined();

		getAgentMock.mockResolvedValue(makeAgentResponse({ isRunnable: false }));
		await emitAssistantAgentUpdate();
		expect(dock().attributes('data-full-width')).toBeUndefined();
	});

	it('should stay full width when a template makes the agent runnable before the assistant builds', async () => {
		history.replaceState({ instanceAiPendingAgentId: 'a1' }, '');
		intendedConfig = { name: 'New Agent', instructions: AGENT_TEMPLATES[0].config.instructions };
		mockConfig.value = withDefaultLlm(intendedConfig);
		const wrapper = await renderView();

		void (
			wrapper.vm as unknown as { onApplyTemplate: (t: unknown) => Promise<void> }
		).onApplyTemplate(AGENT_TEMPLATES[0]);
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		await flushPromises();

		expect(wrapper.getComponent({ name: 'AgentBuilderEditorColumn' }).props('agent')).toEqual(
			expect.objectContaining({ isRunnable: true }),
		);
		expect(wrapper.get('[data-testid="agent-ai-dock"]').attributes('data-full-width')).toBe('true');
	});

	it('should start full width when a new agent opens with a starter template', async () => {
		const wrapper = await renderView();
		const dock = () => wrapper.get('[data-testid="agent-ai-dock"]');
		expect(dock().attributes('data-full-width')).toBeUndefined();

		history.replaceState(
			{
				instanceAiPendingAgentId: 'a2',
				instanceAiPendingAgentStarter: { kind: 'template', templateId: AGENT_TEMPLATES[0].id },
			},
			'',
		);
		intendedConfig = { name: 'New Agent', instructions: AGENT_TEMPLATES[0].config.instructions };
		routeParams.agentId = 'a2';
		await vi.waitFor(() => expect(createAgentMock).toHaveBeenCalled());
		await flushPromises();

		expect(dock().attributes('data-full-width')).toBe('true');
	});

	it('should close a saved preview when the chat opens full width', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		useBlankSavedAgent();
		const wrapper = await renderView();

		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});

	it('should keep the preview closed when the URL asks to open it', async () => {
		routeQuery[OPEN_PREVIEW_PARAM] = 'true';
		useBlankSavedAgent();
		const wrapper = await renderView();

		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(false);
	});

	it('should keep version history closed while the chat is full width', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		expect(versionHistoryActionOf(wrapper).disabled).toBe(true);

		header.vm.$emit('header-action', 'version-history');
		header.vm.$emit('open-publish-timeline');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(false);

		await finishFirstBuild(wrapper);
		expect(versionHistoryActionOf(wrapper).disabled).toBe(false);
		header.vm.$emit('header-action', 'version-history');
		await flushPromises();
		expect(wrapper.findComponent({ name: 'AgentVersionHistoryPanel' }).exists()).toBe(true);
	});

	it('should hide header setup tasks while the chat is full width', async () => {
		useBlankSavedAgent();
		const wrapper = await renderView();
		const header = wrapper.getComponent({ name: 'AgentBuilderHeader' });
		expect(header.props('tasks')).toBeUndefined();

		await finishFirstBuild(wrapper);
		expect(header.props('tasks')).toBeDefined();
	});

	it('should animate the dock width only for users in the variant', async () => {
		const variantWrapper = await renderView();
		expect(dockOf(variantWrapper).classes()).toContain('aiDockAnimated');
		variantWrapper.unmount();

		fullWidthAiPanelEnabled.value = false;
		const controlWrapper = await renderView();
		expect(dockOf(controlWrapper).classes()).not.toContain('aiDockAnimated');
	});

	it('should not animate the dock width while the user resizes it', async () => {
		const wrapper = await renderView();
		const resizer = dockOf(wrapper).getComponent({ name: 'ResizeWrapper' });

		resizer.vm.$emit('resizestart');
		await nextTick();
		expect(dockOf(wrapper).classes()).not.toContain('aiDockAnimated');

		resizer.vm.$emit('resizeend');
		await nextTick();
		expect(dockOf(wrapper).classes()).toContain('aiDockAnimated');
	});

	it('should not animate the dock width while the user resizes the preview dock', async () => {
		localStorage.setItem('N8N_AGENT_PREVIEW_OPEN:p1:a1', 'true');
		const wrapper = await renderView();
		expect(wrapper.getComponent({ name: 'AgentTestDock' }).props('isOpen')).toBe(true);
		const resizer = wrapper
			.findAllComponents({ name: 'ResizeWrapper' })
			.find((candidate) => candidate.findComponent({ name: 'AgentTestDock' }).exists());
		if (!resizer) throw new Error('Preview dock resizer not found');
		expect(resizer.props('isResizingEnabled')).toBe(true);

		resizer.vm.$emit('resizestart');
		await nextTick();
		expect(dockOf(wrapper).classes()).not.toContain('aiDockAnimated');

		resizer.vm.$emit('resizeend');
		await nextTick();
		expect(dockOf(wrapper).classes()).toContain('aiDockAnimated');
	});
});
