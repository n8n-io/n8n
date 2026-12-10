vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ isFoldersFeatureEnabled: true }),
}));
/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- test-only patterns */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { ref } from 'vue';

import type { PathItem } from '@n8n/design-system';
import type { AgentResource } from '../types';
import {
	setupTaskDefinitions,
	type SetupTask,
	type SetupTaskId,
} from '../components/AgentSetupTasks/agentSetupTasks.registry';
import AgentSetupTasks from '../components/AgentSetupTasks/AgentSetupTasks.vue';
import { AGENT_BUILDER_VIEW, PENDING_AGENT_ID_STATE } from '../constants';

const folderBreadcrumbs = ref<PathItem[]>([]);

vi.mock('../composables/useAgentFolderBreadcrumb', () => ({
	useAgentFolderBreadcrumb: () => folderBreadcrumbs,
}));

const trackClickedNewAgentMock = vi.fn();
vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({ trackClickedNewAgent: trackClickedNewAgentMock }),
}));

const ensureLoadedMock = vi.fn();
const agentsListRef = ref<AgentResource[] | null>(null);
const routerPush = vi.fn();
const routerResolve = vi.fn(
	(to: { name?: string; params?: { projectId?: string; agentId?: string } }) => ({
		href: `/projects/${to.params?.projectId ?? ''}/agents`,
	}),
);

vi.mock('../composables/useProjectAgentsList', () => ({
	useProjectAgentsList: () => ({
		list: agentsListRef,
		ensureLoaded: ensureLoadedMock,
		refresh: vi.fn(),
	}),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (k: string) => k }),
	i18n: { baseText: (k: string) => k },
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({ push: routerPush, resolve: routerResolve }),
	useRoute: () => ({ query: {} }),
	RouterLink: { template: '<a><slot/></a>' },
}));

vi.mock('@n8n/design-system', async () => ({
	...(await import('@n8n/design-system/components/N8nDropdownMenu/composables/useDropdownSearch')),
	N8nSegmentControl: {
		name: 'N8nSegmentControl',
		template: '<div />',
		props: ['options', 'modelValue'],
		emits: ['update:modelValue'],
	},
	N8nText: { template: '<span><slot /></span>', props: ['step', 'color'] },
	N8nIcon: { template: '<i v-bind="$attrs"></i>', props: ['icon', 'size'] },
	N8nInlineTextEdit: {
		name: 'N8nInlineTextEdit',
		template:
			'<input v-bind="$attrs" :value="modelValue" :disabled="disabled || readOnly" @change="$emit(\'update:modelValue\', $event.target.value)" />',
		props: ['modelValue', 'placeholder', 'maxLength', 'maxWidth', 'readOnly', 'disabled'],
		emits: ['update:modelValue'],
	},
	N8nButton: {
		template:
			'<component :is="href ? \'a\' : \'button\'" v-bind="$attrs" :href="href" :data-variant="variant" :data-icon="icon" :disabled="!href && disabled" :aria-disabled="disabled || undefined" @click="$emit(\'click\', $event)"><slot><span v-if="label">{{ label }}</span></slot></component>',
		props: ['variant', 'size', 'icon', 'iconOnly', 'disabled', 'href', 'label'],
		emits: ['click'],
	},
	N8nToggle: {
		name: 'N8nToggle',
		template:
			'<button v-bind="$attrs" :data-variant="variant" :data-icon="icon" :disabled="disabled" :aria-label="label" :aria-pressed="modelValue" @click="$emit(\'click\', $event)" />',
		props: ['modelValue', 'variant', 'size', 'icon', 'label', 'disabled'],
		emits: ['click'],
	},
	N8nDropdownMenuItem: {
		name: 'N8nDropdownMenuItem',
		template: '<button :data-testid="testId" @click="$emit(\'select\', id)">{{ label }}</button>',
		props: ['id', 'label', 'icon', 'testId'],
		emits: ['select'],
	},
	N8nHoverCard: {
		name: 'N8nHoverCard',
		template: '<div><slot name="trigger" /><slot name="content" /></div>',
	},
	N8nTooltip: {
		name: 'N8nTooltip',
		template:
			'<span data-testid="stub-tooltip" :data-disabled="disabled" :data-content="content"><slot /></span>',
		props: ['disabled', 'content'],
	},
	N8nBreadcrumbs: {
		name: 'N8nBreadcrumbs',
		template:
			'<div data-testid="stub-breadcrumbs"><slot name="prepend" /><slot name="append" /></div>',
		props: ['items'],
		emits: ['itemSelected'],
	},
	N8nDropdownMenu: {
		name: 'N8nDropdownMenu',
		template: '<div v-bind="$attrs"><slot name="trigger" /><slot name="footer" /></div>',
		props: ['items', 'placement', 'extraPopperClass', 'searchable'],
		emits: ['select', 'search'],
	},
	'n8n-dropdown-menu': {
		name: 'N8nDropdownMenu',
		template: '<div v-bind="$attrs"><slot name="trigger" /><slot name="footer" /></div>',
		props: ['items', 'placement', 'extraPopperClass'],
		emits: ['select'],
	},
	N8nActionDropdown: {
		name: 'ActionDropdown',
		template: '<div v-bind="$attrs" />',
		props: ['items', 'activatorIcon', 'extraPopperClass'],
		emits: ['select'],
	},
}));

import AgentBuilderHeader from '../components/AgentBuilderHeader.vue';

type DropdownStubWrapper = VueWrapper<{
	items: Array<{ id: string; label?: string; disabled?: boolean }>;
	extraPopperClass?: string;
	$options: unknown;
	$emit: (event: 'select' | 'search', value: string) => void;
}>;

function getDropdown(wrapper: ReturnType<typeof mountHeader>, testId: string) {
	return wrapper.getComponent(`[data-testid="${testId}"]`) as DropdownStubWrapper;
}

function getSwitcherOptions(wrapper: ReturnType<typeof mountHeader>) {
	return getDropdown(wrapper, 'agent-header-switcher').vm.items;
}

const baseAgent = {
	id: 'a1',
	name: 'Darwin',
	icon: { type: 'icon', value: 'robot' },
	isRunnable: true,
} as unknown as AgentResource;

const globalStubs = {
	AgentSetupTasks: {
		name: 'AgentSetupTasks',
		template: '<button />',
		props: ['agentId', 'tasks'],
		emits: ['action'],
	},
	AgentPublishButton: {
		name: 'AgentPublishButton',
		template: '<div data-testid="stub-publish" />',
		props: [
			'agent',
			'projectId',
			'agentId',
			'isSaving',
			'showPublishTimeline',
			'beforeRevertToPublished',
			'configValidationStatus',
			'beforePublish',
		],
		emits: ['publish-ready', 'published', 'unpublished', 'reverted', 'open-publish-timeline'],
	},
};

function mountHeader(
	overrides: Partial<{
		agent: AgentResource | null;
		projectName: string | null;
		projectIcon: { type: 'icon' | 'emoji'; value: string };
		headerActions: unknown[];
		mode: 'edit' | 'preview';
		artifactMode: boolean;
		canvasBuilder: boolean;
		currentSessionTitle: string;
		sessionOptions: Array<{ id: string; label: string }>;
		configValidationStatus: 'valid' | 'invalid' | null;
		beforePublish: () => Promise<boolean>;
		saveStatus: 'idle' | 'saving' | 'saved';
	}> = {},
) {
	return mount(AgentBuilderHeader, {
		props: {
			agent: 'agent' in overrides ? (overrides.agent ?? null) : baseAgent,
			projectId: 'p1',
			agentId: 'a1',
			projectName: 'projectName' in overrides ? (overrides.projectName ?? null) : 'My project',
			projectIcon: overrides.projectIcon ?? { type: 'icon', value: 'user' },
			headerActions: (overrides.headerActions ?? []) as Array<{ id: string; label: string }>,
			mode: overrides.mode,
			artifactMode: overrides.artifactMode,
			canvasBuilder: overrides.canvasBuilder,
			currentSessionTitle: overrides.currentSessionTitle,
			sessionOptions: overrides.sessionOptions,
			configValidationStatus: overrides.configValidationStatus,
			beforePublish: overrides.beforePublish,
			saveStatus: overrides.saveStatus,
		},
		global: { stubs: globalStubs },
	});
}

describe('AgentBuilderHeader', () => {
	it('keeps Settings in the header while workspace navigation is outside it', async () => {
		const wrapper = mountHeader({ canvasBuilder: true });
		expect(wrapper.find('[data-testid="agent-visualize"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-builder-navigation"]').exists()).toBe(false);
		await wrapper.get('[data-testid="agent-builder-settings"]').trigger('click');
		expect(wrapper.emitted('settings')).toHaveLength(1);
	});

	it('replaces Visualise with Back to builder while visualization is open', async () => {
		const wrapper = mountHeader();
		await wrapper.setProps({ visualizing: true });
		const button = wrapper.get('[data-testid="agent-visualize"]');
		expect(button.text()).toBe('agents.builder.visualization.close');
		expect(button.attributes('data-icon')).toBe('arrow-left');
		await button.trigger('click');
		expect(wrapper.emitted('visualize')).toHaveLength(1);
	});
	it('opens visualization for a saved standalone agent', async () => {
		const wrapper = mountHeader();
		await wrapper.get('[data-testid="agent-visualize"]').trigger('click');
		expect(wrapper.emitted('visualize')).toHaveLength(1);
	});
	it('keeps visualization out of embedded artifacts and unsaved agents', () => {
		expect(
			mountHeader({ artifactMode: true }).find('[data-testid="agent-visualize"]').exists(),
		).toBe(false);
		expect(mountHeader({ agent: null }).find('[data-testid="agent-visualize"]').exists()).toBe(
			false,
		);
	});
	beforeEach(() => {
		folderBreadcrumbs.value = [];
		ensureLoadedMock.mockReset();
		routerPush.mockReset();
		routerResolve.mockClear();
		trackClickedNewAgentMock.mockReset();
		agentsListRef.value = null;
	});

	it('shows setup tasks and forwards their actions in the top bar', async () => {
		const wrapper = mountHeader();
		expect(wrapper.findComponent(AgentSetupTasks).exists()).toBe(false);
		const task: SetupTask<SetupTaskId> = {
			...setupTaskDefinitions['test-agent'],
			id: 'test-agent',
			state: 'todo',
			visible: true,
		};
		await wrapper.setProps({ tasks: [task] });
		const checklist = wrapper.getComponent(AgentSetupTasks);
		expect(checklist.props('agentId')).toBe('a1');
		expect(checklist.props('tasks')).toEqual([task]);
		checklist.vm.$emit('action', task);
		expect(wrapper.emitted('setup-task-action')).toEqual([[task]]);
		await wrapper.setProps({ tasks: [] });
		expect(wrapper.findComponent(AgentSetupTasks).exists()).toBe(false);
	});

	it('renders breadcrumbs, publish and action dropdown', () => {
		const wrapper = mountHeader({ headerActions: [{ id: 'delete', label: 'Delete' }] });
		expect(wrapper.find('[data-testid="stub-breadcrumbs"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-header-preview-btn"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="stub-publish"]').exists()).toBe(true);
		expect(wrapper.find('[data-testid="agent-header-actions"]').exists()).toBe(true);
	});

	it('connects the publish menu timeline action to the builder', () => {
		const wrapper = mountHeader();
		const publish = wrapper.getComponent({ name: 'AgentPublishButton' });
		expect(publish.props('showPublishTimeline')).toBe(true);
		publish.vm.$emit('open-publish-timeline');
		expect(wrapper.emitted('open-publish-timeline')).toEqual([[]]);
	});

	it('links the help trigger and card to the Agent documentation', () => {
		const wrapper = mountHeader();
		for (const testId of ['agent-documentation-help', 'agent-documentation-link']) {
			const link = wrapper.get(`[data-testid="${testId}"]`);
			expect(link.attributes('href')).toBe('https://blog.n8n.io/introducing-n8n-agents/');
			expect(link.attributes('target')).toBe('_blank');
		}
		expect(wrapper.get('[data-testid="agent-documentation-help"]').attributes('aria-label')).toBe(
			'agents.builder.header.documentation',
		);
		expect(wrapper.get('[data-testid="agent-documentation-link"]').text()).toContain(
			'agents.builder.header.documentation.description',
		);
	});

	it('hides breadcrumbs and switcher in artifact mode', () => {
		const wrapper = mountHeader({ artifactMode: true });

		expect(wrapper.find('[data-testid="stub-breadcrumbs"]').exists()).toBe(false);
		expect(wrapper.find('[data-testid="agent-header-switcher"]').exists()).toBe(false);
	});

	it('hides header management actions in artifact mode', () => {
		const wrapper = mountHeader({
			artifactMode: true,
			agent: { ...baseAgent, hasPublishHistory: true } as AgentResource,
			headerActions: [{ id: 'delete', label: 'Delete' }],
		});

		expect(wrapper.getComponent({ name: 'AgentPublishButton' }).props('showPublishTimeline')).toBe(
			false,
		);
		expect(wrapper.find('[data-testid="agent-header-actions"]').exists()).toBe(false);
	});

	it('uses the horizontal dots action menu icon', () => {
		const wrapper = mountHeader({ headerActions: [{ id: 'delete', label: 'Delete' }] });
		const action = wrapper.get('[data-testid="agent-header-actions"]');
		expect(action.get('button').attributes('data-icon')).toBe('ellipsis');
	});

	it('widens the header action menu so labels are readable from the icon trigger', () => {
		const wrapper = mountHeader({ headerActions: [{ id: 'delete', label: 'Delete agent' }] });
		const action = getDropdown(wrapper, 'agent-header-actions');
		expect(action.vm.extraPopperClass).toBeTruthy();
	});

	it('hides the action dropdown when no header actions are available', () => {
		const wrapper = mountHeader({ headerActions: [] });
		expect(wrapper.find('[data-testid="agent-header-actions"]').exists()).toBe(false);
	});

	it('passes a single project breadcrumb (agent rendered as switcher button)', () => {
		const wrapper = mountHeader();
		const bc = wrapper.findComponent({ name: 'N8nBreadcrumbs' });
		const items = bc.props('items') as Array<{ id: string }>;
		expect(items.map((i) => i.id)).toEqual(['p1']);
		// Agent name should surface in the switcher button, not the breadcrumb.
		expect(wrapper.text()).toContain('Darwin');
	});

	it('passes the project icon to the breadcrumb', () => {
		const projectIcon = { type: 'emoji' as const, value: '🚀' };
		const wrapper = mountHeader({ projectIcon });
		const breadcrumbs = wrapper.findComponent({ name: 'N8nBreadcrumbs' });
		const items = breadcrumbs.props('items') as Array<{
			icon?: { type: 'icon' | 'emoji'; value: string };
		}>;

		expect(items[0].icon).toEqual(projectIcon);
	});

	it('shows folder breadcrumbs and opens the selected folder', () => {
		folderBreadcrumbs.value = [
			{ id: 'folder-1', label: 'Support', href: '/projects/p1/agents?folderId=folder-1' },
		];
		const wrapper = mountHeader();
		const breadcrumbs = wrapper.findComponent({ name: 'N8nBreadcrumbs' });

		expect(breadcrumbs.props('items')).toEqual(expect.arrayContaining(folderBreadcrumbs.value));
		breadcrumbs.vm.$emit('itemSelected', folderBreadcrumbs.value[0]);

		expect(routerPush).toHaveBeenCalledWith({
			name: 'ProjectAgents',
			params: { projectId: 'p1' },
			query: { folderId: 'folder-1' },
		});
	});

	it('links the project breadcrumb to the project agents page', () => {
		const wrapper = mountHeader();
		const bc = wrapper.findComponent({ name: 'N8nBreadcrumbs' });
		const items = bc.props('items') as Array<{ href: string }>;
		expect(items[0].href).toBe('/projects/p1/agents');

		bc.vm.$emit('itemSelected', { id: 'p1' });

		expect(routerPush).toHaveBeenCalledWith({
			name: 'ProjectAgents',
			params: { projectId: 'p1' },
		});
	});

	it('falls back to the project fallback label when projectName is null', () => {
		const wrapper = mountHeader({ projectName: null });
		const bc = wrapper.findComponent({ name: 'N8nBreadcrumbs' });
		const items = bc.props('items') as Array<{ id: string; label: string }>;
		expect(items[0].label).toBe('agents.builder.header.projectFallback');
	});

	it('loads the project agents list on mount', async () => {
		ensureLoadedMock.mockResolvedValue([baseAgent]);
		mountHeader();
		await flushPromises();
		expect(ensureLoadedMock).toHaveBeenCalledTimes(1);
	});

	it('builds switcher menu from other agents and excludes the current one', async () => {
		agentsListRef.value = [
			baseAgent,
			{
				id: 'a2',
				name: 'Other',
				icon: { type: 'icon', value: 'robot' },
			} as unknown as AgentResource,
		];
		ensureLoadedMock.mockResolvedValue(agentsListRef.value);
		const wrapper = mountHeader();
		await flushPromises();
		const options = getSwitcherOptions(wrapper);
		expect(options.map((option) => option.id)).toEqual(['a2']);
	});

	it('filters agents by name and keeps agent creation available when no agents match', async () => {
		agentsListRef.value = [
			baseAgent,
			{ ...baseAgent, id: 'a2', name: 'Customer support' },
			{ ...baseAgent, id: 'a3', name: 'Sales assistant' },
		];
		const wrapper = mountHeader();
		const switcher = getDropdown(wrapper, 'agent-header-switcher');

		switcher.vm.$emit('search', ' SUPPORT ');
		await flushPromises();
		expect(getSwitcherOptions(wrapper).map((option) => option.id)).toEqual(['a2']);
		switcher.vm.$emit('select', 'a2');
		expect(wrapper.emitted('switch-agent')).toEqual([['a2']]);

		switcher.vm.$emit('search', 'no match');
		await flushPromises();
		expect(getSwitcherOptions(wrapper)).toEqual([]);
		expect(wrapper.find('[data-testid="agent-header-new-agent"]').exists()).toBe(true);

		switcher.vm.$emit('search', '');
		await flushPromises();
		expect(getSwitcherOptions(wrapper).map((option) => option.id)).toEqual(['a2', 'a3']);
	});

	it('shows a disabled "No other agents" entry when the project has only this agent', async () => {
		agentsListRef.value = [baseAgent];
		ensureLoadedMock.mockResolvedValue(agentsListRef.value);
		const wrapper = mountHeader();
		await flushPromises();
		const options = getSwitcherOptions(wrapper);
		expect(options).toHaveLength(1);
		expect(options[0].disabled).toBe(true);
		expect(options[0].label).toBe('agents.builder.header.switcher.empty');
	});

	it('forwards publish events up', async () => {
		const wrapper = mountHeader();
		const publish = wrapper.findComponent({ name: 'AgentPublishButton' });
		publish.vm.$emit('published', { ...baseAgent, name: 'Darwin v2' });
		publish.vm.$emit('unpublished', baseAgent);
		publish.vm.$emit('reverted', baseAgent);
		expect(wrapper.emitted('published')).toBeTruthy();
		expect(wrapper.emitted('unpublished')).toBeTruthy();
		expect(wrapper.emitted('reverted')).toBeTruthy();
	});

	it('forwards publish readiness changes', () => {
		const wrapper = mountHeader();
		const publish = wrapper.findComponent({ name: 'AgentPublishButton' });

		publish.vm.$emit('publish-ready', false);
		publish.vm.$emit('publish-ready', true);

		expect(wrapper.emitted('publish-ready')).toEqual([[false], [true]]);
	});

	it('forwards header-action from the action menu', () => {
		const wrapper = mountHeader({ headerActions: [{ id: 'delete', label: 'Delete' }] });
		const action = getDropdown(wrapper, 'agent-header-actions');
		action.vm.$emit('select', 'delete');
		expect(wrapper.emitted('header-action')).toEqual([['delete']]);
	});

	it('emits switch-agent when a switcher item is selected', async () => {
		agentsListRef.value = [baseAgent, { id: 'a2', name: 'Other' } as unknown as AgentResource];
		ensureLoadedMock.mockResolvedValue(agentsListRef.value);
		const wrapper = mountHeader();
		await flushPromises();
		const nav = wrapper.findComponent(
			'[data-testid="agent-header-switcher"]',
		) as DropdownStubWrapper;
		nav.vm.$emit('select', 'a2');
		expect(wrapper.emitted('switch-agent')).toEqual([['a2']]);
	});

	it('navigates to the builder with a pending agent for agent creation from the switcher footer', async () => {
		const wrapper = mountHeader();

		await wrapper.find('[data-testid="agent-header-new-agent"]').trigger('click');

		// Goes through `useCreateAgent` like every other entry point: the same
		// minted id is tracked and carried into the route/pending-agent state.
		expect(trackClickedNewAgentMock).toHaveBeenCalledWith('dropdown', expect.any(String));
		const [, mintedAgentId] = trackClickedNewAgentMock.mock.calls[0] as [string, string];
		expect(routerPush).toHaveBeenCalledWith({
			name: AGENT_BUILDER_VIEW,
			params: { projectId: 'p1', agentId: mintedAgentId },
			state: { [PENDING_AGENT_ID_STATE]: mintedAgentId },
		});
	});

	it('renders an inline name editor instead of the agent switcher in canvas builder mode', async () => {
		const wrapper = mountHeader({ canvasBuilder: true });

		expect(wrapper.find('[data-testid="agent-header-switcher"]').exists()).toBe(false);
		const input = wrapper.get('[data-testid="agent-header-name-input"]');
		expect((input.element as HTMLInputElement).value).toBe('Darwin');

		wrapper
			.getComponent({ name: 'N8nInlineTextEdit' })
			.vm.$emit('update:modelValue', 'Triage Agent');
		expect(wrapper.emitted('rename')).toEqual([['Triage Agent']]);
	});
});
