import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, nextTick, reactive, ref } from 'vue';
import type { InstanceAiAttachment } from '@n8n/api-types';
import { USER_TYPED_MESSAGE, type InstanceAiPrefillType } from '../prefills';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { TELEMETRY_EVENT } from '@n8n/telemetry'; // Experiment cleanup (124_workflow_previews_above_assistant)
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { fireEvent, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import {
	ASSISTANT_AGENT_ACCEPTED_MIME_TYPES,
	consumePendingAssistantAgentMessage,
	knownAssistantThreadRuntime,
} from '../assistantAgent/assistantAgentThreads';
import InstanceAiEmptyView from '../InstanceAiEmptyView.vue';
import { useInstanceAiStore, type ThreadRuntime } from '../instanceAi.store';
import { useAssistantCreditsStore } from '../assistantCredits.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAgentListStore } from '@/features/agents/agentList.store';
import { usePostHog } from '@/app/stores/posthog.store';
import {
	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT,
	// EOF Experiment cleanup
} from '@/app/constants/experiments';
import {
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_THREADS_VIEW,
	INSTANCE_AI_VIEW,
} from '@/features/ai/instanceAi/constants';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { defaultModuleSettings } from './createThreadComponentRenderer';
// Experiment cleanup (162_onboarding_builds_prompt)
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { ResponseError } from '@n8n/rest-api-client';
import { useUsersStore } from '@n8n/stores/users.store';
import * as availability from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { claimOnboardingBuild } from '@/features/ai/instanceAi/onboardingBuild';

vi.mock('@/features/ai/instanceAi/onboardingBuild', () => ({ claimOnboardingBuild: vi.fn() }));
const buildRoute = reactive({ hash: '', name: INSTANCE_AI_VIEW as string });
// EOF Experiment cleanup

const PERSONAL_PROJECT_ID = 'personal-project-id';
const proactiveAgentEnabled = ref(false);

// Reactive so the component's `watch(() => route.query[...])` fires on mutation,
// matching vue-router's real reactive `route.query` behavior.
const routeQuery = reactive({}) as Record<string, string | undefined>;

const {
	experimentMocks,
	promptSuggestionsV2,
	promptSuggestionsV2Component,
	personalizedPromptSuggestionsComponent,
	cloudPlanStoreMock,
	appSettingsStoreMock,
	agentsN8nChatVariant,
	replaceMock,
	pushMock,
	beforeResolveMock,
	showErrorMock,
	showMessageMock,
	telemetryTrack,
} = vi.hoisted(() => ({
	experimentMocks: {
		promptSuggestionsV2Enabled: { value: false },
		// Experiment cleanup (124_workflow_previews_above_assistant)
		workflowPreviewsAboveAssistantEnabled: { value: false },
		workflowPreviewsAboveAssistantVariant: { value: null as 'control' | 'variant' | null },
		// EOF Experiment cleanup
		// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		inspirationFromTaxonomyVariant: { value: undefined as string | undefined },
		inspirationFromTaxonomyTreatmentEnabled: { value: false },
		// EOF Experiment cleanup
		personalizedPromptVariant: { value: undefined as string | undefined },
		personalizedPromptFormat: { value: null as 'cards' | 'list' | null },
		personalizedPromptTreatmentEnabled: { value: false },
		personalizedPromptProfileOverride: {
			value: null as
				| null
				| { kind: 'fallback' }
				| { kind: 'segment'; role: string; useCase: string; segmentKey: string },
		},
		resolvePersonalizedPromptSuggestions: vi.fn(
			({ metadataLoadState, fallbackSuggestions, format, profileOverride }) => ({
				suggestions:
					metadataLoadState === 'loaded'
						? Array.from({ length: 4 }, (_, index) => ({
								id: `personalized-${index + 1}`,
								shortTitle: `Personalized prompt ${index + 1}`,
								description: `Personalized prompt description ${index + 1}`,
								builderPrompt: `Personalized builder prompt ${index + 1}`,
							}))
						: fallbackSuggestions,
				fallbackSuggestions,
				showSeeMore: metadataLoadState === 'loaded',
				telemetryPayload: {
					suggestion_catalog_version: 'v4-personalized',
					suggestion_format: format,
					suggestion_source: metadataLoadState === 'loaded' ? 'matrix' : 'v2_top_used_fallback',
					metadata_load_state: metadataLoadState,
					profile_override: profileOverride ? true : undefined,
				},
			}),
		),
	},
	cloudPlanStoreMock: {
		state: { initialized: false },
		currentUserCloudInfo: null as null | { information?: Record<string, string | string[]> },
	},
	appSettingsStoreMock: {
		isAgentsEnabled: false,
		isCloudDeployment: false,
		settings: { releaseChannel: 'stable' },
		// The input menu reads it to decide whether to show skills.
		isModuleActive: (_name: string) => false,
	},
	agentsN8nChatVariant: { value: undefined as string | undefined },
	promptSuggestionsV2: Array.from({ length: 12 }, (_, index) => ({
		type: 'prompt',
		id: `v2-suggestion-${index + 1}`,
		icon: 'bot',
		labelKey: 'instanceAi.emptyState.suggestions.buildAgent.label',
		promptKey: 'instanceAi.emptyState.suggestions.buildAgent.prompt',
	})),
	promptSuggestionsV2Component: { name: 'InstanceAiPromptSuggestionsV2Stub' },
	personalizedPromptSuggestionsComponent: { name: 'InstanceAiPersonalizedPromptSuggestionsStub' },
	replaceMock: vi.fn(),
	pushMock: vi.fn(),
	beforeResolveMock: vi.fn<Router['beforeResolve']>(),
	showErrorMock: vi.fn(),
	showMessageMock: vi.fn(),
	telemetryTrack: vi.fn(),
}));

vi.mock('@/experiments/instanceAiProactiveAgent', () => ({
	useInstanceAiProactiveAgentExperiment: () => ({
		isFeatureEnabled: proactiveAgentEnabled,
	}),
	InstanceAiProactiveStarterMessage: {
		name: 'InstanceAiProactiveStarterMessageStub',
		template: '<div data-test-id="instance-ai-proactive-starter">starter</div>',
	},
}));

vi.mock('@/experiments/instanceAiPromptSuggestionsV2', () => ({
	useInstanceAiPromptSuggestionsV2Experiment: () => ({
		isFeatureEnabled: experimentMocks.promptSuggestionsV2Enabled,
	}),
	INSTANCE_AI_PROMPT_SUGGESTIONS_V2: promptSuggestionsV2,
	INSTANCE_AI_PROMPT_SUGGESTIONS_V2_VERSION: 'v2',
	InstanceAiPromptSuggestionsV2: promptSuggestionsV2Component,
}));

// Experiment cleanup (124_workflow_previews_above_assistant)
vi.mock('@/experiments/workflowPreviewsAboveAssistant', async () => {
	const { computed } = await import('vue');
	return {
		useWorkflowPreviewsAboveAssistantExperiment: () => ({
			isFeatureEnabled: computed(() => experimentMocks.workflowPreviewsAboveAssistantEnabled.value),
			variant: computed(() => experimentMocks.workflowPreviewsAboveAssistantVariant.value),
		}),
		WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_SUGGESTIONS_VERSION: 'v5-workflow-previews-above-assistant',
		WorkflowPreviewsAboveAssistant: {
			name: 'WorkflowPreviewsAboveAssistantStub',
			emits: ['preview-prompt', 'use-example'],
			template: `<div data-test-id="workflow-previews-above-assistant">
				<button
					data-test-id="workflow-preview-try-example"
					@mouseenter="$emit('preview-prompt', 'experiments.workflowPreviewsAboveAssistant.examples.scoreMyLeads.prompt')"
					@mouseleave="$emit('preview-prompt', null)"
					@click="$emit('use-example', {
						id: 'score-my-leads',
						promptKey: 'experiments.workflowPreviewsAboveAssistant.examples.scoreMyLeads.prompt',
					}, 1)"
				/>
			</div>`,
		},
	};
});
// EOF Experiment cleanup

vi.mock('@/experiments/instanceAiPersonalizedPromptSuggestions', () => ({
	useInstanceAiPersonalizedPromptSuggestionsExperiment: () => ({
		currentVariant: experimentMocks.personalizedPromptVariant,
		suggestionFormat: experimentMocks.personalizedPromptFormat,
		isTreatmentVariant: experimentMocks.personalizedPromptTreatmentEnabled,
	}),
	usePersonalizedPromptProfileOverride: () => experimentMocks.personalizedPromptProfileOverride,
	INSTANCE_AI_PERSONALIZED_PROMPT_SUGGESTIONS_VERSION: 'v4-personalized',
	InstanceAiPersonalizedPromptSuggestions: personalizedPromptSuggestionsComponent,
	getTopUsedV2FallbackSuggestions: () => [
		{
			id: 'whatsapp-support-agent',
			shortTitle: 'WhatsApp support agent',
			description: 'WhatsApp support agent prompt',
			builderPrompt: 'WhatsApp support agent prompt',
		},
		{
			id: 'process-invoices',
			shortTitle: 'Process invoices',
			description: 'Process invoices prompt',
			builderPrompt: 'Process invoices prompt',
		},
		{
			id: 'schedule-social-posts',
			shortTitle: 'Schedule social posts',
			description: 'Schedule social posts prompt',
			builderPrompt: 'Schedule social posts prompt',
		},
		{
			id: 'qualify-inbound-leads',
			shortTitle: 'Qualify inbound leads',
			description: 'Qualify inbound leads prompt',
			builderPrompt: 'Qualify inbound leads prompt',
		},
	],
	resolvePersonalizedPromptSuggestions: experimentMocks.resolvePersonalizedPromptSuggestions,
}));

// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
vi.mock('@/experiments/instanceAiInspirationFromTaxonomy', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useInstanceAiInspirationFromTaxonomyExperiment: () => ({
		currentVariant: experimentMocks.inspirationFromTaxonomyVariant,
		isTreatmentVariant: experimentMocks.inspirationFromTaxonomyTreatmentEnabled,
		isRowsVariant: computed(
			() => experimentMocks.inspirationFromTaxonomyVariant.value === 'variant',
		),
	}),
}));
// EOF Experiment cleanup

vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({ goToUpgrade: vi.fn() }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: showMessageMock }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: telemetryTrack }),
}));

vi.mock('@n8n/stores/cloudPlan.store', () => ({
	useCloudPlanStore: () => cloudPlanStoreMock,
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => appSettingsStoreMock,
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		pushRef: 'test-push-ref',
		// Experiment cleanup (162_onboarding_builds_prompt)
		instanceId: 'test-instance',
		restApiContext: { baseUrl: '/rest', pushRef: 'test-push-ref' },
		// EOF Experiment cleanup
	}),
}));

vi.mock('@/features/agents/composables/useAgentsN8nChatFlag', () => ({
	// Wrapped in `computed`: the component's template reads this composable's return
	// value directly, relying on Vue's template ref auto-unwrap — a plain `{ value }`
	// object would always be truthy there.
	useAgentsN8nChatVariant: () => ({
		isVariantA: computed(() => agentsN8nChatVariant.value === 'variant-a'),
	}),
	// Pulled in transitively through `InstanceAiViewHeader` -> `InstanceAiThreadList`.
	useAgentsN8nChatFlag: () => computed(() => agentsN8nChatVariant.value !== undefined),
}));

vi.mock('@/features/agents/n8nChatPage/components/N8nChatAgentSection.vue', () => ({
	default: {
		name: 'N8nChatAgentSectionStub',
		emits: ['empty'],
		// The button stands in for the section finishing its load with no agents (or failing).
		template:
			'<div data-test-id="n8n-chat-agent-section-stub"><button data-test-id="n8n-chat-agent-section-stub-empty" @click="$emit(\'empty\')" /></div>',
	},
}));

vi.mock('uuid', async (importOriginal) => ({
	// Experiment cleanup (162_onboarding_builds_prompt)
	...(await importOriginal<typeof import('uuid')>()),
	// EOF Experiment cleanup
	v4: () => 'thread-placeholder',
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => ({
		query: routeQuery,
		params: {},
		// Experiment cleanup (162_onboarding_builds_prompt)
		get name() {
			return buildRoute.name;
		},
		get hash() {
			return buildRoute.hash;
		},
		get fullPath() {
			return `/assistant${buildRoute.hash}`;
		},
		// EOF Experiment cleanup
	}),
	useRouter: () => ({ push: pushMock, replace: replaceMock, beforeResolve: beforeResolveMock }),
}));

const InstanceAiInputStub = defineComponent({
	name: 'InstanceAiInputStub',
	props: {
		suggestions: { type: Array, required: false },
		suggestionsComponent: { type: [Object, Function], required: false },
		suggestionsComponentProps: { type: Object, required: false },
		suggestionCatalogVersion: { type: String, required: false },
		suggestionTelemetryPayload: { type: Object, required: false },
		placeholderKey: { type: String, required: false },
		previewPromptKey: { type: String, required: false }, // Experiment cleanup (124_workflow_previews_above_assistant)
		isStreaming: { type: Boolean, required: false },
		isSubmitting: { type: Boolean, required: false },
		isWorkflowBuilderAvailable: { type: Boolean, required: false },
		contextualSuggestion: { type: String, required: false, default: null },
		isOutOfCredits: { type: Boolean, required: false },
		acceptedMimeTypes: { type: String, required: false },
	},
	emits: ['submit'],
	setup(props, { emit, expose, slots }) {
		const i18n = useI18n();
		const currentText = ref('');
		// Mirrors the real composer: whatever pre-filled the box is reported on submit.
		const activePrefill = ref<{
			text: string;
			prefillType: InstanceAiPrefillType;
			prefillId?: string;
		} | null>(null);
		// Staged by the "attach" test button below; mirrors the real composer's
		// encoded file attachments.
		const stagedFileAttachments = ref<InstanceAiAttachment[]>([]);
		const submit = (message: string) => {
			const prefill = activePrefill.value;
			// Mirrors the real composer: the restore callback is always provided, and
			// it puts the pre-fill back with the text so a retry stays attributed.
			const restoreDraft = () => {
				if (currentText.value.trim()) return false;
				currentText.value = message;
				activePrefill.value = prefill;
				return true;
			};
			emit(
				'submit',
				message,
				stagedFileAttachments.value.length ? [...stagedFileAttachments.value] : undefined,
				restoreDraft,
				prefill
					? {
							kind: 'prefill',
							prefillType: prefill.prefillType,
							...(prefill.prefillId ? { prefillId: prefill.prefillId } : {}),
							promptModified: message !== prefill.text.trim(),
						}
					: USER_TYPED_MESSAGE,
			);
			currentText.value = '';
			activePrefill.value = null;
			stagedFileAttachments.value = [];
		};
		expose({
			focus: vi.fn(),
			setTextIfEmpty: (text: string) => {
				if (!currentText.value.trim()) currentText.value = text;
			},
			setText: (text: string) => {
				currentText.value = text;
			},
			setPrefill: (prefill: { text: string; prefillType: InstanceAiPrefillType }) => {
				currentText.value = prefill.text;
				activePrefill.value = { ...prefill };
			},
			insertSuggestion: async (payload: {
				promptKey: BaseTextKey;
				suggestionId: string;
				prefillType: InstanceAiPrefillType;
			}) => {
				const prompt = i18n.baseText(payload.promptKey);
				currentText.value = prompt;
				activePrefill.value = {
					text: prompt,
					prefillType: payload.prefillType,
					prefillId: payload.suggestionId,
				};
			},
		});
		return () =>
			h('div', { 'data-test-id': 'instance-ai-input-stub' }, [
				h('span', { 'data-test-id': 'instance-ai-input-text' }, currentText.value),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestions' },
					props.suggestions === undefined ? 'unset' : String(props.suggestions.length),
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestions-component' },
					props.suggestionsComponent === undefined ? 'unset' : 'set',
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestions-component-name' },
					props.suggestionsComponent &&
						typeof props.suggestionsComponent === 'object' &&
						('name' in props.suggestionsComponent || '__name' in props.suggestionsComponent)
						? String(
								(props.suggestionsComponent as { name?: string; __name?: string }).name ??
									(props.suggestionsComponent as { __name?: string }).__name,
							)
						: 'unset',
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestion-catalog-version' },
					props.suggestionCatalogVersion ?? 'unset',
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestions-component-props' },
					props.suggestionsComponentProps === undefined
						? 'unset'
						: JSON.stringify(props.suggestionsComponentProps),
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-suggestion-telemetry-payload' },
					props.suggestionTelemetryPayload === undefined
						? 'unset'
						: JSON.stringify(props.suggestionTelemetryPayload),
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-placeholder-key' },
					props.placeholderKey ?? 'unset',
				),
				// Experiment cleanup (124_workflow_previews_above_assistant)
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-preview-prompt-key' },
					props.previewPromptKey ?? 'unset',
				),
				// EOF Experiment cleanup
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-availability' },
					props.isWorkflowBuilderAvailable === false ? 'unavailable' : 'available',
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-out-of-credits' },
					String(Boolean(props.isOutOfCredits)),
				),
				h(
					'span',
					{ 'data-test-id': 'instance-ai-input-accepted-mime-types' },
					props.acceptedMimeTypes ?? 'unset',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-submit',
						onClick: () => submit(currentText.value || 'hello'),
					},
					'submit',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-submit-empty',
						onClick: () => submit(''),
					},
					'submit empty',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-attach-file',
						onClick: () =>
							stagedFileAttachments.value.push({
								type: 'file',
								data: btoa('file content'),
								mimeType: 'text/plain',
								fileName: 'context.txt',
							}),
					},
					'attach',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-attach-unsupported-file',
						onClick: () =>
							stagedFileAttachments.value.push({
								type: 'file',
								data: btoa('zip content'),
								mimeType: 'application/zip',
								fileName: 'archive.zip',
							}),
					},
					'attach unsupported',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-attach-image',
						onClick: () =>
							stagedFileAttachments.value.push({
								type: 'file',
								data: btoa('image content'),
								mimeType: 'image/png',
								fileName: 'screenshot.png',
							}),
					},
					'attach image',
				),
				h(
					'button',
					{
						'data-test-id': 'instance-ai-input-stub-attach-workflow',
						onClick: () =>
							stagedFileAttachments.value.push({
								type: 'workflow',
								id: 'workflow-1',
								name: 'My workflow',
							}),
					},
					'attach workflow',
				),
				...(slots.footer?.() ?? []),
			]);
	},
});

const InstanceAiFreeNudgeStub = defineComponent({
	name: 'InstanceAiFreeNudgeStub',
	props: {
		eligible: { type: Boolean, required: true },
	},
	setup(props) {
		return () =>
			h('div', {
				'data-test-id': 'instance-ai-free-nudge-stub',
				'data-eligible': String(props.eligible),
			});
	},
});

const renderView = createComponentRenderer(InstanceAiEmptyView, {
	global: {
		stubs: {
			InstanceAiInput: InstanceAiInputStub,
			InstanceAiFreeNudge: InstanceAiFreeNudgeStub,
		},
	},
});

function enableAssistantAgentThreads() {
	useSettingsStore().moduleSettings = {
		'instance-ai': { ...defaultModuleSettings, assistantAgentEnabled: true },
	};
}

describe('InstanceAiEmptyView', () => {
	let store: ReturnType<typeof mockedStore<typeof useInstanceAiStore>>;
	let creditsStore: ReturnType<typeof mockedStore<typeof useAssistantCreditsStore>>;
	let thread: ThreadRuntime;

	beforeEach(() => {
		// Experiment cleanup (162_onboarding_builds_prompt)
		buildRoute.hash = '';
		buildRoute.name = INSTANCE_AI_VIEW;
		// EOF Experiment cleanup
		for (const key of Object.keys(routeQuery)) delete routeQuery[key];
		agentsN8nChatVariant.value = undefined;
		vi.stubGlobal('localStorage', {
			getItem: vi.fn(),
			setItem: vi.fn(),
			removeItem: vi.fn(),
			clear: vi.fn(),
		});

		const pinia = createTestingPinia();
		setActivePinia(pinia);

		useSettingsStore().moduleSettings = {
			'instance-ai': { ...defaultModuleSettings },
		};
		store = mockedStore(useInstanceAiStore);
		creditsStore = mockedStore(useAssistantCreditsStore);
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.personalProject = { id: PERSONAL_PROJECT_ID } as Project;
		projectsStore.isTeamProjectFeatureEnabled = true;
		thread = {
			id: 'thread-placeholder',
			isStreaming: false,
			isSubmitting: false,
			isAwaitingConfirmation: false,
			amendContext: null,
			contextualSuggestion: null,
			sendMessage: vi.fn().mockResolvedValue(true),
		} as unknown as ThreadRuntime;
		store.getOrCreateRuntime.mockReturnValue(thread);
		store.deleteThread.mockResolvedValue(true);
		creditsStore.creditsQuota = 100;
		creditsStore.isLowCredits = false;
		proactiveAgentEnabled.value = false;
		experimentMocks.promptSuggestionsV2Enabled.value = false;
		// Experiment cleanup (124_workflow_previews_above_assistant)
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = false;
		experimentMocks.workflowPreviewsAboveAssistantVariant.value = null;
		// EOF Experiment cleanup
		// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		experimentMocks.inspirationFromTaxonomyVariant.value = undefined;
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = false;
		// EOF Experiment cleanup
		experimentMocks.personalizedPromptVariant.value = undefined;
		experimentMocks.personalizedPromptFormat.value = null;
		experimentMocks.personalizedPromptTreatmentEnabled.value = false;
		experimentMocks.personalizedPromptProfileOverride.value = null;
		experimentMocks.resolvePersonalizedPromptSuggestions.mockClear();
		telemetryTrack.mockClear();
		cloudPlanStoreMock.state.initialized = false;
		cloudPlanStoreMock.currentUserCloudInfo = null;
		appSettingsStoreMock.isAgentsEnabled = false;
		appSettingsStoreMock.isCloudDeployment = false;
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
		vi.unstubAllGlobals();
	});

	// Experiment cleanup (162_onboarding_builds_prompt)
	describe('Cloud onboarding draft', () => {
		const id = '20000000-0000-4000-8000-000000000000';
		const prompt = 'When a lead emails me, add a row to Google Sheets.';
		const draftClaim = { intent: 'draft', prompt } as const;
		const buildClaim = { intent: 'build', prompt } as const;
		const loadedEvent = TELEMETRY_EVENT.INSTANCE_AI.USER_LOADED_ONBOARDING_PROMPT_IN_ASSISTANT;
		const acceptedEvent = TELEMETRY_EVENT.INSTANCE_AI.ASSISTANT_ACCEPTED_ONBOARDING_PROMPT;
		const exposureEvent = TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED;
		const treatment = { variant: 'variant', '$feature/162_onboarding_builds_prompt': 'variant' };
		const eventPayloads = (
			event: typeof loadedEvent | typeof acceptedEvent | typeof exposureEvent,
		) => telemetryTrack.mock.calls.filter(([name]) => name === event).map(([, payload]) => payload);
		const restContext = { baseUrl: '/rest', pushRef: 'test-push-ref' };
		type CloudClaim = Awaited<ReturnType<typeof claimOnboardingBuild>>;
		const renderDraft = () => renderView({ global: { stubs: { InstanceAiInput: false } } });
		function deferPersonalProject() {
			const projects = mockedStore(useProjectsStore);
			const project = createDeferredPromise<Project>();
			projects.personalProject = null;
			projects.getPersonalProject.mockImplementationOnce(async () => {
				projects.personalProject = await project.promise;
			});
			return project;
		}

		beforeEach(() => {
			buildRoute.hash = `#onboardingBuild=${id}`;
			appSettingsStoreMock.isCloudDeployment = true;
			const users = mockedStore(useUsersStore);
			users.currentUserId = 'owner';
			users.isInstanceOwner = true;
			vi.mocked(claimOnboardingBuild).mockResolvedValue(draftClaim);
			vi.spyOn(availability, 'useInstanceAiReady').mockReturnValue(computed(() => true));
		});

		afterEach(() => vi.mocked(availability.useInstanceAiReady).mockRestore());

		it.each([
			{ variant: 'control', label: 'Score my leads' },
			{ variant: 'variant', label: 'Research sales leads' },
		])(
			'counts $variant exposure only when the owner clears the onboarding draft',
			async ({ variant, label }) => {
				vi.mocked(usePostHog().getVariant).mockReturnValue(variant);
				const view = renderDraft();
				expect(view.getByRole('status')).toBeVisible();
				expect(eventPayloads(exposureEvent)).toHaveLength(0);
				expect(telemetryTrack).not.toHaveBeenCalledWith(
					'Instance AI prompt suggestions shown',
					expect.anything(),
				);

				await flushPromises();
				const input = view.getByRole('textbox');
				expect(input).toHaveValue(prompt);
				expect(view.queryByRole('button', { name: label })).toBeNull();
				expect(eventPayloads(exposureEvent)).toHaveLength(0);

				await userEvent.clear(input);
				expect(view.getByRole('button', { name: label })).toBeVisible();
				expect(eventPayloads(exposureEvent)).toHaveLength(1);
			},
		);

		it('keeps the composer hidden until the draft is ready to edit', async () => {
			const claim = createDeferredPromise<CloudClaim>();
			vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
			const view = renderDraft();
			expect(view.getByRole('status')).toHaveTextContent('Loading n8n Assistant…');
			const input = view.getByRole('textbox', { hidden: true });
			expect(input).not.toBeVisible();
			await userEvent.keyboard('x');

			claim.resolve(draftClaim);
			await flushPromises();
			expect(view.queryByRole('status')).not.toBeInTheDocument();
			expect(input).toBeVisible();
			expect(input).toHaveValue(prompt);
			expect(input).toHaveFocus();
		});

		it('lets the owner send their own message when the project loads after the timeout', async () => {
			vi.useFakeTimers();
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const project = deferPersonalProject();
			const view = renderDraft();
			await vi.advanceTimersByTimeAsync(5000);
			expect(view.getByRole('textbox')).toBeVisible();
			expect(view.getByRole('button', { name: 'Retry' })).toBeVisible();
			await user.type(view.getByRole('textbox'), 'My own task');

			project.resolve({ id: PERSONAL_PROJECT_ID } as Project);
			await flushPromises();
			expect(claimOnboardingBuild).not.toHaveBeenCalled();
			await user.click(view.getByTestId('instance-ai-send-button'));
			await flushPromises();
			expect(thread.sendMessage).toHaveBeenCalledExactlyOnceWith('My own task', expect.anything());
		});

		it('shares the five-second limit across project and claim, then retries as a draft', async () => {
			vi.useFakeTimers();
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const project = deferPersonalProject();
			const claim = createDeferredPromise<CloudClaim>();
			vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
			const view = renderDraft();
			await vi.advanceTimersByTimeAsync(4000);
			project.resolve({ id: PERSONAL_PROJECT_ID } as Project);
			await vi.advanceTimersByTimeAsync(999);
			expect(view.getByRole('status')).toHaveTextContent('Loading n8n Assistant…');
			await vi.advanceTimersByTimeAsync(1);
			expect(view.getByRole('textbox')).toHaveValue('');

			await user.click(view.getByRole('button', { name: 'Retry' }));
			await flushPromises();
			expect(vi.mocked(claimOnboardingBuild).mock.calls).toEqual([
				[restContext, id, true],
				[restContext, id, false],
			]);
			expect(view.getByRole('textbox')).toHaveValue(prompt);
			expect(view.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

			claim.resolve(buildClaim);
			await flushPromises();
			expect(eventPayloads(loadedEvent)).toEqual([{ ...treatment, onboarding_action: 'edit' }]);
			expect(thread.sendMessage).not.toHaveBeenCalled();
		});

		it.each(['', 'My new task'])(
			'ignores a late build after the timeout when the composer contains "%s"',
			async (text) => {
				vi.useFakeTimers();
				const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
				const claim = createDeferredPromise<CloudClaim>();
				vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
				const view = renderDraft();
				await vi.advanceTimersByTimeAsync(5000);
				if (text) {
					await user.type(view.getByRole('textbox'), text);
				} else {
					const notice = within(view.getByTestId('onboarding-prompt-notice'));
					await user.click(notice.getByRole('button', { name: 'Dismiss' }));
				}
				expect(view.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

				claim.resolve(buildClaim);
				await flushPromises();
				expect(view.getByRole('textbox')).toHaveValue(text);
				expect(eventPayloads(loadedEvent)).toEqual([]);
				expect(thread.sendMessage).not.toHaveBeenCalled();
			},
		);

		it('restores the draft if thread creation times out before the send', async () => {
			vi.useFakeTimers();
			const creation = createDeferredPromise<undefined>();
			store.syncThread.mockReturnValueOnce(creation.promise);
			vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
			const view = renderDraft();
			await vi.advanceTimersByTimeAsync(5000);
			expect(view.getByRole('textbox')).toHaveValue(prompt);
			expect(view.getByTestId('instance-ai-send-button')).toBeEnabled();

			creation.resolve(undefined);
			await flushPromises();
			expect(store.deleteThread).toHaveBeenCalledWith('thread-placeholder', { silent: true });
			expect(thread.sendMessage).not.toHaveBeenCalled();
		});

		it('offers chat history instead of retry while a send is pending and counts a late acceptance', async () => {
			vi.useFakeTimers();
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const admission = createDeferredPromise<boolean>();
			vi.mocked(thread.sendMessage).mockReturnValueOnce(admission.promise);
			vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
			const view = renderDraft();
			await vi.advanceTimersByTimeAsync(5000);
			expect(view.getByRole('textbox')).toHaveValue('');
			expect(view.getByRole('button', { name: 'Open chat history' })).toBeVisible();
			expect(view.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
			await user.type(view.getByRole('textbox'), 'A different task');
			expect(view.getByTestId('instance-ai-send-button')).toBeEnabled();
			expect(eventPayloads(acceptedEvent)).toEqual([]);

			admission.resolve(true);
			await flushPromises();
			expect(eventPayloads(acceptedEvent)).toEqual([
				{
					...treatment,
					onboarding_action: 'build',
					submission_mode: 'auto',
					prompt_change: 'unchanged',
				},
			]);
			expect(replaceMock).not.toHaveBeenCalled();
			expect(view.getByRole('textbox')).toHaveValue('A different task');
			await user.click(view.getByRole('button', { name: 'Open chat history' }));
			expect(replaceMock).toHaveBeenCalledWith({ name: INSTANCE_AI_THREADS_VIEW });
			expect(thread.sendMessage).toHaveBeenCalledOnce();
		});

		it('reopens the same unsent draft on reload', async () => {
			const first = renderDraft();
			await flushPromises();
			expect(first.getByRole('textbox')).toHaveValue(prompt);
			first.unmount();

			const reopened = renderDraft();
			await flushPromises();
			expect(reopened.getByRole('textbox')).toHaveValue(prompt);
			expect(vi.mocked(claimOnboardingBuild).mock.calls).toEqual([
				[restContext, id, true],
				[restContext, id, true],
			]);
			expect(thread.sendMessage).not.toHaveBeenCalled();
		});

		it('submits an authorized build and opens its thread without a click', async () => {
			vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
			const admission = createDeferredPromise<boolean>();
			vi.mocked(thread.sendMessage).mockReturnValueOnce(admission.promise);
			vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
			const first = renderDraft();
			await flushPromises();
			expect(first.getByRole('status')).toHaveTextContent('Loading n8n Assistant…');
			expect(first.getByRole('textbox', { hidden: true })).not.toBeVisible();
			expect(eventPayloads(exposureEvent)).toHaveLength(0);
			expect(eventPayloads(loadedEvent)).toEqual([{ ...treatment, onboarding_action: 'build' }]);
			expect(eventPayloads(acceptedEvent)).toEqual([]);
			expect(thread.sendMessage).toHaveBeenCalledExactlyOnceWith(
				prompt,
				expect.objectContaining({
					authorship: {
						kind: 'prefill',
						prefillType: 'cloud_onboarding_build',
						promptModified: false,
					},
				}),
			);
			replaceMock.mockImplementationOnce(() => first.unmount());
			admission.resolve(true);
			await flushPromises();
			expect(eventPayloads(exposureEvent)).toHaveLength(0);
			expect(eventPayloads(acceptedEvent)).toEqual([
				{
					...treatment,
					onboarding_action: 'build',
					submission_mode: 'auto',
					prompt_change: 'unchanged',
				},
			]);
			expect(replaceMock).toHaveBeenCalledWith({
				name: INSTANCE_AI_THREAD_VIEW,
				params: { threadId: 'thread-placeholder' },
			});

			vi.mocked(claimOnboardingBuild).mockResolvedValueOnce({ intent: 'already-claimed' });
			const reopened = renderDraft();
			await flushPromises();
			expect(reopened.getByRole('textbox')).toHaveValue('');
			expect(eventPayloads(loadedEvent)).toHaveLength(1);
			expect(eventPayloads(acceptedEvent)).toHaveLength(1);
			expect(thread.sendMessage).toHaveBeenCalledOnce();
			expect(store.syncThread).toHaveBeenCalledOnce();
			expect(replaceMock).toHaveBeenLastCalledWith(expect.objectContaining({ hash: '' }));
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'This build link has already been opened' }),
			);
		});

		it('still submits the build and opens its thread when onboarding telemetry throws', async () => {
			vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
			await telemetryTrack.withImplementation(
				(event) => {
					if (event === loadedEvent || event === acceptedEvent)
						throw new Error('Transport unavailable');
				},
				async () => {
					renderDraft();
					await flushPromises();
					expect(eventPayloads(loadedEvent)).toHaveLength(1);
					expect(eventPayloads(acceptedEvent)).toHaveLength(1);
					expect(thread.sendMessage).toHaveBeenCalledOnce();
					expect(replaceMock).toHaveBeenCalledWith(
						expect.objectContaining({ name: INSTANCE_AI_THREAD_VIEW }),
					);
				},
			);
		});

		it.each(['no credits', 'incomplete setup', 'unavailable builder'])(
			'requests a reloadable draft when %s prevents automatic sending',
			async (reason) => {
				const settings = reactive({
					...defaultModuleSettings,
					workflowBuilderAvailable: reason !== 'unavailable builder',
				});
				useSettingsStore().moduleSettings = { 'instance-ai': settings };
				if (reason === 'no credits') creditsStore.isOutOfCredits = true;
				if (reason === 'incomplete setup')
					vi.mocked(availability.useInstanceAiReady).mockReturnValue(computed(() => false));
				const view = renderDraft();
				await flushPromises();
				expect(claimOnboardingBuild).toHaveBeenCalledExactlyOnceWith(restContext, id, false);
				expect(view.getByRole('textbox')).toHaveValue(prompt);
				view.unmount();

				creditsStore.isOutOfCredits = false;
				vi.mocked(availability.useInstanceAiReady).mockReturnValue(computed(() => true));
				settings.workflowBuilderAvailable = true;
				const reopened = renderDraft();
				await flushPromises();
				expect(claimOnboardingBuild).toHaveBeenLastCalledWith(restContext, id, true);
				expect(reopened.getByRole('textbox')).toHaveValue(prompt);
				expect(thread.sendMessage).not.toHaveBeenCalled();
				expect(store.syncThread).not.toHaveBeenCalled();
			},
		);

		it('keeps the text if the owner runs out of credits while an automatic claim is pending', async () => {
			const claim = createDeferredPromise<CloudClaim>();
			vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
			const view = renderDraft();
			await flushPromises();
			expect(claimOnboardingBuild).toHaveBeenCalledExactlyOnceWith(restContext, id, true);
			creditsStore.isOutOfCredits = true;
			claim.resolve(buildClaim);
			await flushPromises();
			expect(view.getByRole('textbox')).toHaveValue(prompt);
			expect(thread.sendMessage).not.toHaveBeenCalled();
			expect(store.syncThread).not.toHaveBeenCalled();
		});

		it.each(['page', 'owner'])(
			'skips sending when the %s changes while the build thread is being created',
			async (changed) => {
				const creation = createDeferredPromise<undefined>();
				store.syncThread.mockReturnValueOnce(creation.promise);
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				const view = renderDraft();
				await flushPromises();
				expect(store.syncThread).toHaveBeenCalledOnce();

				if (changed === 'owner') mockedStore(useUsersStore).currentUserId = 'another-owner';
				else view.unmount();
				creation.resolve(undefined);
				await flushPromises();
				expect(thread.sendMessage).not.toHaveBeenCalled();
				expect(replaceMock).not.toHaveBeenCalled();
				if (changed === 'owner') expect(store.deleteThread).not.toHaveBeenCalled();
			},
		);

		it.each(['page', 'owner'])(
			'keeps the destination and attributes a late acceptance to the original owner only (%s changed)',
			async (changed) => {
				const admission = createDeferredPromise<boolean>();
				vi.mocked(thread.sendMessage).mockReturnValueOnce(admission.promise);
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				const view = renderDraft();
				await flushPromises();
				expect(thread.sendMessage).toHaveBeenCalledOnce();

				view.unmount();
				if (changed === 'owner') mockedStore(useUsersStore).currentUserId = 'next-owner';
				admission.resolve(true);
				await flushPromises();
				expect(eventPayloads(acceptedEvent)).toHaveLength(changed === 'owner' ? 0 : 1);
				expect(replaceMock).not.toHaveBeenCalled();
				expect(showMessageMock).not.toHaveBeenCalled();
			},
		);

		it.each(['before', 'after'])(
			'restores the draft when the server refuses the send %s the timeout and deletion succeeds',
			async (timing) => {
				vi.useFakeTimers();
				const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
				const admission = createDeferredPromise<boolean>();
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				vi.mocked(thread.sendMessage).mockReturnValueOnce(admission.promise);
				const view = renderDraft();
				await vi.advanceTimersByTimeAsync(timing === 'after' ? 5000 : 100);
				if (timing === 'after') {
					expect(view.getByRole('button', { name: 'Open chat history' })).toBeVisible();
				}

				admission.resolve(false);
				await flushPromises();
				expect(view.getByRole('textbox')).toHaveValue(prompt);
				expect(view.queryByRole('button', { name: 'Open chat history' })).not.toBeInTheDocument();
				expect(thread.sendMessage).toHaveBeenCalledOnce();
				expect(store.deleteThread).toHaveBeenCalledWith('thread-placeholder', { silent: true });
				expect(replaceMock).not.toHaveBeenCalled();
				expect(eventPayloads(acceptedEvent)).toEqual([]);

				await user.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				expect(thread.sendMessage).toHaveBeenCalledTimes(2);
				expect(eventPayloads(acceptedEvent)).toEqual([
					{
						...treatment,
						onboarding_action: 'build',
						submission_mode: 'manual',
						prompt_change: 'unchanged',
					},
				]);
			},
		);

		it.each(['typing', 'sending and clearing another draft', 'changing projects'])(
			'keeps the composer intact when deletion finishes after %s',
			async (action) => {
				vi.useFakeTimers();
				const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
				const deletion = createDeferredPromise<boolean>();
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				vi.mocked(thread.sendMessage).mockResolvedValue(false);
				store.deleteThread.mockReturnValueOnce(deletion.promise);
				const view = renderDraft();
				await vi.advanceTimersByTimeAsync(5000);
				expect(view.getByRole('button', { name: 'Open chat history' })).toBeVisible();

				const input = view.getByRole('textbox');
				if (action === 'changing projects') {
					routeQuery.projectId = 'team-project';
					await flushPromises();
				} else {
					await user.type(input, 'My new task');
					if (action === 'sending and clearing another draft') {
						await user.click(view.getByTestId('instance-ai-send-button'));
						await flushPromises();
						expect(thread.sendMessage).toHaveBeenLastCalledWith('My new task', expect.anything());
						await user.clear(input);
					}
				}

				deletion.resolve(true);
				await flushPromises();
				expect(input).toHaveValue(action === 'typing' ? 'My new task' : '');
				expect(view.queryByRole('button', { name: 'Open chat history' })).not.toBeInTheDocument();
			},
		);

		it.each(['send threw', 'thread deletion failed'])(
			'directs the owner to chat history when the send is uncertain (%s)',
			async (outcome) => {
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				if (outcome === 'send threw') {
					vi.mocked(thread.sendMessage).mockRejectedValueOnce(new Error('Connection closed'));
				} else {
					vi.mocked(thread.sendMessage).mockResolvedValueOnce(false);
					store.deleteThread.mockResolvedValueOnce(false);
				}
				const view = renderDraft();
				await flushPromises();
				expect(thread.sendMessage).toHaveBeenCalledOnce();
				expect(view.getByRole('textbox')).toHaveValue('');
				expect(showMessageMock).toHaveBeenCalledWith(
					expect.objectContaining({
						message: expect.stringContaining('Check your chat history'),
						duration: 0,
					}),
				);
				expect(replaceMock).not.toHaveBeenCalled();
			},
		);

		it.each(['cancelled', 'rejected'])(
			'keeps an accepted build out of the composer when navigation is %s',
			async (failure) => {
				const error = new Error('Could not open the thread');
				if (failure === 'rejected') replaceMock.mockRejectedValueOnce(error);
				else replaceMock.mockResolvedValueOnce(error);
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				const view = renderDraft();
				await flushPromises();
				expect(thread.sendMessage).toHaveBeenCalledOnce();
				expect(view.getByRole('textbox')).toHaveValue('');
				expect(showMessageMock).toHaveBeenCalledWith(
					expect.objectContaining({
						title: 'Your message was sent',
						message: 'Open chat history to continue the conversation.',
						duration: 0,
					}),
				);
			},
		);

		it.each([false, true])(
			'sends the draft only when the owner clicks Send (edited: %s)',
			async (edited) => {
				vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
				const view = renderDraft();
				await flushPromises();
				const input = view.getByRole('textbox');
				expect(input).toHaveValue(prompt);
				expect(eventPayloads(loadedEvent)).toEqual([{ ...treatment, onboarding_action: 'edit' }]);
				expect(eventPayloads(acceptedEvent)).toEqual([]);
				expect(mockedStore(useProjectsStore).getPersonalProject).not.toHaveBeenCalled();
				expect(store.syncThread).not.toHaveBeenCalled();
				expect(thread.sendMessage).not.toHaveBeenCalled();

				const message = edited ? `${prompt} Only include qualified leads.` : prompt;
				if (edited) await fireEvent.update(input, message);
				await fireEvent.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				expect(eventPayloads(exposureEvent)).toHaveLength(0);
				expect(thread.sendMessage).toHaveBeenCalledExactlyOnceWith(
					message,
					expect.objectContaining({
						authorship: {
							kind: 'prefill',
							prefillType: 'cloud_onboarding_build',
							promptModified: edited,
						},
					}),
				);
				expect(eventPayloads(acceptedEvent)).toEqual([
					{
						...treatment,
						onboarding_action: 'edit',
						submission_mode: 'manual',
						prompt_change: edited ? 'edited' : 'unchanged',
					},
				]);
			},
		);

		it.each(['clear then type', 'select all then paste'])(
			'attributes the replacement prompt after %s',
			async (method) => {
				const view = renderDraft();
				await flushPromises();
				const input = view.getByRole('textbox') as HTMLTextAreaElement;
				const replacement = 'Notify me when a support ticket opens.';
				if (method === 'clear then type') {
					await fireEvent.update(input, '');
				} else {
					input.select();
					await fireEvent(
						input,
						new InputEvent('beforeinput', {
							bubbles: true,
							inputType: 'insertFromPaste',
							data: replacement,
						}),
					);
				}
				await fireEvent.update(input, replacement);
				await fireEvent.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				expect(eventPayloads(acceptedEvent)).toEqual([
					{
						...treatment,
						onboarding_action: 'edit',
						submission_mode: 'manual',
						prompt_change: 'replaced',
					},
				]);
			},
		);

		describe('Assistant agent history', () => {
			let router: Router;
			const edited = `${prompt} Only include qualified leads.`;

			async function sendEditedDraft() {
				const view = renderDraft();
				const draft = await view.findByText(prompt);
				draft.textContent = edited;
				await fireEvent.input(draft);
				await fireEvent.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				return view;
			}

			beforeEach(async () => {
				enableAssistantAgentThreads();
				// The rich composer measures the caret when it restores focus.
				vi.mocked(Range.prototype.getBoundingClientRect).mockReturnValue(new DOMRect());
				router = createRouter({
					history: createMemoryHistory(),
					routes: [
						{ path: '/home/workflows', component: {} },
						{ path: '/assistant', name: INSTANCE_AI_VIEW, component: {} },
						{ path: '/assistant/:threadId', name: INSTANCE_AI_THREAD_VIEW, component: {} },
					],
				});
				await router.push('/home/workflows');
				await router.push(`/assistant${buildRoute.hash}`);
				beforeResolveMock.mockImplementation(router.beforeResolve);
				pushMock.mockImplementation(router.push);
				replaceMock.mockImplementation(router.replace);
			});

			afterEach(() => {
				beforeResolveMock.mockReset();
				pushMock.mockReset();
				replaceMock.mockReset();
				vi.mocked(Range.prototype.getBoundingClientRect).mockReset();
			});

			it('skips the sent draft when the owner goes back from the thread', async () => {
				await sendEditedDraft();
				expect(router.currentRoute.value.name).toBe(INSTANCE_AI_THREAD_VIEW);
				expect(consumePendingAssistantAgentMessage('thread-placeholder')?.text).toBe(edited);

				router.back();
				await flushPromises();
				expect(router.currentRoute.value.fullPath).toBe('/home/workflows');
			});

			it('recognizes a full paste in the rich composer before the thread accepts it', async () => {
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce({
					...draftClaim,
					prompt: prompt + '\nUse the sales spreadsheet.',
				});
				const view = renderDraft();
				const paragraph = await view.findByText(prompt);
				const editor = paragraph.closest<HTMLElement>('[contenteditable="true"]');
				if (!editor) throw new Error('Missing rich composer');
				editor.focus();
				const selection = document.getSelection();
				const range = document.createRange();
				range.selectNodeContents(editor);
				selection?.removeAllRanges();
				selection?.addRange(range);
				await fireEvent(document, new Event('selectionchange'));
				const replacement = 'Send a weekly summary to Slack.';
				await fireEvent.paste(editor, {
					clipboardData: { files: [], items: [], getData: () => replacement },
				});
				expect(editor).toHaveTextContent(replacement);
				await fireEvent.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				const pending = consumePendingAssistantAgentMessage('thread-placeholder');
				expect(pending?.text).toBe(replacement);
				expect(eventPayloads(acceptedEvent)).toEqual([]);
				const onboarding = pending?.onboardingPrompt;
				if (!pending || !onboarding) throw new Error('Missing onboarding prompt');
				onboarding.tracking.onAccepted(pending.text, onboarding.mode)();
				expect(eventPayloads(acceptedEvent)).toEqual([
					{
						...treatment,
						onboarding_action: 'edit',
						submission_mode: 'manual',
						prompt_change: 'replaced',
					},
				]);
			});

			async function startBuildWithPendingNavigation() {
				vi.useFakeTimers();
				const navigation = createDeferredPromise<void>();
				router.beforeEach((to) =>
					to.name === INSTANCE_AI_THREAD_VIEW ? navigation.promise : undefined,
				);
				vi.mocked(claimOnboardingBuild).mockResolvedValueOnce(buildClaim);
				const view = renderDraft();
				await flushPromises();
				expect(pushMock).toHaveBeenCalledOnce();
				return { view, navigation };
			}

			it('hands the build to the Assistant agent once when navigation takes eight seconds', async () => {
				const { view, navigation } = await startBuildWithPendingNavigation();
				expect(view.getByRole('status')).toHaveTextContent('Loading n8n Assistant…');
				expect(view.queryByRole('button', { name: 'Edit prompt instead' })).toBeNull();

				await vi.advanceTimersByTimeAsync(8000);
				expect(view.getByTestId('chat-input-composer')).not.toBeVisible();
				navigation.resolve();
				await flushPromises();
				expect(router.currentRoute.value.name).toBe(INSTANCE_AI_THREAD_VIEW);
				buildRoute.name = INSTANCE_AI_THREAD_VIEW;
				await vi.advanceTimersByTimeAsync(8000);
				expect(view.queryByText(prompt)).toBeNull();
				expect(consumePendingAssistantAgentMessage('thread-placeholder')).toMatchObject({
					text: prompt,
					onboardingPrompt: { mode: 'auto' },
					authorship: { kind: 'prefill', prefillType: 'cloud_onboarding_build' },
				});
				expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
				expect(thread.sendMessage).not.toHaveBeenCalled();

				router.back();
				await flushPromises();
				expect(router.currentRoute.value.fullPath).toBe('/home/workflows');
			});

			it.each(['owner', 'project'])(
				'discards the pending build and stays out of its thread when the %s changes',
				async (changed) => {
					const { view, navigation } = await startBuildWithPendingNavigation();
					await vi.advanceTimersByTimeAsync(5000);
					if (changed === 'owner') mockedStore(useUsersStore).currentUserId = 'another-owner';
					else routeQuery.projectId = 'team-project';
					await flushPromises();
					expect(view.queryByRole('button', { name: 'Edit prompt instead' })).toBeNull();

					navigation.resolve();
					await flushPromises();
					expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
					expect(router.currentRoute.value.fullPath).toBe(`/assistant#onboardingBuild=${id}`);
					expect(view.queryByText(prompt)).toBeNull();
				},
			);

			it('keeps a newer navigation when the owner changes during a build', async () => {
				const { navigation } = await startBuildWithPendingNavigation();
				const leaving = router.push('/assistant/another-thread');
				await flushPromises();
				mockedStore(useUsersStore).currentUserId = 'another-owner';
				navigation.resolve();
				await leaving;
				await flushPromises();

				expect(router.currentRoute.value.fullPath).toBe('/assistant/another-thread');
				expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
			});

			it.each(['edit', 'timeout'])(
				'restores the draft and cancels the pending navigation on %s',
				async (action) => {
					const { view, navigation } = await startBuildWithPendingNavigation();
					await vi.advanceTimersByTimeAsync(5000);
					const edit = view.getByRole('button', { name: 'Edit prompt instead' });
					if (action === 'edit') {
						const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
						await user.click(edit);
					} else {
						await vi.advanceTimersByTimeAsync(9999);
						expect(edit).toBeVisible();
						await vi.advanceTimersByTimeAsync(1);
					}
					expect(view.getByText(prompt)).toBeVisible();
					expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();

					navigation.resolve();
					await flushPromises();
					expect(router.currentRoute.value.fullPath).toBe(`/assistant#onboardingBuild=${id}`);
					expect(view.getByText(prompt)).toBeVisible();
					expect(pushMock).toHaveBeenCalledOnce();
					expect(thread.sendMessage).not.toHaveBeenCalled();
				},
			);

			it('keeps the owner’s first message when a build arrives during navigation', async () => {
				const claim = createDeferredPromise<CloudClaim>();
				vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
				const navigation = createDeferredPromise<void>();
				router.beforeEach(() => navigation.promise);
				const view = renderDraft();
				await flushPromises();

				const paragraph = view
					.getByTestId('chat-input-composer')
					.querySelector('[contenteditable="true"] p');
				if (!paragraph) throw new Error('Missing Assistant composer');
				const manual = 'Summarize my task list';
				paragraph.textContent = manual;
				await fireEvent.input(paragraph);
				await fireEvent.click(view.getByTestId('instance-ai-send-button'));
				await flushPromises();
				expect(pushMock).toHaveBeenCalledOnce();
				claim.resolve(buildClaim);
				await flushPromises();
				navigation.resolve();
				await flushPromises();
				expect(pushMock).toHaveBeenCalledOnce();
				expect(router.currentRoute.value.name).toBe(INSTANCE_AI_THREAD_VIEW);
				expect(consumePendingAssistantAgentMessage('thread-placeholder')?.text).toBe(manual);
			});

			it('preserves the new URL without showing an error when a draft expires after navigation', async () => {
				const claim = createDeferredPromise<CloudClaim>();
				vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
				const view = renderDraft();
				await flushPromises();
				expect(claimOnboardingBuild).toHaveBeenCalledOnce();

				const destination = '/assistant/another-thread#message-1';
				await router.push(destination);
				view.unmount();
				claim.reject(new ResponseError('Handoff expired', { httpStatusCode: 404 }));
				await flushPromises();

				expect(showMessageMock).not.toHaveBeenCalled();
				expect(router.currentRoute.value.fullPath).toBe(destination);
			});

			it('keeps the edits and reloadable draft link when the navigation is aborted', async () => {
				router.beforeEach((to) => to.name !== INSTANCE_AI_THREAD_VIEW);
				const view = await sendEditedDraft();
				expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
				expect(await view.findByText(edited)).toBeVisible();
				expect(router.currentRoute.value.fullPath).toBe(`/assistant#onboardingBuild=${id}`);

				view.unmount();
				const reopened = renderDraft();
				expect(await reopened.findByText(prompt)).toBeVisible();
			});
		});

		it('waits for the personal project before claiming a draft and sends in that project', async () => {
			const project = deferPersonalProject();
			const view = renderDraft();
			await flushPromises();
			expect(claimOnboardingBuild).not.toHaveBeenCalled();

			project.resolve({ id: PERSONAL_PROJECT_ID } as Project);
			await flushPromises();
			expect(view.getByRole('textbox')).toHaveValue(prompt);
			await fireEvent.click(view.getByTestId('instance-ai-send-button'));
			await flushPromises();
			expect(store.syncThread).toHaveBeenCalledWith(
				'thread-placeholder',
				PERSONAL_PROJECT_ID,
				expect.anything(),
			);
			expect(thread.sendMessage).toHaveBeenCalledOnce();
		});

		it('keeps the draft link available for retry when the personal project is missing', async () => {
			const project = deferPersonalProject();
			const view = renderDraft();
			project.reject(new ResponseError('Missing project', { httpStatusCode: 404 }));
			await flushPromises();
			expect(claimOnboardingBuild).not.toHaveBeenCalled();
			expect(view.getByRole('textbox')).toHaveValue('');
			expect(replaceMock).not.toHaveBeenCalled();
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'Reload this page to try again.' }),
			);
		});

		it.each(['route', 'owner', 'project'])(
			'skips the claim when the %s changes while loading the personal project',
			async (changed) => {
				const project = deferPersonalProject();
				const view = renderDraft();
				if (changed === 'route') buildRoute.name = INSTANCE_AI_THREAD_VIEW;
				if (changed === 'owner') mockedStore(useUsersStore).currentUserId = 'another-owner';
				if (changed === 'project') routeQuery.projectId = 'team-project';
				project.resolve({ id: PERSONAL_PROJECT_ID } as Project);
				await flushPromises();
				expect(claimOnboardingBuild).not.toHaveBeenCalled();
				expect(view.getByRole('textbox')).toHaveValue('');
				expect(showMessageMock).not.toHaveBeenCalled();
			},
		);

		it('keeps the edited draft when the proactive flag arrives after the composer loads', async () => {
			const view = renderDraft();
			await flushPromises();
			expect(view.getByRole('textbox')).toHaveValue(prompt);
			const edited = 'Email me a summary instead.';
			await fireEvent.update(view.getByRole('textbox'), edited);

			proactiveAgentEnabled.value = true;
			await nextTick();

			expect(view.getByRole('textbox')).toHaveValue(edited);
			expect(thread.sendMessage).not.toHaveBeenCalled();

			routeQuery.projectId = 'next-project';
			await nextTick();
			expect(view.getByTestId('instance-ai-proactive-starter')).toBeVisible();
		});

		it.each([draftClaim, buildClaim])(
			'preserves a draft restored while the Cloud $intent is loading',
			async (result) => {
				const claim = createDeferredPromise<CloudClaim>();
				vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
				const view = renderDraft();
				const input = view.getByRole('textbox', { hidden: true });
				await fireEvent.update(input, 'My own draft');
				claim.resolve(result);
				await flushPromises();
				expect(input).toHaveValue('My own draft');
				expect(eventPayloads(loadedEvent)).toEqual([]);
				expect(thread.sendMessage).not.toHaveBeenCalled();
			},
		);

		it('retries a failed claim on reload', async () => {
			vi.mocked(usePostHog().getVariant).mockReturnValue('control');
			vi.mocked(claimOnboardingBuild).mockRejectedValueOnce(new Error('offline'));
			const first = renderDraft();
			expect(eventPayloads(exposureEvent)).toHaveLength(0);
			await flushPromises();
			expect(first.getByRole('button', { name: 'Score my leads' })).toBeVisible();
			expect(eventPayloads(exposureEvent)).toHaveLength(1);
			expect(first.queryByRole('status')).not.toBeInTheDocument();
			expect(first.getByRole('textbox')).toHaveValue('');
			expect(showMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
			first.unmount();
			const second = renderDraft();
			await flushPromises();
			expect(second.getByRole('textbox')).toHaveValue(prompt);
			expect(claimOnboardingBuild).toHaveBeenCalledTimes(2);
			expect(thread.sendMessage).not.toHaveBeenCalled();
		});

		it('clears the link and tells the owner how to reopen an expired draft', async () => {
			vi.mocked(claimOnboardingBuild).mockRejectedValueOnce(
				new ResponseError('Handoff expired', { httpStatusCode: 404 }),
			);
			const view = renderDraft();
			await flushPromises();
			expect(replaceMock).toHaveBeenCalledWith(expect.objectContaining({ hash: '' }));
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ message: 'Open your prompt again from Cloud setup.' }),
			);
			expect(view.getByRole('textbox')).toHaveValue('');
		});

		it.each(['route', 'owner'])(
			'discards the response if the %s changes during the claim',
			async (changed) => {
				vi.useFakeTimers();
				const claim = createDeferredPromise<CloudClaim>();
				vi.mocked(claimOnboardingBuild).mockReturnValueOnce(claim.promise);
				const view = renderDraft();
				await flushPromises();
				expect(claimOnboardingBuild).toHaveBeenCalledOnce();
				if (changed === 'route') buildRoute.name = INSTANCE_AI_THREAD_VIEW;
				else mockedStore(useUsersStore).currentUserId = 'another-owner';
				await nextTick();
				expect(view.getByRole('textbox')).toBeVisible();
				await vi.advanceTimersByTimeAsync(5000);
				expect(view.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();

				claim.resolve(buildClaim);
				await flushPromises();
				expect(view.getByRole('textbox')).toHaveValue('');
				expect(view.getByRole('textbox')).not.toHaveFocus();
				expect(replaceMock).not.toHaveBeenCalled();
				expect(thread.sendMessage).not.toHaveBeenCalled();
			},
		);

		it('opens the onboarding draft when the link includes UTM parameters', async () => {
			routeQuery.utm_source = 'cloud';
			routeQuery.utm_campaign = 'onboarding';
			const view = renderDraft();
			await flushPromises();
			expect(view.getByRole('textbox')).toHaveValue(prompt);
		});

		it.each([
			['projectId', 'team-project'],
			['pendingAppId', 'a-different-app'],
			['source', 'onboarding'],
		])('skips the draft when the link includes %s alongside UTM parameters', async (key, value) => {
			routeQuery.utm_source = 'cloud';
			routeQuery[key] = value;
			renderView();
			await flushPromises();
			expect(claimOnboardingBuild).not.toHaveBeenCalled();
		});

		it.each(['self-hosted', 'member', 'arbitrary-prompt'])(
			'ignores an ineligible link: %s',
			async (context) => {
				if (context === 'self-hosted') appSettingsStoreMock.isCloudDeployment = false;
				if (context === 'member') mockedStore(useUsersStore).isInstanceOwner = false;
				if (context === 'arbitrary-prompt') buildRoute.hash = '#onboardingBuild=Build%20this';
				const view = renderView();
				await flushPromises();
				expect(view.getByTestId('instance-ai-input-stub')).toBeVisible();
				expect(claimOnboardingBuild).not.toHaveBeenCalled();
				expect(store.syncThread).not.toHaveBeenCalled();
			},
		);
	});
	// EOF Experiment cleanup

	it('resets the browser tab title left behind by the previous thread', () => {
		document.title = 'Previous thread - n8n';

		renderView();

		expect(document.title).toBe('n8n Assistant - n8n');
	});

	it('passes the fixed suggestions to the empty-state composer', () => {
		const { getByTestId, getByText } = renderView();
		expect(getByText('What do you want to automate?')).toBeVisible();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder',
		);
	});

	// Experiment cleanup (171_gateway_credits_adoption_nudges)
	describe.each([false, true])('Gateway credits prompts with agents enabled: %s', (enabled) => {
		it.each([
			{ flag: false, label: 'Score my leads' },
			{ flag: 'control', label: 'Score my leads' },
			{ flag: 'variant', label: 'Research sales leads' },
		])('shows the expected suggestions for flag $flag', async ({ flag, label }) => {
			vi.mocked(usePostHog().getVariant).mockReturnValue(flag);
			appSettingsStoreMock.isAgentsEnabled = enabled;
			mockedStore(useAgentListStore).totalCount = 0;
			const { findByRole } = renderView({
				global: { stubs: { InstanceAiInput: false } },
			});
			const button = await findByRole('button', { name: label });
			const event = TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED;
			expect(button).toBeVisible();
			if (!flag) {
				expect(telemetryTrack).not.toHaveBeenCalledWith(event, expect.anything());
				return;
			}
			const payload = { variant: flag, '$feature/171_gateway_credits_adoption_nudges': flag };
			expect(telemetryTrack).toHaveBeenCalledWith(event, {
				...payload,
				placement: 'assistant_starter_prompts',
			});
			await userEvent.click(button);
			expect(telemetryTrack).toHaveBeenCalledWith(
				'Instance AI prompt suggestion selected',
				expect.objectContaining(payload),
			);
		});
	});

	it('waits for the agent count before showing suggestions or recording exposure', async () => {
		vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
		appSettingsStoreMock.isAgentsEnabled = true;
		const agents = mockedStore(useAgentListStore);
		const pending = createDeferredPromise<void>();
		agents.fetchTotalCount.mockReturnValueOnce(pending.promise);
		const { getByTestId } = renderView();
		const suggestions = getByTestId('instance-ai-input-suggestions');
		expect(suggestions).toHaveTextContent('0');
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.anything(),
		);

		agents.totalCount = 0;
		pending.resolve();
		await flushPromises();
		expect(suggestions).toHaveTextContent('4');
	});

	it('counts exposure once when the prompts reappear', async () => {
		const flag = ref<string | boolean>('variant');
		vi.mocked(usePostHog().getVariant).mockImplementation(() => flag.value);
		const { getByTestId } = renderView();
		const catalog = getByTestId('instance-ai-input-suggestion-catalog-version');
		flag.value = false;
		await nextTick();
		expect(catalog).toHaveTextContent('v3-workflow-preview');
		flag.value = 'variant';
		await nextTick();
		expect(catalog).toHaveTextContent('v1-gateway-credits-starter-prompts');
		expect(telemetryTrack).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.objectContaining({ variant: 'variant' }),
		);
	});

	it('restarts the preview when focus moves to another suggestion with a shared step', async () => {
		vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
		const { getByRole, findByText, getByText } = renderView({
			global: { stubs: { InstanceAiInput: false } },
		});
		await userEvent.hover(getByRole('button', { name: 'Research sales leads' }));
		const firstSearch = await findByText('Brave Search');
		const social = getByRole('button', { name: 'Draft social posts' });
		social.focus();
		const image = await findByText('Image with Gemini');
		expect(firstSearch).not.toBeInTheDocument();
		expect(getByText('Brave Search')).toBeVisible();
		social.blur();
		await nextTick();
		expect(image).not.toBeInTheDocument();
	});

	it.each([1, undefined])('keeps the defaults when the agent count is %s', async (count) => {
		vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
		appSettingsStoreMock.isAgentsEnabled = true;
		const agents = mockedStore(useAgentListStore);
		if (count === undefined) agents.fetchTotalCount.mockRejectedValueOnce(new Error('Unavailable'));
		else agents.totalCount = count;
		const { getByTestId } = renderView();
		await flushPromises();
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.anything(),
		);
	});

	it('shows Gateway credits prompts only after the picker and agent list are empty', async () => {
		vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
		appSettingsStoreMock.isAgentsEnabled = true;
		agentsN8nChatVariant.value = 'variant-a';
		mockedStore(useAgentListStore).totalCount = 0;
		const { getByTestId } = renderView();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
		await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));
		await flushPromises();
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v1-gateway-credits-starter-prompts',
		);
	});

	it('keeps the v2 catalog without recording a Gateway credits exposure', () => {
		vi.mocked(usePostHog().getVariant).mockReturnValue('variant');
		experimentMocks.promptSuggestionsV2Enabled.value = true;
		const { getByTestId } = renderView();
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent('v2');
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.CREDENTIALS.GATEWAY_CREDITS_ADOPTION_NUDGE_EXPOSED,
			expect.anything(),
		);
	});
	// EOF Experiment cleanup

	it('uses the App empty state and creates a pending App thread on submit', async () => {
		const appId = '019a4012-272c-7313-91af-5c94a3d819a9';
		routeQuery.pendingAppId = appId;
		routeQuery.projectId = 'project-1';
		routeQuery.source = 'app_builder_page';
		store.syncThread.mockResolvedValue(undefined);
		store.updateThreadMetadata.mockResolvedValue(undefined);

		const { getByTestId, getByText, queryByTestId } = renderView();

		expect(getByText('Build an app with workflows, data tables and agents')).toBeVisible();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('5');
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'apps.assistant.empty.placeholder',
		);
		expect(queryByTestId('instance-ai-project-select')).not.toBeInTheDocument();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', 'project-1', {
			source: 'app_builder_page',
			origin: 'internal',
		});
		expect(store.updateThreadMetadata).toHaveBeenCalledWith('thread-placeholder', {
			instanceAiPendingAppTarget: { appId, projectId: 'project-1' },
		});
		expect(thread.sendMessage).toHaveBeenCalledWith('hello', expect.anything());
		expect(replaceMock).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-placeholder' },
		});
	});

	it('passes v2 copy, suggestions, component, and catalog version when prompt suggestions v2 is enabled', () => {
		experimentMocks.promptSuggestionsV2Enabled.value = true;

		const { getByTestId, getByText } = renderView();

		expect(getByText('What do you want to automate?')).toBeVisible();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('12');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent('v2');
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiPromptSuggestionsV2.input.placeholder',
		);
	});

	// Experiment cleanup (124_workflow_previews_above_assistant)
	it('scaffolds the workflow preview layout without composer suggestions when enabled', () => {
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;

		const { getByTestId } = renderView();

		expect(getByTestId('workflow-previews-above-assistant-slot')).toBeInTheDocument();
		expect(getByTestId('workflow-previews-above-assistant')).toBeInTheDocument();
		expect(getByTestId('instance-ai-empty-layout').className).toContain('workflowPreviewsLayout');
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v5-workflow-previews-above-assistant',
		);
	});

	it.each(['control', 'variant'] as const)(
		'reports the empty state view once with the %s variant of the workflow previews experiment',
		(variant) => {
			experimentMocks.workflowPreviewsAboveAssistantVariant.value = variant;
			experimentMocks.workflowPreviewsAboveAssistantEnabled.value = variant === 'variant';

			renderView();

			expect(telemetryTrack).toHaveBeenCalledTimes(1);
			expect(telemetryTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPOSED,
				{ variant, '$feature/124_workflow_previews_above_assistant': variant },
			);
		},
	);

	it('does not report the empty state view when the user is not in the workflow previews experiment', () => {
		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPOSED,
			expect.anything(),
		);
	});

	it.each([
		['proactive starter', () => (proactiveAgentEnabled.value = true)],
		['n8n Chat variant A', () => (agentsN8nChatVariant.value = 'variant-a')],
	])('does not report the empty state view when the %s replaces the layout', (_, arrange) => {
		experimentMocks.workflowPreviewsAboveAssistantVariant.value = 'control';
		arrange();

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.WORKFLOW_PREVIEWS_ABOVE_ASSISTANT_EXPOSED,
			expect.anything(),
		);
	});

	it('lets n8n Chat variant A replace the workflow previews with its agent section', () => {
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;
		agentsN8nChatVariant.value = 'variant-a';

		const { getByTestId, queryByTestId } = renderView();

		expect(queryByTestId('workflow-previews-above-assistant-slot')).not.toBeInTheDocument();
		expect(getByTestId('instance-ai-empty-layout').className).not.toContain(
			'workflowPreviewsLayout',
		);
		expect(getByTestId('n8n-chat-agent-section-stub')).toBeInTheDocument();
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder',
		);
	});

	it('shows the n8n Chat variant A agent picker without suggestions while it has agents or is loading', () => {
		agentsN8nChatVariant.value = 'variant-a';

		const { getByTestId } = renderView();

		expect(getByTestId('n8n-chat-agent-section-stub')).toBeInTheDocument();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');
	});

	it('swaps the n8n Chat variant A agent picker for the normal suggestions when it has no agents or fails to load', async () => {
		agentsN8nChatVariant.value = 'variant-a';

		const { getByTestId, queryByTestId } = renderView();
		await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));

		expect(queryByTestId('n8n-chat-agent-section-stub')).not.toBeInTheDocument();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder',
		);
	});

	it('previews the example prompt in the placeholder and puts it in the composer on click', async () => {
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;
		const promptKey = 'experiments.workflowPreviewsAboveAssistant.examples.scoreMyLeads.prompt';

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-preview-prompt-key')).toHaveTextContent('unset');

		await fireEvent.mouseEnter(getByTestId('workflow-preview-try-example'));
		expect(getByTestId('instance-ai-input-preview-prompt-key')).toHaveTextContent(promptKey);

		await fireEvent.mouseLeave(getByTestId('workflow-preview-try-example'));
		expect(getByTestId('instance-ai-input-preview-prompt-key')).toHaveTextContent('unset');

		await fireEvent.click(getByTestId('workflow-preview-try-example'));
		await nextTick();

		expect(getByTestId('instance-ai-input-text')).toHaveTextContent(
			'Build a workflow that triggers when a new lead is created in my CRM.',
		);
		expect(getByTestId('instance-ai-centered-input').className).toContain('promptInjected');
		expect(replaceMock).not.toHaveBeenCalled();

		await fireEvent.animationEnd(getByTestId('instance-ai-centered-input'));
		expect(getByTestId('instance-ai-centered-input').className).not.toContain('promptInjected');
	});

	it('attributes a submitted example to its suggestion entry', async () => {
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;
		store.syncThread.mockResolvedValue(undefined);

		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('workflow-preview-try-example'));
		await nextTick();
		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(thread.sendMessage).toHaveBeenCalledWith(
			expect.stringContaining(
				'Build a workflow that triggers when a new lead is created in my CRM.',
			),
			expect.objectContaining({
				authorship: {
					kind: 'prefill',
					prefillType: 'suggestion_catalog',
					prefillId: 'score-my-leads',
					promptModified: false,
				},
			}),
		);
	});
	// EOF Experiment cleanup

	it('passes personalized card suggestions when the v4 cards treatment resolves metadata', () => {
		experimentMocks.personalizedPromptVariant.value = 'variant-cards';
		experimentMocks.personalizedPromptFormat.value = 'cards';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: {
				what_team_are_you_on: 'Sales',
				what_do_you_automate_sales: 'Lead nurturing',
			},
		};

		const { getByTestId, getByText } = renderView();

		expect(getByText('What do you want to automate?')).toBeVisible();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v4-personalized',
		);
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiPersonalizedPromptSuggestions.input.placeholder',
		);
		expect(getByTestId('instance-ai-input-suggestions-component-props')).toHaveTextContent(
			'"format":"cards"',
		);
		expect(getByTestId('instance-ai-input-suggestions-component-props')).toHaveTextContent(
			'"showSeeMore":true',
		);
		expect(getByTestId('instance-ai-input-suggestion-telemetry-payload')).toHaveTextContent(
			'"suggestion_catalog_version":"v4-personalized"',
		);
		expect(getByTestId('instance-ai-input-suggestion-telemetry-payload')).toHaveTextContent(
			'"$feature/093_instance_ai_personalized_prompt_suggestions":"variant-cards"',
		);
	});

	it('uses a personalized profile override without waiting for cloud metadata', () => {
		experimentMocks.personalizedPromptVariant.value = 'variant-cards';
		experimentMocks.personalizedPromptFormat.value = 'cards';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		experimentMocks.personalizedPromptProfileOverride.value = {
			kind: 'segment',
			role: 'sales',
			useCase: 'lead-nurturing',
			segmentKey: 'sales:lead-nurturing',
		};
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = false;

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(experimentMocks.resolvePersonalizedPromptSuggestions).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: null,
				metadataLoadState: 'loaded',
				profileOverride: experimentMocks.personalizedPromptProfileOverride.value,
			}),
		);
		expect(getByTestId('instance-ai-input-suggestion-telemetry-payload')).toHaveTextContent(
			'"profile_override":true',
		);
	});

	it('does not pass a suggestion component while personalized metadata is pending', () => {
		experimentMocks.personalizedPromptVariant.value = 'variant-list';
		experimentMocks.personalizedPromptFormat.value = 'list';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = false;

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('0');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiPersonalizedPromptSuggestions.input.placeholder',
		);
	});

	it('passes fallback personalized suggestions after the metadata timeout', async () => {
		vi.useFakeTimers();
		experimentMocks.personalizedPromptVariant.value = 'variant-list';
		experimentMocks.personalizedPromptFormat.value = 'list';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = false;

		const { getByTestId } = renderView();

		await vi.advanceTimersByTimeAsync(2000);
		await flushPromises();

		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestions-component-props')).toHaveTextContent(
			'"format":"list"',
		);
		expect(getByTestId('instance-ai-input-suggestions-component-props')).toHaveTextContent(
			'"showSeeMore":false',
		);
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiPersonalizedPromptSuggestions.input.placeholder',
		);
		expect(getByTestId('instance-ai-input-suggestion-telemetry-payload')).toHaveTextContent(
			'"metadata_load_state":"timed_out"',
		);

		vi.useRealTimers();
	});

	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	it('shows taxonomy row suggestions and exposes the variant for a sales respondent', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Sales' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('6');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v7-taxonomy',
		);
		expect(getByTestId('instance-ai-input-suggestions-component-name')).toHaveTextContent(
			'TaxonomyPromptSuggestions',
		);
		expect(getByTestId('instance-ai-input-suggestion-telemetry-payload')).toHaveTextContent(
			'"suggestion_format":"rows"',
		);
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			{
				variant: 'variant',
				'$feature/142_aia_inspiration_from_taxonomy_v3': 'variant',
			},
		);
		expect(usePostHog().setExperimentEligible).toHaveBeenCalledWith(
			INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name,
			true,
		);
	});

	it('treats an unmapped taxonomy role as control and does not expose the treatment', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Engineering' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			expect.anything(),
		);
		expect(usePostHog().setExperimentEligible).not.toHaveBeenCalled();
	});

	it('excludes an IT respondent from the taxonomy suggestions and from exposure', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'IT' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			expect.anything(),
		);
		expect(usePostHog().setExperimentEligible).not.toHaveBeenCalled();
	});

	it('waits for taxonomy metadata before falling back to the control catalog', async () => {
		vi.useFakeTimers();
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = false;

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');

		await vi.advanceTimersByTimeAsync(2000);
		await flushPromises();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);

		vi.useRealTimers();
	});

	it('lets the taxonomy treatment win the empty state over the 093 treatment', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		experimentMocks.personalizedPromptVariant.value = 'variant-cards';
		experimentMocks.personalizedPromptFormat.value = 'cards';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Sales' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v7-taxonomy',
		);
		expect(experimentMocks.resolvePersonalizedPromptSuggestions).not.toHaveBeenCalled();
	});

	it('lets the 093 treatment win when the taxonomy treatment falls back to control', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
		experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
		experimentMocks.personalizedPromptVariant.value = 'variant-cards';
		experimentMocks.personalizedPromptFormat.value = 'cards';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Engineering' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v4-personalized',
		);
		expect(experimentMocks.resolvePersonalizedPromptSuggestions).toHaveBeenCalled();
	});
	// EOF Experiment cleanup

	it('passes workflow preview suggestions, component, and catalog version', () => {
		const { getByTestId, getByText } = renderView();

		expect(getByText('What do you want to automate?')).toBeVisible();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
			'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder',
		);
	});

	it('renders the proactive starter and moves suggestions out of the composer when enabled', () => {
		proactiveAgentEnabled.value = true;
		experimentMocks.promptSuggestionsV2Enabled.value = true;

		const { getByTestId, queryByTestId } = renderView();

		expect(getByTestId('instance-ai-proactive-starter')).toHaveTextContent('starter');
		expect(queryByTestId('instance-ai-empty-state')).not.toBeInTheDocument();
		expect(queryByTestId('instance-ai-free-nudge-stub')).not.toBeInTheDocument();
		expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent('unset');
		expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent('unset');
	});

	it('renders the default empty state for the control variant', () => {
		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-empty-state')).toBeInTheDocument();
		expect(getByTestId('instance-ai-free-nudge-stub')).toHaveAttribute('data-eligible', 'true');
		expect(getByTestId('instance-ai-free-nudge-stub').parentElement).toContainElement(
			getByTestId('instance-ai-input-stub'),
		);
	});

	it('keeps the free nudge ineligible until credits are loaded', async () => {
		creditsStore.creditsQuota = undefined;

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-free-nudge-stub')).toHaveAttribute('data-eligible', 'false');

		creditsStore.creditsQuota = 100;
		await flushPromises();

		expect(getByTestId('instance-ai-free-nudge-stub')).toHaveAttribute('data-eligible', 'true');
	});

	it('blocks the composer when credits are gone and does not let the banner be dismissed', () => {
		creditsStore.isOutOfCredits = true;
		creditsStore.isLowCredits = true;

		const { getByTestId, queryByTestId } = renderView();

		expect(getByTestId('instance-ai-input-out-of-credits')).toHaveTextContent('true');
		expect(getByTestId('credit-warning-banner')).toHaveTextContent(
			"You've run out of Assistant credits",
		);
		expect(queryByTestId('credit-banner-dismiss')).not.toBeInTheDocument();
	});

	it('keeps the free nudge mounted and reveals it after the credit warning is dismissed', async () => {
		creditsStore.isLowCredits = true;

		const { getByTestId } = renderView();
		const nudge = getByTestId('instance-ai-free-nudge-stub');

		expect(nudge).toHaveAttribute('data-eligible', 'false');

		await fireEvent.click(getByTestId('credit-banner-dismiss'));
		await flushPromises();

		expect(nudge).toHaveAttribute('data-eligible', 'true');
	});

	it('keeps the free nudge ineligible when credits run out after the warning was dismissed', async () => {
		creditsStore.isLowCredits = true;

		const { getByTestId, queryByTestId } = renderView();
		const nudge = getByTestId('instance-ai-free-nudge-stub');

		await fireEvent.click(getByTestId('credit-banner-dismiss'));
		await flushPromises();

		expect(nudge).toHaveAttribute('data-eligible', 'true');

		creditsStore.isOutOfCredits = true;
		await flushPromises();

		expect(nudge).toHaveAttribute('data-eligible', 'false');
		expect(getByTestId('credit-warning-banner')).toHaveTextContent(
			"You've run out of Assistant credits",
		);
		expect(queryByTestId('credit-banner-dismiss')).not.toBeInTheDocument();
	});

	it('tracks personalized prompt suggestions exposure for the control variant', () => {
		experimentMocks.personalizedPromptVariant.value = 'control';

		renderView();

		const exposureCalls = telemetryTrack.mock.calls.filter(
			([event]) => event === 'Instance AI personalized prompt suggestions exposed',
		);

		expect(exposureCalls).toHaveLength(1);
		expect(exposureCalls[0]).toEqual([
			'Instance AI personalized prompt suggestions exposed',
			{
				variant: 'control',
				'$feature/093_instance_ai_personalized_prompt_suggestions': 'control',
			},
		]);
	});

	it('tracks personalized prompt suggestions exposure for treatment variants', () => {
		experimentMocks.personalizedPromptVariant.value = 'variant-cards';
		experimentMocks.personalizedPromptFormat.value = 'cards';
		experimentMocks.personalizedPromptTreatmentEnabled.value = true;

		renderView();

		expect(telemetryTrack).toHaveBeenCalledWith(
			'Instance AI personalized prompt suggestions exposed',
			{
				variant: 'variant-cards',
				'$feature/093_instance_ai_personalized_prompt_suggestions': 'variant-cards',
			},
		);
	});

	it('does not track personalized prompt suggestions exposure when the proactive starter is active', () => {
		experimentMocks.personalizedPromptVariant.value = 'control';
		proactiveAgentEnabled.value = true;

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			'Instance AI personalized prompt suggestions exposed',
			expect.anything(),
		);
	});

	// Experiment cleanup (124_workflow_previews_above_assistant)
	it('does not track personalized prompt suggestions exposure when the workflow previews replace the suggestions', () => {
		experimentMocks.personalizedPromptVariant.value = 'control';
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			'Instance AI personalized prompt suggestions exposed',
			expect.anything(),
		);
	});
	// EOF Experiment cleanup

	// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
	it('keeps the default empty state for a sales-and-marketing control user and still records exposure', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'control';
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Sales' },
		};

		const { getByTestId } = renderView();

		expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
			'v3-workflow-preview',
		);
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			{
				variant: 'control',
				'$feature/142_aia_inspiration_from_taxonomy_v3': 'control',
			},
		);
		expect(usePostHog().setExperimentEligible).toHaveBeenCalledWith(
			INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name,
			true,
		);
	});

	it('does not track inspiration from taxonomy exposure for a control user without a mapped role', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'control';
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Engineering' },
		};

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			expect.anything(),
		);
		expect(usePostHog().setExperimentEligible).not.toHaveBeenCalled();
	});

	it.each([
		{
			name: 'the proactive starter',
			setup: () => {
				proactiveAgentEnabled.value = true;
			},
		},
	])(
		'does not track inspiration from taxonomy exposure when $name replaces the empty state',
		({ setup }) => {
			experimentMocks.inspirationFromTaxonomyVariant.value = 'control';
			appSettingsStoreMock.isCloudDeployment = true;
			cloudPlanStoreMock.state.initialized = true;
			cloudPlanStoreMock.currentUserCloudInfo = {
				information: { what_team_are_you_on: 'Sales' },
			};
			setup();

			renderView();

			expect(telemetryTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
				expect.anything(),
			);
		},
	);

	it('does not record taxonomy exposure when workflow previews replace the suggestion list', () => {
		experimentMocks.inspirationFromTaxonomyVariant.value = 'control';
		experimentMocks.workflowPreviewsAboveAssistantEnabled.value = true;
		appSettingsStoreMock.isCloudDeployment = true;
		cloudPlanStoreMock.state.initialized = true;
		cloudPlanStoreMock.currentUserCloudInfo = {
			information: { what_team_are_you_on: 'Sales' },
		};

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			expect.anything(),
		);
	});
	// EOF Experiment cleanup

	it('does not track personalized prompt suggestions exposure when workflow builder is unavailable', () => {
		experimentMocks.personalizedPromptVariant.value = 'control';
		useSettingsStore().moduleSettings = {
			'instance-ai': {
				...defaultModuleSettings,
				sandboxEnabled: false,
				workflowBuilderAvailable: false,
			},
		};

		renderView();

		expect(telemetryTrack).not.toHaveBeenCalledWith(
			'Instance AI personalized prompt suggestions exposed',
			expect.anything(),
		);
	});

	describe('Assistant agent threads', () => {
		beforeEach(enableAssistantAgentThreads);

		it('starts a legacy thread when the Assistant agent is disabled', async () => {
			useSettingsStore().moduleSettings = { 'instance-ai': { ...defaultModuleSettings } };
			const { getByTestId } = renderView();

			expect(getByTestId('instance-ai-input-accepted-mime-types')).toHaveTextContent('unset');
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			expect(store.syncThread).toHaveBeenCalled();
			expect(thread.sendMessage).toHaveBeenCalledWith('hello', expect.anything());
		});

		it('restricts the composer to the file types of the Assistant agent', () => {
			const { getByTestId } = renderView();

			expect(getByTestId('instance-ai-input-accepted-mime-types')).toHaveTextContent(
				ASSISTANT_AGENT_ACCEPTED_MIME_TYPES,
			);
		});

		it('opens a new Assistant agent thread with its first message, without a current Assistant thread', async () => {
			pushMock.mockResolvedValue(undefined);
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-attach-image'));
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			expect(pushMock).toHaveBeenCalledWith({
				name: INSTANCE_AI_THREAD_VIEW,
				params: { threadId: 'thread-placeholder' },
				replace: false, // Experiment cleanup (162_onboarding_builds_prompt)
			});
			expect(store.syncThread).not.toHaveBeenCalled();
			expect(thread.sendMessage).not.toHaveBeenCalled();
			expect(
				knownAssistantThreadRuntime('thread-placeholder', {
					assistantAgentEnabled: true,
					isAssistantThread: () => false,
				}),
			).toEqual({ kind: 'assistant-agent', projectId: PERSONAL_PROJECT_ID });
			expect(localStorage.setItem).toHaveBeenCalledWith(
				'n8n-assistant-agent-launch:thread-placeholder',
				JSON.stringify({ projectId: PERSONAL_PROJECT_ID }),
			);
			expect(telemetryTrack).toHaveBeenCalledWith(
				'User launched Instance AI thread',
				expect.objectContaining({
					thread_id: 'thread-placeholder',
					source: 'assistant_page',
					origin: 'internal',
					runtime: 'agents',
				}),
			);

			const pendingMessage = consumePendingAssistantAgentMessage('thread-placeholder');
			expect(pendingMessage?.text).toBe('hello');
			expect(pendingMessage?.files.map((file) => file.name)).toEqual(['screenshot.png']);
			expect(pendingMessage?.references).toEqual([]);
			expect(pendingMessage?.authorship).toEqual(USER_TYPED_MESSAGE);
		});

		it('starts the App creation on the Assistant agent with the pending App', async () => {
			const appId = '019a4012-272c-7313-91af-5c94a3d819a9';
			routeQuery.pendingAppId = appId;
			routeQuery.projectId = 'project-1';
			routeQuery.source = 'app_builder_page';
			pushMock.mockResolvedValue(undefined);
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			expect(store.syncThread).not.toHaveBeenCalled();
			expect(store.updateThreadMetadata).not.toHaveBeenCalled();
			expect(pushMock).toHaveBeenCalledWith({
				name: INSTANCE_AI_THREAD_VIEW,
				params: { threadId: 'thread-placeholder' },
				replace: false, // Experiment cleanup (162_onboarding_builds_prompt)
			});
			expect(localStorage.setItem).toHaveBeenCalledWith(
				'n8n-assistant-agent-launch:thread-placeholder',
				JSON.stringify({
					projectId: 'project-1',
					subject: { type: 'app', id: appId, projectId: 'project-1', pending: true },
				}),
			);
			expect(telemetryTrack).toHaveBeenCalledWith(
				'User launched Instance AI thread',
				expect.objectContaining({ source: 'app_builder_page', runtime: 'agents' }),
			);
			expect(consumePendingAssistantAgentMessage('thread-placeholder')?.text).toBe('hello');
		});

		it.each(['aborted', 'rejected'])(
			'drops the first message and restores the draft when navigation is %s',
			async (outcome) => {
				const error = new Error('Could not open the thread');
				if (outcome === 'rejected') pushMock.mockRejectedValueOnce(error);
				else pushMock.mockResolvedValueOnce(error);

				const { getByTestId } = renderView();
				await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
				await flushPromises();

				expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
				expect(localStorage.removeItem).toHaveBeenCalledWith(
					'n8n-assistant-agent-launch:thread-placeholder',
				);
				expect(getByTestId('instance-ai-input-text')).toHaveTextContent('hello');
			},
		);

		it('does not restore a message the thread already consumed when navigation rejects', async () => {
			pushMock.mockImplementationOnce(() => {
				consumePendingAssistantAgentMessage('thread-placeholder');
				return Promise.reject(new Error('Could not finish navigation'));
			});
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			expect(localStorage.removeItem).not.toHaveBeenCalledWith(
				'n8n-assistant-agent-launch:thread-placeholder',
			);
			expect(getByTestId('instance-ai-input-text')).toBeEmptyDOMElement();
		});

		it('keeps the draft when the message has only references', async () => {
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-attach-workflow'));
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit-empty'));
			await flushPromises();

			expect(pushMock).not.toHaveBeenCalled();
			expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
		});

		it('keeps the draft and reports the file when the message has only an unsupported file', async () => {
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-attach-unsupported-file'));
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit-empty'));
			await flushPromises();

			expect(pushMock).not.toHaveBeenCalled();
			expect(consumePendingAssistantAgentMessage('thread-placeholder')).toBeUndefined();
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'error', title: expect.stringContaining('archive.zip') }),
			);
		});

		it('sends the text without an unsupported file and reports the file', async () => {
			pushMock.mockResolvedValue(undefined);
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-attach-unsupported-file'));
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			expect(pushMock).toHaveBeenCalled();
			const pendingMessage = consumePendingAssistantAgentMessage('thread-placeholder');
			expect(pendingMessage?.text).toBe('hello');
			expect(pendingMessage?.files).toEqual([]);
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'error', title: expect.stringContaining('archive.zip') }),
			);
		});

		it('hands off a text file that parse-file reads', async () => {
			pushMock.mockResolvedValue(undefined);
			const { getByTestId } = renderView();

			await fireEvent.click(getByTestId('instance-ai-input-stub-attach-file'));
			await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
			await flushPromises();

			const pendingMessage = consumePendingAssistantAgentMessage('thread-placeholder');
			expect(pendingMessage?.files.map((file) => file.name)).toEqual(['context.txt']);
			expect(showMessageMock).not.toHaveBeenCalled();
		});
	});

	it('does not create a runtime before the first send', () => {
		renderView();
		expect(store.getOrCreateRuntime).not.toHaveBeenCalled();
	});

	it('navigates to the thread view and dispatches sendMessage when syncThread succeeds', async () => {
		store.syncThread.mockResolvedValue(undefined);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', PERSONAL_PROJECT_ID, {
			source: 'assistant_page',
			origin: 'internal',
		});
		expect(store.getOrCreateRuntime).toHaveBeenCalledWith(
			'thread-placeholder',
			PERSONAL_PROJECT_ID,
		);
		expect(thread.sendMessage).toHaveBeenCalledWith('hello', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: 'test-push-ref',
		});
		expect(replaceMock).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-placeholder' },
		});
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('keeps the submitted prompt in the composer while the thread is created', async () => {
		const sync = createDeferredPromise<undefined>();
		store.syncThread.mockReturnValue(sync.promise);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await nextTick();

		expect(getByTestId('instance-ai-input-text')).toHaveTextContent('hello');

		sync.resolve(undefined);
		await flushPromises();
	});

	it('keeps the submitted prompt in the composer until the send is accepted', async () => {
		store.syncThread.mockResolvedValue(undefined);
		const send = createDeferredPromise<boolean>();
		vi.mocked(thread.sendMessage).mockReturnValue(send.promise);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(thread.sendMessage).toHaveBeenCalled();
		expect(replaceMock).not.toHaveBeenCalled();
		expect(getByTestId('instance-ai-input-text')).toHaveTextContent('hello');

		send.resolve(true);
		await flushPromises();
		expect(replaceMock).toHaveBeenCalled();
	});

	it('stays on the empty view and restores the draft when the send is refused', async () => {
		store.syncThread.mockResolvedValue(undefined);
		vi.mocked(thread.sendMessage).mockResolvedValue(false);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();
		await nextTick();

		expect(thread.sendMessage).toHaveBeenCalledWith('hello', {
			authorship: USER_TYPED_MESSAGE,
			attachments: undefined,
			pushRef: 'test-push-ref',
		});
		// Navigating would drop the user into a blank thread, and the destination cannot be
		// handed the draft either: it reads localStorage once, synchronously, on mount.
		expect(replaceMock).not.toHaveBeenCalled();
		expect(getByTestId('instance-ai-input-text')).toHaveTextContent('hello');
		// syncThread already persisted the thread and sendMessage opened its SSE; leaving
		// them behind would strand a blank sidebar entry and an EventSource per attempt.
		// Silent: the refusal was already reported, so a second toast would only confuse.
		expect(store.deleteThread).toHaveBeenCalledWith('thread-placeholder', { silent: true });
		expect(store.disposeRuntime).not.toHaveBeenCalled();
	});

	// A refused delete returns before the store's own teardown, so the SSE would otherwise
	// stay open -- the exact leak this cleanup exists to prevent.
	it('still disposes the runtime when the cleanup delete is refused', async () => {
		store.syncThread.mockResolvedValue(undefined);
		vi.mocked(thread.sendMessage).mockResolvedValue(false);
		store.deleteThread.mockResolvedValue(false);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();
		await nextTick();

		expect(store.disposeRuntime).toHaveBeenCalledWith('thread-placeholder');
		// The draft still comes back: cleanup must never cost the user their message.
		expect(getByTestId('instance-ai-input-text')).toHaveTextContent('hello');
	});

	it('keeps the provisional thread when the send is accepted', async () => {
		store.syncThread.mockResolvedValue(undefined);
		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.deleteThread).not.toHaveBeenCalled();
	});

	it('attributes syncThread to ?source= from an unsaved-canvas hand-off', async () => {
		routeQuery.source = 'canvas_action_button';
		store.syncThread.mockResolvedValue(undefined);

		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', PERSONAL_PROJECT_ID, {
			source: 'canvas_action_button',
			origin: 'internal',
		});
	});

	it('falls back to assistant_page when ?source= is unknown', async () => {
		routeQuery.source = 'not-a-real-source';
		store.syncThread.mockResolvedValue(undefined);

		const { getByTestId } = renderView();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', PERSONAL_PROJECT_ID, {
			source: 'assistant_page',
			origin: 'internal',
		});
	});

	it('preselects the project from ?projectId= without starting a thread on mount', async () => {
		const redirectedProjectId = 'team-project-42';
		routeQuery.projectId = redirectedProjectId;
		store.syncThread.mockResolvedValue(undefined);

		const { getByTestId } = renderView();
		await flushPromises();

		expect(store.syncThread).not.toHaveBeenCalled();
		expect(thread.sendMessage).not.toHaveBeenCalled();
		expect(replaceMock).not.toHaveBeenCalled();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', redirectedProjectId, {
			source: 'assistant_page',
			origin: 'internal',
		});
	});

	it('falls back to the personal project when the ?projectId= query is cleared', async () => {
		const redirectedProjectId = 'team-project-42';
		routeQuery.projectId = redirectedProjectId;
		store.syncThread.mockResolvedValue(undefined);

		const { getByTestId } = renderView();
		await flushPromises();

		routeQuery.projectId = undefined;
		await flushPromises();

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).toHaveBeenCalledWith('thread-placeholder', PERSONAL_PROJECT_ID, {
			source: 'assistant_page',
			origin: 'internal',
		});
	});

	it('restores the submitted draft when syncThread rejects', async () => {
		store.syncThread.mockRejectedValue(new Error('persist failed'));
		const { getByRole, getByTestId } = renderView({
			global: { stubs: { InstanceAiInput: false } },
		});
		const textbox = getByRole('textbox');

		await fireEvent.update(textbox, 'Build me an invoice automation');
		await fireEvent.click(getByTestId('instance-ai-send-button'));
		await flushPromises();

		expect(textbox).toHaveValue('Build me an invoice automation');
		expect(showErrorMock).toHaveBeenCalled();
		expect(store.getOrCreateRuntime).not.toHaveBeenCalled();
		expect(thread.sendMessage).not.toHaveBeenCalled();
		expect(replaceMock).not.toHaveBeenCalled();
	});

	it.each([
		{ newText: '', expectedText: 'Build me an invoice automation' },
		{ newText: 'A new prompt', expectedText: 'A new prompt' },
	])(
		'keeps a pasted attachment and text $expectedText after failure',
		async ({ newText, expectedText }) => {
			const sync = Promise.withResolvers<void>();
			store.syncThread.mockReturnValue(sync.promise);
			const { getByRole, getByTestId } = renderView({
				global: { stubs: { InstanceAiInput: false } },
			});
			// Let the mention check end first, so that it does not end during the send.
			await flushPromises();
			const textbox = getByRole('textbox');

			await fireEvent.update(textbox, 'Build me an invoice automation');
			await fireEvent.click(getByTestId('instance-ai-send-button'));
			expect(textbox).toHaveValue('');

			await fireEvent.paste(textbox, {
				clipboardData: { files: [new File(['image'], 'context.png', { type: 'image/png' })] },
			});
			await fireEvent.update(textbox, newText);
			expect(getByRole('img', { name: 'context.png' })).toBeInTheDocument();

			sync.reject(new Error('persist failed'));
			await flushPromises();

			expect(textbox).toHaveValue(expectedText);
			expect(getByRole('img', { name: 'context.png' })).toBeInTheDocument();
			expect(replaceMock).not.toHaveBeenCalled();
		},
	);

	it('restores the submitted draft when no project is selected', async () => {
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.personalProject = null;
		const { getByRole, getByTestId } = renderView({
			global: { stubs: { InstanceAiInput: false } },
		});
		const textbox = getByRole('textbox');

		await fireEvent.update(textbox, 'Build me an invoice automation');
		await fireEvent.click(getByTestId('instance-ai-send-button'));
		await flushPromises();

		expect(store.syncThread).not.toHaveBeenCalled();
		expect(textbox).toHaveValue('Build me an invoice automation');
		expect(showErrorMock).toHaveBeenCalled();
	});

	it('shows an upfront unavailable state and does not start a thread when the builder is unavailable', async () => {
		useSettingsStore().moduleSettings = {
			'instance-ai': {
				...defaultModuleSettings,
				sandboxEnabled: false,
				workflowBuilderAvailable: false,
			},
		};
		const { getByTestId, getByText } = renderView();

		expect(getByTestId('instance-ai-workflow-builder-unavailable')).toBeVisible();
		expect(getByText('Workflow builder unavailable')).toBeVisible();
		expect(getByTestId('instance-ai-input-availability')).toHaveTextContent('unavailable');
		expect(getByTestId('instance-ai-free-nudge-stub')).toHaveAttribute('data-eligible', 'false');

		await fireEvent.click(getByTestId('instance-ai-input-stub-submit'));
		await flushPromises();

		expect(store.syncThread).not.toHaveBeenCalled();
		expect(store.getOrCreateRuntime).not.toHaveBeenCalled();
		expect(thread.sendMessage).not.toHaveBeenCalled();
		expect(replaceMock).not.toHaveBeenCalled();
	});

	describe('n8n Chat variant A', () => {
		it('renders the agent section with no suggestion chips and the default placeholder', () => {
			agentsN8nChatVariant.value = 'variant-a';

			const { getByTestId } = renderView();

			expect(getByTestId('n8n-chat-agent-section-stub')).toBeInTheDocument();
			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
			expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('unset');
			expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
				'experiments.instanceAiWorkflowPreviewSuggestions.input.placeholder',
			);
		});

		it('forces the default layout, even with the proactive starter experiment on', async () => {
			agentsN8nChatVariant.value = 'variant-a';
			proactiveAgentEnabled.value = true;

			const { getByTestId, queryByTestId } = renderView();

			expect(queryByTestId('instance-ai-proactive-starter')).not.toBeInTheDocument();
			expect(getByTestId('n8n-chat-agent-section-stub')).toBeInTheDocument();
			expect(getByTestId('instance-ai-empty-state')).toBeInTheDocument();

			await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));

			expect(queryByTestId('instance-ai-proactive-starter')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-empty-state')).toBeInTheDocument();
		});

		// Experiment cleanup (142_aia_inspiration_from_taxonomy_v3)
		it('gives the slot to the taxonomy rows once the agent picker has no agents', async () => {
			agentsN8nChatVariant.value = 'variant-a';
			experimentMocks.inspirationFromTaxonomyVariant.value = 'variant';
			experimentMocks.inspirationFromTaxonomyTreatmentEnabled.value = true;
			appSettingsStoreMock.isCloudDeployment = true;
			cloudPlanStoreMock.state.initialized = true;
			cloudPlanStoreMock.currentUserCloudInfo = {
				information: { what_team_are_you_on: 'Sales' },
			};

			const { getByTestId, queryByTestId } = renderView();

			expect(getByTestId('n8n-chat-agent-section-stub')).toBeInTheDocument();
			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
			expect(telemetryTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
				expect.anything(),
			);
			// The experiment exposure must wait too: the user has not seen the suggestions yet.
			expect(usePostHog().setExperimentEligible).not.toHaveBeenCalled();

			await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));

			expect(usePostHog().setExperimentEligible).toHaveBeenCalledExactlyOnceWith(
				INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name,
				true,
			);
			expect(queryByTestId('n8n-chat-agent-section-stub')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('6');
			expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
				'v7-taxonomy',
			);
			expect(getByTestId('instance-ai-input-suggestions-component-name')).toHaveTextContent(
				'TaxonomyPromptSuggestions',
			);
			expect(getByTestId('instance-ai-input-placeholder-key')).toHaveTextContent(
				'experiments.instanceAiPersonalizedPromptSuggestions.input.placeholder',
			);
			const exposureCalls = telemetryTrack.mock.calls.filter(
				([event]) => event === TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
			);
			expect(exposureCalls).toEqual([
				[
					TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
					{ variant: 'variant', '$feature/142_aia_inspiration_from_taxonomy_v3': 'variant' },
				],
			]);
		});

		it('records taxonomy control exposure once the agent picker has no agents', async () => {
			agentsN8nChatVariant.value = 'variant-a';
			experimentMocks.inspirationFromTaxonomyVariant.value = 'control';
			appSettingsStoreMock.isCloudDeployment = true;
			cloudPlanStoreMock.state.initialized = true;
			cloudPlanStoreMock.currentUserCloudInfo = {
				information: { what_team_are_you_on: 'Sales' },
			};

			const { getByTestId } = renderView();

			expect(telemetryTrack).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
				expect.anything(),
			);
			expect(usePostHog().setExperimentEligible).not.toHaveBeenCalled();

			await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));

			expect(usePostHog().setExperimentEligible).toHaveBeenCalledExactlyOnceWith(
				INSTANCE_AI_INSPIRATION_FROM_TAXONOMY_EXPERIMENT.name,
				true,
			);
			expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
				'v3-workflow-preview',
			);
			expect(telemetryTrack).toHaveBeenCalledWith(
				TELEMETRY_EVENT.INSTANCE_AI.INSPIRATION_FROM_TAXONOMY_EXPOSED,
				{ variant: 'control', '$feature/142_aia_inspiration_from_taxonomy_v3': 'control' },
			);
		});
		// EOF Experiment cleanup

		it('gives the slot to the personalized suggestions once the agent picker has no agents', async () => {
			agentsN8nChatVariant.value = 'variant-a';
			experimentMocks.personalizedPromptVariant.value = 'variant-cards';
			experimentMocks.personalizedPromptFormat.value = 'cards';
			experimentMocks.personalizedPromptTreatmentEnabled.value = true;
			appSettingsStoreMock.isCloudDeployment = true;
			cloudPlanStoreMock.state.initialized = true;
			cloudPlanStoreMock.currentUserCloudInfo = {
				information: {
					what_team_are_you_on: 'Sales',
					what_do_you_automate_sales: 'Lead nurturing',
				},
			};

			const { getByTestId } = renderView();

			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('unset');
			expect(telemetryTrack).not.toHaveBeenCalledWith(
				'Instance AI personalized prompt suggestions exposed',
				expect.anything(),
			);

			await fireEvent.click(getByTestId('n8n-chat-agent-section-stub-empty'));

			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
			expect(getByTestId('instance-ai-input-suggestion-catalog-version')).toHaveTextContent(
				'v4-personalized',
			);
			expect(telemetryTrack).toHaveBeenCalledWith(
				'Instance AI personalized prompt suggestions exposed',
				{
					variant: 'variant-cards',
					'$feature/093_instance_ai_personalized_prompt_suggestions': 'variant-cards',
				},
			);
		});

		it('does not render the agent section without a variant, leaving the default suggestions in place', () => {
			const { queryByTestId, getByTestId } = renderView();

			expect(queryByTestId('n8n-chat-agent-section-stub')).not.toBeInTheDocument();
			expect(getByTestId('instance-ai-input-suggestions')).toHaveTextContent('4');
			expect(getByTestId('instance-ai-input-suggestions-component')).toHaveTextContent('set');
		});
	});
});
