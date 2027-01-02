import { createTestingPinia } from '@pinia/testing';
import { useTypeAvailabilityPoliciesStore } from '@n8n/frontend-module-type-availability-policies';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAgentEvalsStore } from '../agentEvals.store';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type { AgentBuilderMainTab } from '../composables/useAgentBuilderMainTabs';
import type { AgentJsonConfig, AgentResource } from '../types';
import type { KnowledgeStorageSummary } from '@/features/shared/knowledge/knowledgeStorage';
import AgentTestButton from '../components/AgentTestButton.vue';

const track = vi.fn();
const triggerRedesignEnabled = vi.hoisted(() => ({ value: false }));
const capabilitiesSubSectionsEnabled = vi.hoisted(() => ({ value: false }));
// The Quality tab reads the comparison and gold case stores. These tests cover the column only.
vi.mock('../components/AgentQualitySection.vue', () => ({
	default: {
		name: 'AgentQualitySection',
		template: '<div />',
		props: ['projectId', 'agentId', 'agentName', 'config'],
	},
}));

vi.mock('../composables/useAgentCapabilitiesSubSectionsFlag', async () => {
	const { computed } = await import('vue');
	return {
		useAgentCapabilitiesSubSectionsFlag: () => computed(() => capabilitiesSubSectionsEnabled.value),
	};
});
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		isFeatureEnabled: () => triggerRedesignEnabled.value,
		isVariantEnabled: () => triggerRedesignEnabled.value,
	}),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ pushRef: 'session-xyz' }),
}));

const getAgentTasks = vi.hoisted(() => vi.fn());
vi.mock('../composables/useAgentApi', async (importOriginal) => ({
	...(await importOriginal<typeof import('../composables/useAgentApi')>()),
	getAgentTasks,
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string) =>
			({
				'agents.builder.memory.episodicMemory.label': 'Episodic Memory',
				'agents.builder.memory.episodicMemory.changeCredential': 'Change credential',
				'agents.builder.editorColumn.ariaLabel': 'Agent editor',
			})[key] ?? key,
	}),
	// The i18n singleton is used at module load by some transitively-imported utils.
	i18n: { baseText: (key: string) => key },
}));

vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return { ...actual, useRoute: () => ({ params: {} }) };
});

vi.mock('@n8n/design-system', async (importOriginal) => ({
	N8nItem: (await importOriginal<typeof import('@n8n/design-system')>()).N8nItem,
	N8nItemGroup: (await importOriginal<typeof import('@n8n/design-system')>()).N8nItemGroup,
	N8nActionDropdown: {
		template: '<div data-testid="stub-action-dropdown"><slot name="activator" /></div>',
		props: ['items', 'placement'],
	},
	N8nEmptyState: { template: '<div />', props: ['icon', 'description'] },
	N8nButton: {
		template:
			'<button :disabled="disabled" :data-variant="variant" :data-icon="icon" @click="$emit(\'click\', $event)">{{ label }}<slot /></button>',
		props: ['disabled', 'variant', 'icon', 'label'],
		emits: ['click'],
	},
	N8nButtonGroup: { template: '<div><slot /></div>' },
	N8nDialog: {
		template: '<div v-if="open"><slot /></div>',
		props: ['open'],
	},
	N8nDialogHeader: { template: '<div><slot /></div>' },
	N8nDialogBody: { template: '<div><slot /></div>' },
	N8nDialogTitle: { template: '<div><slot /></div>' },
	N8nIcon: { template: '<span />', props: ['icon', 'size'] },
	N8nIconButton: {
		template: '<button><slot /></button>',
		props: ['disabled', 'ariaLabel'],
	},
	N8nSegmentControl: { template: '<div />', props: ['modelValue', 'options'] },
	N8nScrollArea: { template: '<div><slot /></div>', props: ['maxHeight', 'type'] },
	N8nSwitch: {
		template: '<button data-test-id="agent-memory-toggle"></button>',
		props: ['modelValue', 'disabled'],
	},
	N8nText: { template: '<span><slot /></span>', props: ['tag', 'bold', 'size', 'color'] },
	N8nTabs: {
		name: 'N8nTabs',
		template:
			'<nav data-testid="agent-header-tabs"><button v-for="option in options" :key="option.value" :data-tab="option.value" @click="$emit(\'update:modelValue\', option.value)">{{ option.label }}</button></nav>',
		props: ['modelValue', 'options'],
		emits: ['update:modelValue'],
	},
	N8nToggle: {
		name: 'N8nToggle',
		template:
			'<button :disabled="disabled" :aria-label="label" :aria-pressed="modelValue" @click="$emit(\'click\', $event)" />',
		props: ['modelValue', 'variant', 'size', 'icon', 'label', 'disabled'],
		emits: ['click'],
	},
	N8nTooltip: {
		template:
			'<div data-testid="stub-tooltip" :data-disabled="disabled" :data-content="content"><slot /><slot name="content" /></div>',
		props: ['disabled', 'content'],
	},
}));

vi.mock('@n8n/design-system/legacy', () => ({
	N8nLoading: { template: '<div />', props: ['rows', 'variant'] },
	N8nOption: { template: '<div />', props: ['value', 'label', 'disabled'] },
	N8nSelect: { template: '<div><slot /></div>', props: ['modelValue', 'disabled', 'size'] },
}));

vi.mock('../components/AgentAdvancedPanel.vue', () => ({
	default: {
		name: 'AgentAdvancedPanel',
		template: '<div />',
		props: ['config', 'disabled', 'collapsible', 'projectId'],
	},
}));

vi.mock('../components/AgentCapabilitiesSection.vue', () => ({
	default: {
		name: 'AgentCapabilitiesSection',
		template: '<div />',
		props: ['tools', 'skills', 'sections', 'outdatedSkillIds', 'rowVariant'],
	},
}));

vi.mock('../components/AgentTriggersSection.vue', () => ({
	default: { name: 'AgentTriggersSection', props: ['validationIssues'], template: '<div />' },
}));

vi.mock('../components/AgentIdentityHeader.vue', () => ({
	default: { name: 'AgentIdentityHeader', template: '<div data-testid="agent-identity-header" />' },
}));

vi.mock('../components/AgentInfoPanel.vue', () => ({
	default: {
		name: 'AgentInfoPanel',
		template:
			'<div><div v-if="showModel !== false" data-testid="agent-model-panel" /><div v-if="showInstructions !== false" data-testid="agent-instructions-panel" /></div>',
		props: ['showModel', 'showInstructions'],
	},
}));

const variantC = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentsN8nChatVariantC', async (importOriginal) => ({
	...(await importOriginal<typeof import('../composables/useAgentsN8nChatVariantC')>()),
	useAgentsN8nChatVariantC: () => ({ isVariantC: variantC }),
}));

vi.mock('../components/AgentFilesPanel.vue', () => ({
	default: {
		name: 'AgentFilesPanel',
		template: '<div data-testid="agent-files-panel" />',
		props: [
			'agentId',
			'files',
			'disabled',
			'loading',
			'uploading',
			'deletingFileId',
			'uploadDisabledReason',
		],
		emits: ['upload-files', 'delete-file'],
	},
}));

const collectionsEnabled = vi.hoisted(() => ({ value: false }));
vi.mock('@/features/shared/knowledge/useCollectionsAvailability', async () => {
	const { computed } = await import('vue');
	return { useIsCollectionsEnabled: () => computed(() => collectionsEnabled.value) };
});

vi.mock('../components/AgentKnowledgeCollectionsPanel.vue', () => ({
	default: {
		name: 'AgentKnowledgeCollectionsPanel',
		template: '<div data-testid="agent-collections-panel" />',
		props: [
			'projectId',
			'agentId',
			'agentName',
			'collections',
			'loading',
			'disabled',
			'addDisabledReason',
		],
	},
}));

vi.mock('../components/AgentKnowledgeStorageNotice.vue', () => ({
	default: {
		name: 'AgentKnowledgeStorageNotice',
		props: ['state', 'ownBytes', 'collectionsBytes', 'usedBytes', 'limitBytes', 'filesOnly'],
		template: '<div :data-test-id="`agent-storage-${state}`" />',
	},
}));

vi.mock('../components/AgentMemoryEntriesPanel.vue', () => ({
	default: {
		name: 'AgentMemoryEntriesPanel',
		template: '<div data-testid="agent-memory-entries-panel" />',
		props: ['projectId', 'agentId', 'disabled'],
	},
}));

vi.mock('../components/AgentPanelHeader.vue', () => ({
	default: {
		name: 'AgentPanelHeader',
		template: '<header data-testid="agent-panel-header"><slot name="actions" /></header>',
	},
}));

vi.mock('../components/AgentHitlPanel.vue', () => ({
	default: {
		name: 'AgentHitlPanel',
		template: '<div data-testid="agent-hitl-panel" />',
		props: ['config', 'disabled', 'projectId', 'agentId', 'agentUnsaved'],
		emits: ['update:config'],
	},
}));

vi.mock('../components/AgentBudgetPanel.vue', () => ({
	default: {
		name: 'AgentBudgetPanel',
		template: '<div data-testid="agent-budget-panel-stub" />',
		props: ['config', 'disabled', 'projectId', 'agentId'],
		emits: ['update:config'],
	},
}));

vi.mock('../components/AgentGuardrailsSection.vue', () => ({
	default: {
		name: 'AgentGuardrailsSection',
		template: '<div data-testid="agent-guardrails-section-stub"><slot name="approval" /></div>',
		props: [
			'config',
			'tools',
			'projectId',
			'agentId',
			'disabled',
			'validationIssues',
			'approvalContext',
			'toolGuardrailsEnabled',
		],
		emits: ['update:config', 'update:budget-config'],
	},
}));

vi.mock('../components/AgentSubAgentsPanel.vue', () => ({
	default: {
		name: 'AgentSubAgentsPanel',
		template: '<div data-testid="agent-sub-agents-panel-stub" />',
		props: ['config', 'disabled', 'projectId', 'agentId'],
		emits: ['update:config'],
	},
}));

vi.mock('../views/AgentSessionsListView.vue', () => ({
	default: {
		name: 'AgentSessionsListView',
		props: ['embedded', 'projectId', 'agentId', 'manageStoreLifecycle'],
		template: '<div />',
	},
}));

// First mount of this SFC eats the Vite transform cost; give it headroom.
vi.setConfig({ testTimeout: 30_000 });

/**
 * The Evals tab renders the real `AgentEvalsSection`, which reads the eval store.
 * A bare `createTestingPinia` stubs every store function to return `undefined`, so
 * the reads it makes on mount have to be given the shapes it expects — otherwise
 * this file fails on an uncaught error from a component it is not even testing.
 */
function createPiniaWithEvalStore() {
	const pinia = createTestingPinia({ createSpy: vi.fn });
	const evals = useAgentEvalsStore();
	vi.mocked(evals.getDatasets).mockReturnValue([]);
	vi.mocked(evals.isLoaded).mockReturnValue(true);
	vi.mocked(evals.fetchDatasets).mockResolvedValue([]);
	vi.mocked(evals.isStartingRun).mockReturnValue(false);
	return pinia;
}

async function mountColumn(
	overrides: Partial<{
		activeMainTab: AgentBuilderMainTab['value'];
		mainTabOptions: AgentBuilderMainTab[];
		knowledgeBaseEnabled: boolean;
		canEditAgent: boolean;
		isPreviewOpen: boolean;
		agent: AgentResource | null;
		localConfig: AgentJsonConfig;
		agentUnsaved: boolean;
		ensureAgentPersisted: () => Promise<void>;
		humanReviewEnabled: boolean;
		traceCollectionAllowed: boolean;
		knowledgeStorage: KnowledgeStorageSummary;
	}> = {},
) {
	const { default: AgentBuilderEditorColumn } = await import(
		'../components/AgentBuilderEditorColumn.vue'
	);
	const pinia = createPiniaWithEvalStore();
	vi.mocked(useSettingsStore().isAgentModuleActive).mockReturnValue(
		overrides.humanReviewEnabled ?? false,
	);
	useSettingsStore().moduleSettings = {
		agents: {
			modules: [],
			knowledgeBaseEnabled: false,
			proxyEnabled: true,
			traceCollectionAllowed: overrides.traceCollectionAllowed ?? false,
		},
	};

	return mount(AgentBuilderEditorColumn, {
		props: {
			activeMainTab: overrides.activeMainTab ?? 'agent',
			mainTabOptions: overrides.mainTabOptions ?? [
				{ label: 'Build', value: 'agent' },
				{ label: 'Knowledge', value: 'knowledge' },
				{ label: 'Sessions', value: 'sessions' },
				{ label: 'Settings', value: 'settings' },
			],
			localConfig: overrides.localConfig ?? {
				name: 'Agent',
				model: 'anthropic/claude-sonnet-5-5',
				instructions: 'Help the user.',
				memory: { enabled: true, storage: 'n8n' },
			},
			agent: overrides.agent ?? null,
			projectId: 'project-1',
			agentId: 'agent-1',
			agentUnsaved: overrides.agentUnsaved,
			ensureAgentPersisted: overrides.ensureAgentPersisted,
			agentFiles: [],
			agentFilesLoading: false,
			agentFilesUploading: false,
			agentCollections: [],
			agentCollectionsLoading: false,
			knowledgeStorage: overrides.knowledgeStorage ?? {
				state: 'ok',
				ownBytes: 0,
				collectionsBytes: 0,
				usedBytes: 0,
				limitBytes: 100,
				availableBytes: 100,
			},
			loadAgentFileContent: vi.fn(),
			knowledgeBaseEnabled: overrides.knowledgeBaseEnabled ?? true,
			appliedSkills: [],
			connectedTriggers: [],
			canEditAgent: overrides.canEditAgent ?? true,
			isPreviewOpen: overrides.isPreviewOpen,
			executionsDescription: '',
		},
		global: {
			plugins: [pinia],
			stubs: {
				AgentCapabilitiesSection: false,
				AgentTriggersSection: false,
				AgentInfoPanel: {
					name: 'AgentInfoPanel',
					template:
						'<div><div v-if="showModel !== false" data-testid="agent-model-panel" /><div v-if="showInstructions !== false" data-testid="agent-instructions-panel" /></div>',
					props: ['showModel', 'showInstructions'],
					emits: ['update:config'],
				},
				AgentAdvancedPanel: true,
				AgentTraceCollectionPanel: {
					name: 'AgentTraceCollectionPanel',
					template: '<div />',
					props: ['projectId', 'agentId', 'collectTraces', 'disabled'],
					emits: ['update:collectTraces'],
				},
				AgentSessionsListView: true,
				AgentVectorStoresPanel: true,
			},
		},
	});
}

describe('AgentBuilderEditorColumn', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		triggerRedesignEnabled.value = false;
		capabilitiesSubSectionsEnabled.value = false;
		collectionsEnabled.value = false;
		getAgentTasks.mockReset();
		getAgentTasks.mockResolvedValue([]);
	});

	describe('schedules in the header Test agent menu', () => {
		const task = (id: string) => ({ id, name: `Task ${id}`, objective: `Do ${id}` });
		const headerSchedules = (wrapper: Awaited<ReturnType<typeof mountColumn>>) =>
			wrapper.getComponent(AgentTestButton).props('schedules');

		it('lists the saved schedules when the page opens on a tab other than Build', async () => {
			getAgentTasks.mockResolvedValue([task('t1')]);
			const wrapper = await mountColumn({ activeMainTab: 'settings' });
			await flushPromises();

			expect(getAgentTasks).toHaveBeenCalledWith(undefined, 'project-1', 'agent-1');
			expect(headerSchedules(wrapper)).toEqual([task('t1')]);
		});

		it('offers no schedules for an unsaved agent', async () => {
			const wrapper = await mountColumn({ agentUnsaved: true });
			await flushPromises();

			expect(getAgentTasks).not.toHaveBeenCalled();
			expect(headerSchedules(wrapper)).toEqual([]);
		});

		it('clears the list when a reload fails', async () => {
			getAgentTasks.mockResolvedValueOnce([task('t1')]);
			const wrapper = await mountColumn();
			await flushPromises();
			expect(headerSchedules(wrapper)).toEqual([task('t1')]);

			getAgentTasks.mockRejectedValueOnce(new Error('offline'));
			wrapper.getComponent({ name: 'AgentTriggersSection' }).vm.$emit('tasks-changed');
			await flushPromises();

			expect(headerSchedules(wrapper)).toEqual([]);
		});

		it('keeps the menu disabled after a removal until the updated list is applied', async () => {
			getAgentTasks.mockResolvedValueOnce([task('t1'), task('t2')]);
			const wrapper = await mountColumn();
			await flushPromises();
			const section = wrapper.getComponent({ name: 'AgentTriggersSection' });
			const disabled = () => wrapper.getComponent(AgentTestButton).props('schedulesDisabled');

			let answer: (tasks: unknown[]) => void = () => {};
			getAgentTasks.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
			section.vm.$emit('update:test-targets', { schedules: [], removing: true });
			section.vm.$emit('tasks-changed');
			section.vm.$emit('update:test-targets', { schedules: [], removing: false });
			await flushPromises();

			expect(disabled()).toBe(true);
			expect(headerSchedules(wrapper)).toEqual([task('t1'), task('t2')]);

			answer([task('t2')]);
			await flushPromises();

			expect(headerSchedules(wrapper)).toEqual([task('t2')]);
			expect(disabled()).toBe(false);
		});

		it('re-enables the menu when the tab changes during a removal', async () => {
			getAgentTasks.mockResolvedValueOnce([task('t1'), task('t2')]);
			const wrapper = await mountColumn();
			await flushPromises();
			const disabled = () => wrapper.getComponent(AgentTestButton).props('schedulesDisabled');

			wrapper
				.getComponent({ name: 'AgentTriggersSection' })
				.vm.$emit('update:test-targets', { schedules: [], removing: true });
			await flushPromises();
			expect(disabled()).toBe(true);

			// The triggers section unmounts with the Build tab and can no longer report the end.
			getAgentTasks.mockResolvedValueOnce([task('t2')]);
			await wrapper.setProps({ activeMainTab: 'settings' });
			await flushPromises();

			expect(headerSchedules(wrapper)).toEqual([task('t2')]);
			expect(disabled()).toBe(false);
		});

		it('ignores an older reload of the same agent that answers late', async () => {
			const wrapper = await mountColumn();
			await flushPromises();

			let answerOlder: (tasks: unknown[]) => void = () => {};
			let answerNewer: (tasks: unknown[]) => void = () => {};
			getAgentTasks
				.mockReturnValueOnce(new Promise((resolve) => (answerOlder = resolve)))
				.mockReturnValueOnce(new Promise((resolve) => (answerNewer = resolve)));
			const section = wrapper.getComponent({ name: 'AgentTriggersSection' });
			section.vm.$emit('tasks-changed');
			section.vm.$emit('tasks-changed');

			answerNewer([task('new')]);
			await flushPromises();
			answerOlder([task('old')]);
			await flushPromises();

			expect(headerSchedules(wrapper)).toEqual([task('new')]);
		});

		it('drops the schedules of the previous agent and ignores its late answer', async () => {
			getAgentTasks.mockResolvedValueOnce([task('old')]);
			const wrapper = await mountColumn();
			await flushPromises();
			expect(headerSchedules(wrapper)).toEqual([task('old')]);

			let answerForAgent2: (tasks: unknown[]) => void = () => {};
			let answerForAgent3: (tasks: unknown[]) => void = () => {};
			getAgentTasks
				.mockReturnValueOnce(new Promise((resolve) => (answerForAgent2 = resolve)))
				.mockReturnValueOnce(new Promise((resolve) => (answerForAgent3 = resolve)));

			await wrapper.setProps({ agentId: 'agent-2' });
			expect(headerSchedules(wrapper)).toEqual([]);
			await wrapper.setProps({ agentId: 'agent-3' });

			answerForAgent3([task('new')]);
			await flushPromises();
			answerForAgent2([task('stale')]);
			await flushPromises();

			expect(headerSchedules(wrapper)).toEqual([task('new')]);
		});
	});

	describe('validation issues given to the Triggers section (n8n Chat variant C)', () => {
		const emptyConfig: AgentJsonConfig = { name: 'Agent', model: '', instructions: '' };
		const triggersIssues = (wrapper: Awaited<ReturnType<typeof mountColumn>>) =>
			wrapper.findComponent({ name: 'AgentTriggersSection' }).props('validationIssues');

		afterEach(() => {
			variantC.value = false;
		});

		it('names the required fields a new agent lacks, when there is no server result', async () => {
			variantC.value = true;
			const wrapper = await mountColumn({ localConfig: emptyConfig });

			expect(triggersIssues(wrapper)).toEqual([
				{ code: 'missing_required', path: 'instructions', capability: { kind: 'agent' } },
				{ code: 'missing_required', path: 'model', capability: { kind: 'agent' } },
			]);
		});

		it('passes the server issues through when there are some', async () => {
			variantC.value = true;
			const wrapper = await mountColumn({ localConfig: emptyConfig });
			const serverIssues = [
				{ code: 'invalid_value', path: 'model', capability: { kind: 'agent' } },
			] as const;
			await wrapper.setProps({ configValidationIssues: [...serverIssues] });

			expect(triggersIssues(wrapper)).toEqual(serverIssues);
		});

		it('adds nothing for a complete config, or outside variant C', async () => {
			variantC.value = true;
			expect(triggersIssues(await mountColumn())).toEqual([]);

			variantC.value = false;
			expect(triggersIssues(await mountColumn({ localConfig: emptyConfig }))).toEqual([]);
		});
	});

	it.each([
		['agent', 'build'],
		['sessions', 'sessions'],
		['knowledge', 'knowledge'],
		['settings', 'settings'],
	] as const)('tracks repeated %s tab activation as %s', async (tab, name) => {
		const wrapper = await mountColumn({ activeMainTab: tab });
		expect(track).not.toHaveBeenCalled();

		await wrapper.get(`[data-tab="${tab}"]`).trigger('click');
		await wrapper.get(`[data-tab="${tab}"]`).trigger('click');

		expect(track).toHaveBeenCalledTimes(2);
		expect(track).toHaveBeenLastCalledWith(TELEMETRY_EVENT.AGENTS.USER_CLICKED_AGENTS_TAB, {
			agent_id: 'agent-1',
			push_ref: 'session-xyz',
			name,
		});
		expect(wrapper.emitted('update:activeMainTab')).toEqual([[tab], [tab]]);
	});

	it.each([
		{
			label: 'opens',
			isPreviewOpen: false,
			event: 'open-preview',
			payload: ['primary'],
			accessibleLabel: 'agents.builder.preview.button',
		},
		{
			label: 'closes',
			isPreviewOpen: true,
			event: 'close-preview',
			payload: [],
			accessibleLabel: 'agents.builder.preview.close.ariaLabel',
		},
	])(
		'$label Preview from the preview action',
		async ({ isPreviewOpen, event, payload, accessibleLabel }) => {
			const wrapper = await mountColumn({
				isPreviewOpen,
				agent: { id: 'agent-1', isRunnable: true } as AgentResource,
			});
			const previewButton = wrapper.find('[data-testid="agent-header-preview-btn"]');
			expect(previewButton.attributes('data-icon')).toBe('flask-conical');
			expect(previewButton.text()).toBe(accessibleLabel);

			await previewButton.trigger('click');
			expect(wrapper.emitted(event)).toEqual([payload]);
			expect(wrapper.emitted(isPreviewOpen ? 'open-preview' : 'close-preview')).toBeUndefined();
		},
	);

	it('disables preview with a tooltip when the agent is not runnable', async () => {
		const wrapper = await mountColumn({
			agent: { id: 'agent-1', isRunnable: false } as AgentResource,
		});
		const previewButton = wrapper.find('[data-testid="agent-header-preview-btn"]');

		expect(previewButton.element).toBeDisabled();
		expect(wrapper.find('[data-testid="stub-tooltip"]').attributes('data-disabled')).toBe('false');
		expect(wrapper.find('[data-testid="stub-tooltip"]').attributes('data-content')).toBe(
			'agents.builder.preview.disabledTooltip',
		);

		await previewButton.trigger('click');

		expect(wrapper.emitted('open-preview')).toBeUndefined();
	});

	it('keeps the close action enabled when the open preview agent is not runnable', async () => {
		const wrapper = await mountColumn({
			isPreviewOpen: true,
			agent: { id: 'agent-1', isRunnable: false } as AgentResource,
		});
		const previewButton = wrapper.find('[data-testid="agent-header-preview-btn"]');

		expect(previewButton.attributes('disabled')).toBeUndefined();

		await previewButton.trigger('click');

		expect(wrapper.emitted('close-preview')).toEqual([[]]);
		expect(wrapper.emitted('open-preview')).toBeUndefined();
	});

	it('shows the solid test action beside the Agent title in standalone mode and outlined in artifact mode', async () => {
		const wrapper = await mountColumn();
		const titleRow = wrapper.get('[data-testid="agent-builder-identity-header"]');
		expect(titleRow.find('[data-testid="agent-identity-header"]').exists()).toBe(true);
		expect(
			titleRow.get('[data-testid="agent-header-preview-btn"]').attributes('data-variant'),
		).toBe('solid');

		await wrapper.setProps({ artifactMode: true });
		expect(
			titleRow.get('[data-testid="agent-header-preview-btn"]').attributes('data-variant'),
		).toBe('outline');
	});

	it('keeps initialization, programmatic tab changes, and Evals and Quality telemetry silent', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'knowledge' });
		await wrapper.setProps({ activeMainTab: 'settings' });
		wrapper.getComponent({ name: 'N8nTabs' }).vm.$emit('update:modelValue', 'evals');
		wrapper.getComponent({ name: 'N8nTabs' }).vm.$emit('update:modelValue', 'quality');

		expect(track).not.toHaveBeenCalled();
		expect(wrapper.emitted('update:activeMainTab')).toEqual([['evals'], ['quality']]);
	});

	it('renders Build, Knowledge, Sessions, and Settings tabs without Raw', async () => {
		const wrapper = await mountColumn();

		const tabs = wrapper.find('[data-testid="agent-header-tabs"]');
		expect(tabs.text()).toContain('Build');
		expect(tabs.text()).toContain('Knowledge');
		expect(tabs.text()).toContain('Sessions');
		expect(tabs.text()).toContain('Settings');
		expect(tabs.text()).not.toContain('Raw');
	});

	it('loads the type availability policies for the project', async () => {
		await mountColumn();

		expect(useTypeAvailabilityPoliciesStore().fetchForProject).toHaveBeenCalledWith('project-1');
	});

	it('does not render per-tab headings or descriptions for Sessions and Settings', async () => {
		const sessionsWrapper = await mountColumn({ activeMainTab: 'sessions' });
		const settingsWrapper = await mountColumn({ activeMainTab: 'settings' });

		expect(sessionsWrapper.findComponent({ name: 'AgentPanelHeader' }).exists()).toBe(false);
		expect(settingsWrapper.findComponent({ name: 'AgentPanelHeader' }).exists()).toBe(false);
	});

	it.each(['agent', 'knowledge', 'sessions', 'settings'] as const)(
		'renders the agent identity header above the tabs on the %s tab',
		async (activeMainTab) => {
			const wrapper = await mountColumn({ activeMainTab });

			const header = wrapper.find('[data-testid="agent-builder-identity-header"]');
			const tabsRow = wrapper.find('[data-testid="agent-tabs-row"]');

			expect(header.exists()).toBe(true);
			expect(header.find('[data-testid="agent-identity-header"]').exists()).toBe(true);
			expect(tabsRow.find('[data-testid="agent-identity-header"]').exists()).toBe(false);
			expect(
				header.element.compareDocumentPosition(tabsRow.element) & Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
		},
	);

	it('does not render the agent identity header inside the Agent tab content', async () => {
		const wrapper = await mountColumn();

		const agentTabContent = wrapper.find('[data-testid="agent-tab-content"]');

		expect(agentTabContent.exists()).toBe(true);
		expect(agentTabContent.find('[data-testid="agent-identity-header"]').exists()).toBe(false);
	});

	it.each([
		['agent', 'agent-tab-content'],
		['knowledge', 'agent-knowledge-tab-content'],
		['sessions', 'agent-sessions-tab-content'],
		['settings', 'agent-settings-tab-content'],
		['evals', 'agent-evals-tab-content'],
		['quality', 'agent-quality-tab-content'],
	] as const)('renders the %s tab through the shared tab panel', async (activeMainTab, testId) => {
		const wrapper = await mountColumn({ activeMainTab });

		const panels = wrapper.findAllComponents({ name: 'AgentBuilderTabPanel' });
		expect(panels).toHaveLength(1);
		expect(panels[0].attributes('data-testid')).toBe(testId);
	});

	it('forwards the evals generate request to the host', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'evals' });

		// The shell owns no generation flow yet, so the request has to reach the
		// host rather than being emitted into nothing.
		wrapper.getComponent({ name: 'AgentEvalsSection' }).vm.$emit('generate');

		expect(wrapper.emitted('generate-eval-cases')).toHaveLength(1);
	});

	it('forwards the auto-applied-default meta from AgentInfoPanel to the host', async () => {
		const wrapper = await mountColumn();

		wrapper
			.getComponent({ name: 'AgentInfoPanel' })
			.vm.$emit('update:config', { model: 'openai/gpt-5-mini' }, { source: 'auto' });

		expect(wrapper.emitted('update:config')?.[0]).toEqual([
			{ model: 'openai/gpt-5-mini' },
			{ source: 'auto' },
		]);
	});

	it('forwards a user-driven AgentInfoPanel config change without meta', async () => {
		const wrapper = await mountColumn();

		wrapper
			.getComponent({ name: 'AgentInfoPanel' })
			.vm.$emit('update:config', { instructions: 'x' });

		expect(wrapper.emitted('update:config')?.[0]).toEqual([{ instructions: 'x' }, undefined]);
	});

	it('forwards draft input before the config update', async () => {
		const wrapper = await mountColumn();

		wrapper.getComponent({ name: 'AgentInfoPanel' }).vm.$emit('draft:config');

		expect(wrapper.emitted('draft:config')).toHaveLength(1);
	});

	it('disables the evals CTA for a read-only agent', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'evals', canEditAgent: false });

		expect(wrapper.getComponent({ name: 'AgentEvalsSection' }).props('disabled')).toBe(true);
	});

	// The eval routes are agent-scoped, so the section can't read anything unless
	// it is told which agent to read.
	it('gives the evals section the agent it should read', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'evals' });
		const section = wrapper.getComponent({ name: 'AgentEvalsSection' });

		expect(section.props('projectId')).toBe('project-1');
		expect(section.props('agentId')).toBe('agent-1');
	});

	it('gives the quality section the agent and its config, and passes its config changes on', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'quality' });
		const section = wrapper.getComponent({ name: 'AgentQualitySection' });

		expect(section.props('projectId')).toBe('project-1');
		expect(section.props('agentId')).toBe('agent-1');

		section.vm.$emit('update:config', { model: 'openai/gpt-4o' });

		expect(wrapper.emitted('update:config')).toEqual([[{ model: 'openai/gpt-4o' }]]);
	});

	it('uses embedded session list spacing inside the Sessions tab panel', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'sessions' });

		expect(wrapper.findComponent({ name: 'AgentSessionsListView' }).props()).toMatchObject({
			embedded: true,
			manageStoreLifecycle: false,
		});
	});

	it('renders the knowledge files panel only on the Knowledge tab', async () => {
		const agentWrapper = await mountColumn({ activeMainTab: 'agent' });
		const knowledgeWrapper = await mountColumn({ activeMainTab: 'knowledge' });

		expect(agentWrapper.findComponent({ name: 'AgentFilesPanel' }).exists()).toBe(false);
		expect(knowledgeWrapper.findComponent({ name: 'AgentFilesPanel' }).exists()).toBe(true);
		expect(knowledgeWrapper.findComponent({ name: 'AgentFilesPanel' }).props('agentId')).toBe(
			'agent-1',
		);
		expect(
			knowledgeWrapper
				.findAllComponents({ name: 'AgentPanel' })
				.find(function hasFilesHeader(panel) {
					return panel.props('header') === 'agents.builder.files.title';
				})
				?.props('description'),
		).toBe('agents.builder.files.titleTooltip');
	});

	it('leaves Files and Collections open while the agent has storage left', async () => {
		collectionsEnabled.value = true;
		const wrapper = await mountColumn({ activeMainTab: 'knowledge' });

		expect(wrapper.find('[data-test-id="agent-storage-ok"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentFilesPanel' }).props('uploadDisabledReason')).toBe(
			undefined,
		);
		expect(
			wrapper.findComponent({ name: 'AgentKnowledgeCollectionsPanel' }).props('addDisabledReason'),
		).toBe(undefined);
	});

	it('shows the warning but leaves adding open when the agent is near its limit', async () => {
		collectionsEnabled.value = true;
		const wrapper = await mountColumn({
			activeMainTab: 'knowledge',
			knowledgeStorage: {
				state: 'near',
				ownBytes: 0,
				collectionsBytes: 0,
				usedBytes: 95,
				limitBytes: 100,
				availableBytes: 5,
			},
		});

		expect(wrapper.find('[data-test-id="agent-storage-near"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentFilesPanel' }).props('uploadDisabledReason')).toBe(
			undefined,
		);
		expect(
			wrapper.findComponent({ name: 'AgentKnowledgeCollectionsPanel' }).props('addDisabledReason'),
		).toBe(undefined);
	});

	it.each([
		{ state: 'near' as const, usedBytes: 100 },
		{ state: 'over' as const, usedBytes: 101 },
	])(
		'disables adding files and collections, and shows the notice, at $usedBytes of 100 bytes',
		async ({ state, usedBytes }) => {
			collectionsEnabled.value = true;
			const wrapper = await mountColumn({
				activeMainTab: 'knowledge',
				knowledgeStorage: {
					state,
					ownBytes: 0,
					collectionsBytes: 0,
					usedBytes,
					limitBytes: 100,
					availableBytes: Math.max(0, 100 - usedBytes),
				},
			});

			expect(wrapper.find(`[data-test-id="agent-storage-${state}"]`).exists()).toBe(true);
			expect(wrapper.findComponent({ name: 'AgentFilesPanel' }).props('uploadDisabledReason')).toBe(
				'agents.builder.storage.addDisabled',
			);
			expect(
				wrapper
					.findComponent({ name: 'AgentKnowledgeCollectionsPanel' })
					.props('addDisabledReason'),
			).toBe('agents.builder.storage.addDisabled');
		},
	);

	it.each([{ agentUnsaved: false }, { agentUnsaved: true }])(
		'shows the collections panel on the Knowledge tab when agentUnsaved is $agentUnsaved',
		async ({ agentUnsaved }) => {
			collectionsEnabled.value = true;
			const wrapper = await mountColumn({
				activeMainTab: 'knowledge',
				agentUnsaved,
			});

			expect(wrapper.findComponent({ name: 'AgentKnowledgeCollectionsPanel' }).props()).toEqual({
				projectId: 'project-1',
				agentId: 'agent-1',
				agentName: 'Agent',
				collections: [],
				loading: false,
				disabled: false,
				addDisabledReason: undefined,
			});
		},
	);

	it('hides the collections panel while collections are off', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'knowledge' });

		expect(wrapper.find('[data-testid="agent-collections-panel"]').exists()).toBe(false);
	});

	it('keeps vector stores under the collapsed Advanced disclosure on the Knowledge tab', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'knowledge', knowledgeBaseEnabled: false });

		expect(wrapper.find('[data-testid="agent-knowledge-tab-content"]').exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentFilesPanel' }).exists()).toBe(false);

		const trigger = wrapper.find('[data-testid="agent-knowledge-advanced-trigger"]');

		expect(trigger.exists()).toBe(true);
		expect(trigger.attributes('aria-expanded')).toBe('false');
		expect(wrapper.find('[data-testid="agent-knowledge-advanced-content"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-vector-stores-card"]').exists()).toBe(false);

		await trigger.trigger('click');

		expect(trigger.attributes('aria-expanded')).toBe('true');
		expect(wrapper.find('[data-testid="agent-knowledge-advanced-content"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-vector-stores-card"]').exists()).toBe(true);
	});

	it('opens Knowledge Advanced when configured vector stores load', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'knowledge' });
		await wrapper.setProps({
			localConfig: {
				...wrapper.props('localConfig')!,
				vectorStores: [
					{
						provider: 'pinecone',
						name: 'product_docs',
						credential: 'pinecone-cred',
						useWhen: 'Search for product documentation.',
						embedding: { model: 'openai/text-embedding-3-small', credential: 'embed-cred' },
						indexName: 'product-docs',
					},
				],
			},
		});
		expect(
			wrapper.get('[data-testid="agent-knowledge-advanced-trigger"]').attributes('aria-expanded'),
		).toBe('true');
		expect(wrapper.find('[data-testid="agent-vector-stores-card"]').exists()).toBe(true);
	});

	it('renders tabs inside the constrained rule container that aligns with content cards', async () => {
		const wrapper = await mountColumn();

		const tabsRule = wrapper.find('[data-testid="agent-tabs-rule"]');
		expect(tabsRule.exists()).toBe(true);
		expect(tabsRule.find('[data-testid="agent-header-tabs"]').exists()).toBe(true);
	});

	it.each([
		{
			triggerRedesign: false,
			subSections: false,
			expected: [
				'agents.builder.skills.title',
				'agents.builder.triggers.title',
				'agents.builder.capabilities.title',
				'agents.builder.guardrails.title',
				'agents.builder.memory.title',
			],
		},
		{
			triggerRedesign: true,
			subSections: false,
			expected: [
				'agents.builder.triggers.title',
				'agents.builder.skills.title',
				'agents.builder.capabilities.title',
				'agents.builder.guardrails.title',
				'agents.builder.memory.title',
			],
		},
		{
			triggerRedesign: false,
			subSections: true,
			expected: [
				'agents.builder.triggers.title',
				'agents.builder.capabilities.title',
				'agents.builder.guardrails.title',
				'agents.builder.memory.title',
			],
		},
		{
			triggerRedesign: true,
			subSections: true,
			expected: [
				'agents.builder.triggers.title',
				'agents.builder.capabilities.title',
				'agents.builder.guardrails.title',
				'agents.builder.memory.title',
			],
		},
	])(
		'renders named Agent tab cards with trigger redesign $triggerRedesign and capability sub-sections $subSections',
		async ({ triggerRedesign, subSections, expected }) => {
			triggerRedesignEnabled.value = triggerRedesign;
			capabilitiesSubSectionsEnabled.value = subSections;
			const wrapper = await mountColumn({ knowledgeBaseEnabled: false });
			const panels = wrapper.findAllComponents({ name: 'AgentPanel' });

			expect(panels.map((panel) => panel.props('header'))).toEqual(expected);
		},
	);

	it.each([true, false])(
		'handles preview clicks from the Triggers card when runnable is %s',
		async (isRunnable) => {
			const wrapper = await mountColumn({ agent: { isRunnable } as AgentResource });

			await wrapper.get('[data-testid="agent-triggers-preview-chat-button"]').trigger('click');

			expect(wrapper.emitted('open-preview')).toEqual(isRunnable ? [['icon']] : undefined);
		},
	);

	it('keeps the test button beside the avatar and omits it from Triggers when trigger redesign is enabled', async () => {
		triggerRedesignEnabled.value = true;
		const wrapper = await mountColumn({ agent: { isRunnable: true } as AgentResource });

		expect(wrapper.find('[data-testid="agent-header-preview-btn"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-triggers-preview-chat-button"]').exists()).toBe(false);
	});

	it('renders the episodic memory row on the Agent tab', async function rendersMemoryOnAgentTab() {
		const wrapper = await mountColumn();

		expect(wrapper.text()).toContain('Episodic Memory');
		expect(wrapper.find('[data-testid="agent-episodic-memory-toggle"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-observational-memory-toggle"]').exists()).toBe(false);
	});

	it('passes the save state to the Approval panel on a new Agent', async () => {
		const wrapper = await mountColumn({
			agentUnsaved: true,
			humanReviewEnabled: true,
		});
		const panel = wrapper
			.getComponent({ name: 'AgentGuardrailsSection' })
			.getComponent({ name: 'AgentHitlPanel' });
		expect(panel.props('agentId')).toBe('agent-1');
		expect(panel.props('agentUnsaved')).toBe(true);
		expect(panel.props('disabled')).toBe(false);
		const changes = {
			hitlConfigurations: [
				{ id: 'approval', name: 'Review', method: 'workflow', workflowId: 'wf' },
			],
		};
		panel.vm.$emit('update:config', changes);
		expect(wrapper.emitted('update:config')?.[0]).toEqual([changes]);
		await wrapper.setProps({ agentUnsaved: false });
		expect(panel.props('agentUnsaved')).toBe(false);
		expect(panel.props('agentId')).toBe('agent-1');
	});

	it('keeps Approval hidden for new Agents when the module is disabled', async () => {
		const wrapper = await mountColumn({ agentUnsaved: true });
		expect(wrapper.findComponent({ name: 'AgentHitlPanel' }).exists()).toBe(false);
	});

	it('withholds the guardrail review context when the module is disabled', async () => {
		const disabled = await mountColumn({ agentUnsaved: true });
		expect(disabled.getComponent({ name: 'AgentGuardrailsSection' }).props('approvalContext')).toBe(
			undefined,
		);

		// With the module on, the guardrail modal may create approval destinations.
		const enabled = await mountColumn({ humanReviewEnabled: true });
		expect(
			enabled.getComponent({ name: 'AgentGuardrailsSection' }).props('approvalContext'),
		).toMatchObject({ agentId: 'agent-1' });
	});

	it('keeps Approval read-only on a new Agent without edit permission', async () => {
		const wrapper = await mountColumn({
			agentUnsaved: true,
			humanReviewEnabled: true,
			canEditAgent: false,
		});
		expect(wrapper.getComponent({ name: 'AgentHitlPanel' }).props('disabled')).toBe(true);
	});

	it('renders runtime settings only on the Settings tab', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'settings' });
		await flushPromises();

		// The budget panel moved to the Guardrails section on the Build tab.
		expect(wrapper.findComponent({ name: 'AgentBudgetPanel' }).exists()).toBe(false);
		const subAgentsPanel = wrapper.findComponent({ name: 'AgentSubAgentsPanel' });
		expect(subAgentsPanel.exists()).toBe(true);
		expect(subAgentsPanel.props('config')).toMatchObject({
			name: 'Agent',
			model: 'anthropic/claude-sonnet-5-5',
		});
		expect(subAgentsPanel.props('disabled')).toBe(false);
		expect(subAgentsPanel.props('projectId')).toBe('project-1');
		expect(subAgentsPanel.props('agentId')).toBe('agent-1');
		expect(wrapper.findComponent({ name: 'AgentMemoryPanel' }).exists()).toBe(false);
		const advancedPanel = wrapper.findComponent({ name: 'AgentAdvancedPanel' });
		expect(advancedPanel.exists()).toBe(true);
		expect(advancedPanel.props('projectId')).toBe('project-1');
	});

	it('shows the trace collection setting when the instance allows it', async () => {
		const agent = { id: 'agent-1', collectTraces: true } as AgentResource;
		const wrapper = await mountColumn({
			activeMainTab: 'settings',
			traceCollectionAllowed: true,
			agent,
		});
		await flushPromises();

		const group = wrapper.get('[data-testid="agent-settings-card"]');
		const panel = group.getComponent({ name: 'AgentTraceCollectionPanel' });
		expect(panel.attributes('data-testid')).toBe('agent-trace-collection-card');
		expect(panel.props()).toMatchObject({
			projectId: 'project-1',
			agentId: 'agent-1',
			collectTraces: true,
			disabled: false,
		});

		panel.vm.$emit('update:collectTraces', false);
		expect(wrapper.emitted('update:collect-traces')).toEqual([[false]]);
	});

	it('hides the trace collection setting when the instance does not allow it', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'settings' });
		await flushPromises();

		expect(wrapper.find('[data-testid="agent-settings-card"]').exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentTraceCollectionPanel' }).exists()).toBe(false);
	});

	it('hides the trace collection setting before the agent is saved', async () => {
		const wrapper = await mountColumn({
			activeMainTab: 'settings',
			traceCollectionAllowed: true,
			agentUnsaved: true,
		});
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentTraceCollectionPanel' }).exists()).toBe(false);
	});

	it('does not render Guardrails or Approval on the Settings tab', async () => {
		const wrapper = await mountColumn({ activeMainTab: 'settings', humanReviewEnabled: true });
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentGuardrailsSection' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentHitlPanel' }).exists()).toBe(false);
	});

	it('forwards a budget panel config update to the host as a budget save', async () => {
		const wrapper = await mountColumn();
		await flushPromises();

		const changes = { config: { guardrails: { budget: { enabled: true, sessionCostCapUsd: 5 } } } };
		wrapper
			.findComponent({ name: 'AgentGuardrailsSection' })
			.vm.$emit('update:budget-config', changes);

		expect(wrapper.emitted('update:budget-config')?.[0]).toEqual([changes]);
		expect(wrapper.emitted('update:config')).toBeUndefined();
	});

	it('keeps core setup and attached capabilities on the Agent tab', async () => {
		const wrapper = await mountColumn();
		await flushPromises();

		expect(wrapper.findComponent({ name: 'AgentCapabilitiesSection' }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentInfoPanel' }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentSubAgentsPanel' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentMemoryPanel' }).exists()).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentAdvancedPanel' }).exists()).toBe(false);
	});

	it('keeps the Agent tab card order with a separate Skills card', async () => {
		const wrapper = await mountColumn({ knowledgeBaseEnabled: false });
		await flushPromises();

		const instructions = wrapper.find('[data-testid="agent-instructions-panel"]');
		const skills = wrapper.find('[data-testid="agent-skills-panel"]');
		const triggers = wrapper.findComponent({ name: 'AgentTriggersSection' });
		const capabilities = wrapper.findComponent({ name: 'AgentCapabilitiesSection' });

		expect(skills.exists()).toBe(true);
		expect(
			instructions.element.compareDocumentPosition(skills.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			skills.element.compareDocumentPosition(triggers.element) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			triggers.element.compareDocumentPosition(capabilities.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('keeps the Agent tab card order with capability sub-sections', async function ordersAgentCards() {
		capabilitiesSubSectionsEnabled.value = true;
		const wrapper = await mountColumn({ knowledgeBaseEnabled: false });
		await flushPromises();

		const model = wrapper.find('[data-testid="agent-model-panel"]');
		const instructions = wrapper.find('[data-testid="agent-instructions-panel"]');
		const triggers = wrapper.findComponent({ name: 'AgentTriggersSection' });
		const capabilities = wrapper.findComponent({ name: 'AgentCapabilitiesSection' });
		const memory = wrapper.getComponent({ name: 'AgentMemoryPanel' });

		expect(model.exists()).toBe(true);
		expect(instructions.exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-skills-panel"]').exists()).toBe(false);
		expect(triggers.exists()).toBe(true);
		expect(capabilities.exists()).toBe(true);
		expect(
			model.element.compareDocumentPosition(instructions.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			instructions.element.compareDocumentPosition(triggers.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			instructions.element.compareDocumentPosition(capabilities.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			capabilities.element.compareDocumentPosition(memory.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it('gives the separate skills section the attached tools', async () => {
		const tools: AgentJsonConfig['tools'] = [
			{ type: 'workflow', workflow: 'Send report', workflowId: 'wf-1' },
		];
		const wrapper = await mountColumn({
			localConfig: { name: 'Agent', model: '', instructions: '', tools },
		});
		await flushPromises();

		expect(wrapper.getComponent({ name: 'AgentSkillsSection' }).props('tools')).toEqual(tools);

		const capabilities = wrapper.getComponent({ name: 'AgentCapabilitiesSection' });
		expect(capabilities.props('sections')).toEqual(['tools', 'subAgents', 'tasks']);
		expect(capabilities.props('rowVariant')).toBe('chipRow');
	});

	it('gives capabilities the attached tools and forwards skill opens', async () => {
		capabilitiesSubSectionsEnabled.value = true;
		const tools: AgentJsonConfig['tools'] = [
			{ type: 'workflow', workflow: 'Send report', workflowId: 'wf-1' },
		];
		const wrapper = await mountColumn({
			localConfig: { name: 'Agent', model: '', instructions: '', tools },
		});
		await flushPromises();

		const capabilities = wrapper.getComponent({ name: 'AgentCapabilitiesSection' });
		expect(capabilities.props('tools')).toEqual(tools);
		expect(capabilities.props('sections')).toEqual(['tools', 'subAgents', 'skills', 'tasks']);
		expect(capabilities.props('rowVariant')).toBe('subSection');
		expect(wrapper.findComponent({ name: 'AgentSkillsSection' }).exists()).toBe(false);

		wrapper.getComponent({ name: 'AgentCapabilitiesSection' }).vm.$emit('open-skill', 'skill-1');

		expect(wrapper.emitted('open-skill')).toEqual([['skill-1']]);
	});

	it('places the guardrails section between capabilities and memory on the Build tab', async () => {
		const wrapper = await mountColumn();
		await flushPromises();

		const guardrails = wrapper.getComponent({ name: 'AgentGuardrailsSection' });
		const capabilities = wrapper.getComponent({ name: 'AgentCapabilitiesSection' });
		const memory = wrapper.getComponent({ name: 'AgentMemoryPanel' });

		expect(guardrails.props('projectId')).toBe('project-1');
		expect(guardrails.props('agentId')).toBe('agent-1');
		expect(guardrails.props('disabled')).toBe(false);
		expect(guardrails.props('tools')).toEqual([]);
		expect(guardrails.props('validationIssues')).toEqual([]);
		expect(
			capabilities.element.compareDocumentPosition(guardrails.element) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			guardrails.element.compareDocumentPosition(memory.element) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		const guardrailsPanel = wrapper
			.findAllComponents({ name: 'AgentPanel' })
			.find((panel) => panel.props('header') === 'agents.builder.guardrails.title');
		expect(guardrailsPanel?.props('headerVisibility')).toBe('visually-hidden');
		expect(
			guardrailsPanel?.element.compareDocumentPosition(guardrails.element) &
				Node.DOCUMENT_POSITION_CONTAINED_BY,
		).toBeTruthy();
	});

	it('passes the approvals module gate to the guardrails section', async () => {
		const disabled = await mountColumn();
		expect(
			disabled.getComponent({ name: 'AgentGuardrailsSection' }).props('toolGuardrailsEnabled'),
		).toBe(false);

		const enabled = await mountColumn({ humanReviewEnabled: true });
		expect(
			enabled.getComponent({ name: 'AgentGuardrailsSection' }).props('toolGuardrailsEnabled'),
		).toBe(true);
	});
});
