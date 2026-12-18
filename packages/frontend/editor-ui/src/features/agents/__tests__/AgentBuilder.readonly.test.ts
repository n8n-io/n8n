/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment -- test-only patterns */
import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
	i18n: { baseText: (key: string) => key },
}));

vi.mock('../composables/useProjectAgentsList', () => ({
	useProjectAgentsList: () => ({
		list: { value: [] },
		ensureLoaded: vi.fn().mockResolvedValue([]),
	}),
}));

const triggerRedesignFlag = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentTriggerRedesignFlag', async () => {
	const { computed } = await import('vue');
	return {
		useAgentTriggerRedesignFlag: () => computed(() => triggerRedesignFlag.value),
	};
});

const capabilitiesSubSectionsFlag = vi.hoisted(() => ({ value: false }));
vi.mock('../composables/useAgentCapabilitiesSubSectionsFlag', async () => {
	const { computed } = await import('vue');
	return {
		useAgentCapabilitiesSubSectionsFlag: () => computed(() => capabilitiesSubSectionsFlag.value),
	};
});

// First mount of these SFCs eats the Vite transform cost; give them headroom.
vi.setConfig({ testTimeout: 30_000 });

describe('AgentBuilderEditorColumn — childrenDisabled composes streaming and canEditAgent', () => {
	it('Agent tab child panels see disabled=true when canEditAgent is false', async () => {
		const { default: AgentBuilderEditorColumn } = await import(
			'../components/AgentBuilderEditorColumn.vue'
		);

		const wrapper = mount(AgentBuilderEditorColumn, {
			props: {
				activeMainTab: 'agent',
				mainTabOptions: [
					{ label: 'Build', value: 'agent' },
					{ label: 'Sessions', value: 'sessions' },
					{ label: 'Settings', value: 'settings' },
				],
				localConfig: {} as never,
				agent: null,
				projectId: 'p1',
				agentId: 'a1',
				agentFiles: [],
				agentFilesLoading: false,
				agentFilesUploading: false,
				agentCollections: [],
				agentCollectionsLoading: false,
				knowledgeStorage: {
					state: 'ok',
					ownBytes: 0,
					collectionsBytes: 0,
					usedBytes: 0,
					limitBytes: 100,
					availableBytes: 100,
				},
				loadAgentFileContent: vi.fn(),
				knowledgeBaseEnabled: true,
				appliedSkills: [],
				connectedTriggers: [],
				canEditAgent: false, // <<< Agent is read only
				executionsDescription: '',
			},
			global: {
				plugins: [createTestingPinia({ createSpy: vi.fn })],
				stubs: {
					N8nCard: { template: '<div><slot /></div>' },
					N8nButton: { template: '<button><slot /><slot name="icon" /></button>' },
					N8nIcon: { template: '<span />', props: ['icon', 'size'] },
					N8nIconButton: { template: '<button />' },
					N8nOption: { template: '<div />', props: ['value', 'label', 'disabled'] },
					N8nScrollArea: { template: '<div><slot /></div>' },
					N8nSelect: { template: '<div><slot /></div>', props: ['modelValue', 'disabled'] },
					N8nSwitch: { template: '<button />', props: ['modelValue', 'disabled'] },
					N8nTabs: { template: '<div />', props: ['modelValue', 'options'] },
					N8nText: { template: '<span><slot /></span>' },
					N8nTooltip: { template: '<div><slot /></div>' },
					AgentIdentityHeader: {
						name: 'AgentIdentityHeader',
						template: '<div data-testid="stub-identity" />',
						props: ['config', 'disabled'],
					},
					AgentInfoPanel: {
						name: 'AgentInfoPanel',
						template: '<div data-testid="stub-info" />',
						props: ['config', 'disabled', 'embedded'],
					},
					AgentMemoryPanel: {
						name: 'AgentMemoryPanel',
						template: '<div data-testid="stub-memory" />',
						props: ['config', 'disabled', 'embedded'],
					},
					AgentFilesPanel: {
						name: 'AgentFilesPanel',
						template: '<div data-testid="stub-files" />',
						props: ['files', 'disabled', 'loading', 'uploading'],
					},
					AgentAdvancedPanel: {
						name: 'AgentAdvancedPanel',
						template: '<div data-testid="stub-advanced" />',
						props: ['config', 'disabled', 'collapsible'],
					},
					AgentCapabilitiesSection: {
						name: 'AgentCapabilitiesSection',
						template: '<div data-testid="stub-capabilities" />',
						props: [
							'config',
							'tools',
							'customTools',
							'skills',
							'connectedTriggers',
							'disabled',
							'projectId',
							'agentId',
							'isPublished',
							'taskRefs',
							'reloadKey',
						],
					},
					AgentSessionsListView: { template: '<div />' },
					AgentPanelHeader: { template: '<div />', props: ['title', 'description'] },
				},
			},
		});

		expect(wrapper.findComponent({ name: 'AgentIdentityHeader' }).props('disabled')).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentInfoPanel' }).props('disabled')).toBe(true);
		expect(wrapper.getComponent({ name: 'AgentTriggersSection' }).props('disabled')).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentCapabilitiesSection' }).props('disabled')).toBe(
			true,
		);
		expect(wrapper.findComponent({ name: 'AgentMemoryPanel' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentAdvancedPanel' }).exists()).toBe(false);
	});

	it('Settings tab child panels see disabled=true when canEditAgent is false', async () => {
		const { default: AgentBuilderEditorColumn } = await import(
			'../components/AgentBuilderEditorColumn.vue'
		);

		const wrapper = mount(AgentBuilderEditorColumn, {
			props: {
				activeMainTab: 'settings',
				mainTabOptions: [
					{ label: 'Build', value: 'agent' },
					{ label: 'Sessions', value: 'sessions' },
					{ label: 'Settings', value: 'settings' },
				],
				localConfig: {} as never,
				agent: null,
				projectId: 'p1',
				agentId: 'a1',
				agentFiles: [],
				agentFilesLoading: false,
				agentFilesUploading: false,
				agentCollections: [],
				agentCollectionsLoading: false,
				knowledgeStorage: {
					state: 'ok',
					ownBytes: 0,
					collectionsBytes: 0,
					usedBytes: 0,
					limitBytes: 100,
					availableBytes: 100,
				},
				loadAgentFileContent: vi.fn(),
				knowledgeBaseEnabled: true,
				appliedSkills: [],
				connectedTriggers: [],
				canEditAgent: false,
				executionsDescription: '',
			},
			global: {
				plugins: [createTestingPinia({ createSpy: vi.fn })],
				stubs: {
					N8nCard: { template: '<div><slot /></div>' },
					N8nIcon: { template: '<span />', props: ['icon', 'size'] },
					N8nIconButton: { template: '<button />' },
					N8nOption: { template: '<div />', props: ['value', 'label', 'disabled'] },
					N8nScrollArea: { template: '<div><slot /></div>' },
					N8nSelect: { template: '<div><slot /></div>', props: ['modelValue', 'disabled'] },
					N8nSwitch: { template: '<button />', props: ['modelValue', 'disabled'] },
					N8nTabs: { template: '<div />', props: ['modelValue', 'options'] },
					N8nText: { template: '<span><slot /></span>' },
					N8nTooltip: { template: '<div><slot /></div>' },
					AgentSubAgentsPanel: {
						name: 'AgentSubAgentsPanel',
						template: '<div data-testid="stub-sub-agents" />',
						props: ['config', 'disabled', 'projectId', 'agentId'],
					},
					AgentMemoryPanel: {
						name: 'AgentMemoryPanel',
						template: '<div data-testid="stub-memory" />',
						props: ['config', 'disabled', 'embedded'],
					},
					AgentAdvancedPanel: {
						name: 'AgentAdvancedPanel',
						template: '<div data-testid="stub-advanced" />',
						props: ['config', 'disabled', 'collapsible'],
					},
					AgentPanelHeader: { template: '<div />', props: ['title', 'description'] },
				},
			},
		});

		expect(wrapper.findComponent({ name: 'AgentSubAgentsPanel' }).props('disabled')).toBe(true);
		expect(wrapper.findComponent({ name: 'AgentMemoryPanel' }).exists()).toBe(false);
		expect(wrapper.findComponent({ name: 'AgentAdvancedPanel' }).props('disabled')).toBe(true);
	});
});

const REDESIGN_PANEL_ORDER = [
	'agent-triggers-panel',
	'agent-info-panel',
	'agent-skills-panel',
	'agent-capabilities-panel',
	'agent-memory-panel',
];

const DEFAULT_PANEL_ORDER = [
	'agent-info-panel',
	'agent-skills-panel',
	'agent-triggers-panel',
	'agent-capabilities-panel',
	'agent-memory-panel',
];

const REDESIGN_SUB_SECTIONS_PANEL_ORDER = [
	'agent-triggers-panel',
	'agent-info-panel',
	'agent-capabilities-panel',
	'agent-memory-panel',
];

const DEFAULT_SUB_SECTIONS_PANEL_ORDER = [
	'agent-info-panel',
	'agent-triggers-panel',
	'agent-capabilities-panel',
	'agent-memory-panel',
];

const ALL_PANEL_IDS = [...REDESIGN_PANEL_ORDER];

describe('AgentBuilderEditorColumn — Agent tab panel order', () => {
	it.each([
		{ flag: true, subSections: false, expected: REDESIGN_PANEL_ORDER },
		{ flag: false, subSections: false, expected: DEFAULT_PANEL_ORDER },
		{ flag: true, subSections: true, expected: REDESIGN_SUB_SECTIONS_PANEL_ORDER },
		{ flag: false, subSections: true, expected: DEFAULT_SUB_SECTIONS_PANEL_ORDER },
	])(
		'renders panels in order when the trigger redesign flag is $flag and capability sub-sections is $subSections',
		async ({ flag, subSections, expected }) => {
			triggerRedesignFlag.value = flag;
			capabilitiesSubSectionsFlag.value = subSections;

			const { default: AgentBuilderEditorColumn } = await import(
				'../components/AgentBuilderEditorColumn.vue'
			);

			const wrapper = mount(AgentBuilderEditorColumn, {
				props: {
					activeMainTab: 'agent',
					mainTabOptions: [{ label: 'Build', value: 'agent' }],
					localConfig: {} as never,
					agent: null,
					projectId: 'p1',
					agentId: 'a1',
					agentFiles: [],
					agentFilesLoading: false,
					agentFilesUploading: false,
					agentCollections: [],
					agentCollectionsLoading: false,
					knowledgeStorage: {
						state: 'ok',
						ownBytes: 0,
						collectionsBytes: 0,
						usedBytes: 0,
						limitBytes: 100,
						availableBytes: 100,
					},
					loadAgentFileContent: vi.fn(),
					knowledgeBaseEnabled: true,
					appliedSkills: [],
					connectedTriggers: [],
					canEditAgent: true,
					executionsDescription: '',
				},
				global: {
					plugins: [createTestingPinia({ createSpy: vi.fn })],
					stubs: {
						N8nTabs: { template: '<div />', props: ['modelValue', 'options'] },
						AgentIdentityHeader: { template: '<div />' },
						AgentTestButton: { template: '<div />' },
						AgentInfoPanel: { template: '<div data-testid="agent-info-panel" />' },
						AgentTriggersSection: { template: '<div />' },
						AgentSkillsSection: { template: '<div />' },
						AgentCapabilitiesSection: { template: '<div />' },
						AgentMemoryPanel: { template: '<div data-testid="agent-memory-panel" />' },
					},
				},
			});

			const tabContent = wrapper.get('[data-testid="agent-tab-content"]');
			const selector = ALL_PANEL_IDS.map((id) => `[data-testid="${id}"]`).join(',');
			/** querySelectorAll returns matches in document (tree) order. */
			const renderedOrder = Array.from(tabContent.element.querySelectorAll(selector)).map((el) =>
				el.getAttribute('data-testid'),
			);

			expect(renderedOrder).toEqual(expected);
		},
	);
});
