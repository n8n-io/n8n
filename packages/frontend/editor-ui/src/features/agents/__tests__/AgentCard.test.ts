/* eslint-disable import-x/no-extraneous-dependencies, @typescript-eslint/no-unsafe-assignment -- test-only patterns: @vue/test-utils is a transitive devDep, mock reads */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import { N8nPlugin } from '@n8n/design-system/plugin';
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import type { AgentListItem } from '../agent.types';

const { deleteAgentMock, openAgentConfirmationModalMock, archiveMock, unarchiveMock } = vi.hoisted(
	() => ({
		deleteAgentMock: vi.fn().mockResolvedValue(undefined),
		openAgentConfirmationModalMock: vi.fn(),
		archiveMock: vi.fn(),
		unarchiveMock: vi.fn(),
	}),
);

vi.mock('../composables/useAgentArchive', () => ({
	useAgentArchive: () => ({ archive: archiveMock, unarchive: unarchiveMock }),
}));

vi.mock('../composables/useAgentApi', () => ({
	deleteAgent: deleteAgentMock,
}));

vi.mock('../composables/useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal: openAgentConfirmationModalMock }),
}));

vi.mock('../composables/useAgentPublish', () => ({
	useAgentPublish: () => ({ publish: vi.fn(), unpublish: vi.fn() }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {} }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string) => {
			if (key === 'agents.new.defaultName') return 'Untitled';
			if (key === 'projects.menu.personal') return 'Personal';
			return key;
		},
	}),
}));

const favoritesStoreMock = {
	isFavorite: vi.fn(() => false),
	toggleFavorite: vi.fn().mockResolvedValue(undefined),
	removeFavoriteLocally: vi.fn(),
};

vi.mock('@/app/stores/favorites.store', () => ({
	useFavoritesStore: () => favoritesStoreMock,
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({ personalProject: { id: 'personal-project' } }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: vi.fn() }),
}));

// MCP inactive by default so the pre-existing action-list assertions are
// unaffected; MCP-specific tests flip these.
const settingsStoreMock = {
	isModuleActive: vi.fn(() => false),
	moduleSettings: { mcp: { mcpAccessEnabled: false } } as {
		mcp: { mcpAccessEnabled: boolean };
	},
};

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => settingsStoreMock,
}));

const mcpStoreMock = {
	toggleAgentMcpAccess: vi.fn().mockResolvedValue({ updatedCount: 1 }),
};

const trackMcpAccessEnabledForAgentMock = vi.fn();

vi.mock('@n8n/frontend-module-mcp', async (importOriginal) => ({
	...(await importOriginal()),
	useMCPStore: () => mcpStoreMock,
	useMcp: () => ({ trackMcpAccessEnabledForAgent: trackMcpAccessEnabledForAgentMock }),
}));

function enableMcp() {
	settingsStoreMock.isModuleActive.mockReturnValue(true);
	settingsStoreMock.moduleSettings.mcp.mcpAccessEnabled = true;
}

const agentPermissionsMock = {
	canCreate: ref(true),
	canUpdate: ref(true),
	canDelete: ref(true),
	canPublish: ref(true),
	canUnpublish: ref(true),
	canExecute: ref(true),
};

vi.mock('../composables/useAgentPermissions', () => ({
	useAgentPermissions: () => agentPermissionsMock,
}));

const talkToAgentMock = {
	isTalkToAgentEnabled: ref(false),
	agentChatHref: (agentId: string) => `/assistant/agents/${agentId}`,
};

vi.mock('../composables/useTalkToAgent', () => ({
	useTalkToAgent: () => talkToAgentMock,
}));

// First mount eats the SFC transform cost for AgentCard + deps; give the
// whole suite headroom.
vi.setConfig({ testTimeout: 30_000 });

const STUBS = {
	N8nCard: {
		template:
			'<div data-test-id="agent-card"><slot name="header" /><slot /><slot name="append" /></div>',
	},
	N8nText: { template: '<div :data-test-id="$attrs[\'data-test-id\']"><slot /></div>' },
	N8nBadge: {
		template: '<span :data-test-id="$attrs[\'data-test-id\']"><slot /></span>',
		props: ['theme', 'bold'],
	},
	PublicationIndicator: {
		template: '<span :data-variant="variant">{{ label }}</span>',
		props: ['label', 'variant'],
	},
	ActionDropdown: {
		name: 'ActionDropdown',
		template:
			'<div :data-test-id="$attrs[\'data-test-id\']"><button v-for="a in items" :key="a.id" :data-action="a.id" @click="$emit(\'select\', a.id)">{{ a.label }}</button></div>',
		props: ['items', 'modal'],
		emits: ['select'],
	},
	TimeAgo: { template: '<span />' },
};

function createAgent(overrides: Partial<AgentListItem> = {}): AgentListItem {
	return {
		id: 'agent-1',
		name: 'My Agent',
		projectId: 'project-1',
		project: null,
		availableInMCP: false,
		isArchived: false,
		createdAt: '2026-01-01T00:00:00Z',
		updatedAt: '2026-01-01T00:00:00Z',
		versionId: 'v1',
		activeVersionId: null,
		personalisation: null,
		hasConfig: false,
		...overrides,
	};
}

async function renderComponent(agent: AgentListItem = createAgent(), showOwnershipBadge = false) {
	const { default: AgentCard } = await import('../components/AgentCard.vue');
	return mount(AgentCard, {
		props: { agent, projectId: 'project-1', showOwnershipBadge },
		global: { plugins: [N8nPlugin], stubs: STUBS },
	});
}

describe('AgentCard', () => {
	beforeEach(() => {
		agentPermissionsMock.canUpdate.value = true;
		agentPermissionsMock.canDelete.value = true;
		agentPermissionsMock.canPublish.value = true;
		agentPermissionsMock.canUnpublish.value = true;
		favoritesStoreMock.isFavorite.mockReturnValue(false);
		favoritesStoreMock.toggleFavorite.mockClear();
		favoritesStoreMock.removeFavoriteLocally.mockClear();
		deleteAgentMock.mockClear();
		openAgentConfirmationModalMock.mockClear();
		settingsStoreMock.isModuleActive.mockReturnValue(false);
		settingsStoreMock.moduleSettings.mcp.mcpAccessEnabled = false;
		mcpStoreMock.toggleAgentMcpAccess.mockClear();
		trackMcpAccessEnabledForAgentMock.mockClear();
	});

	it('styles the default Untitled name as a placeholder', async () => {
		const wrapper = await renderComponent(createAgent({ name: 'Untitled' }));
		const name = wrapper.find('[data-test-id="agent-card-name"]');

		expect(name.text()).toContain('Untitled');
		expect(name.classes().some((className) => className.includes('untitledName'))).toBe(true);
	});

	it('keeps a named agent title in the normal heading style', async () => {
		const wrapper = await renderComponent(createAgent({ name: 'My Agent' }));
		const name = wrapper.find('[data-test-id="agent-card-name"]');

		expect(name.classes().some((className) => className.includes('untitledName'))).toBe(false);
	});

	it('hides the read-only badge when canUpdate is true', async () => {
		const wrapper = await renderComponent();
		expect(wrapper.find('[data-test-id="agent-card-readonly-badge"]').exists()).toBe(false);
	});

	it('shows the read-only badge when canUpdate is false', async () => {
		agentPermissionsMock.canUpdate.value = false;
		const wrapper = await renderComponent();

		const badge = wrapper.find('[data-test-id="agent-card-readonly-badge"]');
		expect(badge.exists()).toBe(true);
		expect(badge.text()).toBe('agents.list.readonly');
	});

	it.each<{
		label: string;
		project: NonNullable<AgentListItem['project']>;
		text: string;
		icon: { type: string; value: string };
	}>([
		{
			label: 'a team project',
			project: {
				id: 'project-1',
				name: 'Support Team',
				type: 'team',
				icon: { type: 'icon', value: 'star' },
			},
			text: 'Support Team',
			icon: { type: 'icon', value: 'star' },
		},
		{
			label: 'the current user’s personal space',
			project: { id: 'personal-project', name: 'Test User', type: 'personal', icon: null },
			text: 'Personal',
			icon: { type: 'icon', value: 'user' },
		},
		{
			label: 'another user’s personal space',
			project: {
				id: 'other-personal-project',
				name: 'Another User <user@example.com>',
				type: 'personal',
				icon: null,
			},
			text: 'Another User',
			icon: { type: 'icon', value: 'user' },
		},
	])('identifies $label on an overview card', async ({ project, text, icon }) => {
		const wrapper = await renderComponent(createAgent({ project }), true);

		expect(wrapper.get('[data-test-id="card-badge"]').text()).toBe(text);
		expect(wrapper.findComponent(ProjectIcon).props('icon')).toEqual(icon);
	});

	it.each([undefined, null])(
		'hides the ownership badge when project metadata is %s',
		async (project) => {
			const wrapper = await renderComponent(
				createAgent({ project: project as AgentListItem['project'] }),
				true,
			);

			expect(wrapper.find('[data-test-id="card-badge"]').exists()).toBe(false);
			expect(wrapper.get('[data-test-id="agent-card-name"]').text()).toBe('My Agent');
		},
	);

	it('hides the ownership badge on a project card', async () => {
		const wrapper = await renderComponent(
			createAgent({ project: { id: 'project-1', name: 'Support Team', type: 'team', icon: null } }),
		);

		expect(wrapper.find('[data-test-id="card-badge"]').exists()).toBe(false);
	});

	it('starts a new test from the dedicated flask button', async () => {
		const wrapper = await renderComponent();

		expect(wrapper.find('[data-action="newChat"]').exists()).toBe(false);
		const button = wrapper.find('[data-test-id="agent-card-new-chat"]');
		expect(button.attributes('aria-label')).toBe('agents.list.actions.newTest');
		expect(button.find('[data-icon="flask-conical"]').exists()).toBe(true);
		await button.trigger('click');

		expect(wrapper.emitted('new-chat')).toEqual([['agent-1', 'project-1']]);
	});

	it('keeps the actions menu non-modal', async () => {
		const wrapper = await renderComponent();

		expect(wrapper.getComponent({ name: 'ActionDropdown' }).props('modal')).toBe(false);
	});

	it('shows only the favorite toggle when no scopes grant publish or delete', async () => {
		agentPermissionsMock.canDelete.value = false;
		agentPermissionsMock.canPublish.value = false;
		agentPermissionsMock.canUnpublish.value = false;
		const wrapper = await renderComponent();

		expect(wrapper.find('[data-test-id="agent-card-actions"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="toggleFavorite"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="publish"]').exists()).toBe(false);
		expect(wrapper.find('[data-action="unpublish"]').exists()).toBe(false);
		expect(wrapper.find('[data-action="archive"]').exists()).toBe(false);
	});

	it('shows Publish + Archive on an unpublished agent with full scopes', async () => {
		const wrapper = await renderComponent(createAgent({ activeVersionId: null }));

		expect(wrapper.find('[data-action="publish"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="archive"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="delete"]').exists()).toBe(false);
		expect(wrapper.find('[data-action="unpublish"]').exists()).toBe(false);
	});

	it('shows Unpublish + Archive on a published agent with full scopes', async () => {
		const wrapper = await renderComponent(createAgent({ activeVersionId: 'v1' }));

		expect(wrapper.find('[data-action="unpublish"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="archive"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="publish"]').exists()).toBe(false);
	});

	it('shows only favorite, Delete and Unarchive on an archived agent', async () => {
		enableMcp();
		const wrapper = await renderComponent(createAgent({ isArchived: true }));

		const actions = wrapper.findAll('[data-action]').map((a) => a.attributes('data-action'));
		expect(actions).toEqual(['toggleFavorite', 'delete', 'unarchive']);
		expect(wrapper.find('[data-test-id="agent-card-archived"]').exists()).toBe(true);
		expect(wrapper.find('[data-test-id="agent-card-new-chat"]').exists()).toBe(false);
	});

	it('hides Delete and Unarchive on an archived agent without the delete scope', async () => {
		agentPermissionsMock.canDelete.value = false;
		const wrapper = await renderComponent(createAgent({ isArchived: true }));

		const actions = wrapper.findAll('[data-action]').map((a) => a.attributes('data-action'));
		expect(actions).toEqual(['toggleFavorite']);
	});

	it('emits archived with the updated agent after a successful archive', async () => {
		const updated = createAgent({ isArchived: true });
		archiveMock.mockResolvedValueOnce(updated);
		const wrapper = await renderComponent();

		await wrapper.find('[data-action="archive"]').trigger('click');
		await flushPromises();

		expect(wrapper.emitted('archived')).toEqual([[updated]]);
	});

	it('emits unarchived with the updated agent after a successful unarchive', async () => {
		const updated = createAgent();
		unarchiveMock.mockResolvedValueOnce(updated);
		const wrapper = await renderComponent(createAgent({ isArchived: true }));

		await wrapper.find('[data-action="unarchive"]').trigger('click');
		await flushPromises();

		expect(wrapper.emitted('unarchived')).toEqual([[updated]]);
	});

	it('shows only Archive (no leading divider) when only canDelete is granted', async () => {
		agentPermissionsMock.canPublish.value = false;
		agentPermissionsMock.canUnpublish.value = false;
		const wrapper = await renderComponent();

		expect(wrapper.find('[data-action="archive"]').exists()).toBe(true);
		expect(wrapper.find('[data-action="publish"]').exists()).toBe(false);
		expect(wrapper.find('[data-action="unpublish"]').exists()).toBe(false);
	});

	it('hides Publish action when canPublish is false on an unpublished agent', async () => {
		agentPermissionsMock.canPublish.value = false;
		const wrapper = await renderComponent(createAgent({ activeVersionId: null }));

		expect(wrapper.find('[data-action="publish"]').exists()).toBe(false);
		expect(wrapper.find('[data-action="archive"]').exists()).toBe(true);
	});

	it('shows the favorite toggle action labeled "add" when the agent is not favorited', async () => {
		favoritesStoreMock.isFavorite.mockReturnValue(false);
		const wrapper = await renderComponent();

		expect(favoritesStoreMock.isFavorite).toHaveBeenCalledWith('agent-1', 'agent');
		const toggle = wrapper.find('[data-action="toggleFavorite"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.text()).toBe('favorites.add');
	});

	it('shows the favorite toggle action labeled "remove" when the agent is favorited', async () => {
		favoritesStoreMock.isFavorite.mockReturnValue(true);
		const wrapper = await renderComponent();

		const toggle = wrapper.find('[data-action="toggleFavorite"]');
		expect(toggle.exists()).toBe(true);
		expect(toggle.text()).toBe('favorites.remove');
	});

	it('toggles the favorite via the store when the toggle action is selected', async () => {
		favoritesStoreMock.isFavorite.mockReturnValue(false);
		const wrapper = await renderComponent();

		await wrapper.find('[data-action="toggleFavorite"]').trigger('click');

		expect(favoritesStoreMock.toggleFavorite).toHaveBeenCalledWith('agent-1', 'agent');
	});

	it('removes the agent from local favorites after a successful delete', async () => {
		openAgentConfirmationModalMock.mockResolvedValue('confirm');
		const wrapper = await renderComponent(createAgent({ isArchived: true }));

		await wrapper.find('[data-action="delete"]').trigger('click');

		expect(deleteAgentMock).toHaveBeenCalledWith({}, 'project-1', 'agent-1');
		expect(favoritesStoreMock.removeFavoriteLocally).toHaveBeenCalledWith('agent-1', 'agent');
		expect(wrapper.emitted('deleted')).toEqual([['agent-1']]);
	});

	it('hides the MCP action when instance MCP access is disabled', async () => {
		const wrapper = await renderComponent();

		expect(wrapper.find('[data-action="toggleMCPAccess"]').exists()).toBe(false);
	});

	it('offers to enable MCP access on an unexposed agent when MCP is on', async () => {
		enableMcp();
		const wrapper = await renderComponent(createAgent({ availableInMCP: false }));

		const action = wrapper.find('[data-action="toggleMCPAccess"]');
		expect(action.exists()).toBe(true);
		expect(action.text()).toBe('agents.list.actions.enableMCPAccess');
	});

	it('offers to disable MCP access on an available agent', async () => {
		enableMcp();
		const wrapper = await renderComponent(createAgent({ availableInMCP: true }));

		expect(wrapper.find('[data-action="toggleMCPAccess"]').text()).toBe(
			'agents.list.actions.disableMCPAccess',
		);
	});

	it('shows the MCP indicator only when the agent is not archived', async () => {
		enableMcp();
		const available = await renderComponent(createAgent({ availableInMCP: true }));
		expect(available.find('[data-test-id="agent-card-mcp"]').exists()).toBe(true);

		const archived = await renderComponent(createAgent({ availableInMCP: true, isArchived: true }));
		expect(archived.find('[data-test-id="agent-card-mcp"]').exists()).toBe(false);
	});

	it('hides the MCP action without agent update permission', async () => {
		enableMcp();
		agentPermissionsMock.canUpdate.value = false;
		const wrapper = await renderComponent();

		expect(wrapper.find('[data-action="toggleMCPAccess"]').exists()).toBe(false);
	});

	it('toggles agent MCP access via the store and tracks the enablement', async () => {
		enableMcp();
		const wrapper = await renderComponent(createAgent({ availableInMCP: false }));

		await wrapper.find('[data-action="toggleMCPAccess"]').trigger('click');

		expect(mcpStoreMock.toggleAgentMcpAccess).toHaveBeenCalledWith('agent-1', true);
		expect(trackMcpAccessEnabledForAgentMock).toHaveBeenCalledWith('agent-1');
	});

	it('uses refreshed MCP availability after an optimistic toggle', async () => {
		enableMcp();
		const wrapper = await renderComponent(createAgent({ availableInMCP: true }));

		await wrapper.find('[data-action="toggleMCPAccess"]').trigger('click');
		expect(wrapper.find('[data-action="toggleMCPAccess"]').text()).toBe(
			'agents.list.actions.enableMCPAccess',
		);

		await wrapper.setProps({ agent: createAgent({ availableInMCP: true }) });

		expect(wrapper.find('[data-action="toggleMCPAccess"]').text()).toBe(
			'agents.list.actions.disableMCPAccess',
		);
	});

	describe('talk to your agent (n8n Chat variant C)', () => {
		beforeEach(() => {
			talkToAgentMock.isTalkToAgentEnabled.value = false;
		});

		it('is hidden outside variant C', async () => {
			const wrapper = await renderComponent(
				createAgent({ activeVersionId: 'v1', publishedIncludesN8nChat: true }),
			);
			expect(wrapper.find('[data-test-id="agent-card-talk-to-agent"]').exists()).toBe(false);
		});

		it('links to the agent chat page in a new tab for a published agent in variant C', async () => {
			talkToAgentMock.isTalkToAgentEnabled.value = true;
			const wrapper = await renderComponent(
				createAgent({ activeVersionId: 'v1', publishedIncludesN8nChat: true }),
			);

			const link = wrapper.find('[data-test-id="agent-card-talk-to-agent"]');
			expect(link.element.tagName).toBe('A');
			expect(link.attributes('href')).toBe('/assistant/agents/agent-1');
			expect(link.attributes('target')).toBe('_blank');
			expect(link.attributes('aria-disabled')).toBeUndefined();
		});

		it('hides the chat action when neither the draft nor the published version has Chat', async () => {
			talkToAgentMock.isTalkToAgentEnabled.value = true;
			const wrapper = await renderComponent(
				createAgent({
					activeVersionId: 'v1',
					draftIncludesN8nChat: false,
					publishedIncludesN8nChat: false,
				}),
			);

			expect(wrapper.find('[data-test-id="agent-card-talk-to-agent"]').exists()).toBe(false);
		});

		it.each([false, undefined])(
			'is a focusable disabled button when only the draft has Chat (published: %s)',
			async (publishedIncludesN8nChat) => {
				talkToAgentMock.isTalkToAgentEnabled.value = true;
				const wrapper = await renderComponent(
					createAgent({
						activeVersionId: 'v1',
						versionId: 'v2',
						draftIncludesN8nChat: true,
						publishedIncludesN8nChat,
					}),
				);

				const button = wrapper.find('[data-test-id="agent-card-talk-to-agent"]');
				expect(button.element.tagName).toBe('BUTTON');
				expect(button.attributes('href')).toBeUndefined();
				// Focusable (no native disabled), but announced as disabled.
				expect(button.attributes('disabled')).toBeUndefined();
				expect(button.attributes('aria-disabled')).toBe('true');

				// The reason is linked with aria-describedby, for screen readers.
				const hint = wrapper.find(`#${button.attributes('aria-describedby')}`);
				expect(hint.text()).toBe('agents.list.actions.talkToAgent.unavailable');
			},
		);

		it('is hidden without the execute permission, which the chat page needs', async () => {
			talkToAgentMock.isTalkToAgentEnabled.value = true;
			agentPermissionsMock.canExecute.value = false;
			const wrapper = await renderComponent(
				createAgent({ activeVersionId: 'v1', publishedIncludesN8nChat: true }),
			);
			agentPermissionsMock.canExecute.value = true;

			expect(wrapper.find('[data-test-id="agent-card-talk-to-agent"]').exists()).toBe(false);
		});

		it('is hidden for an unpublished or archived agent', async () => {
			talkToAgentMock.isTalkToAgentEnabled.value = true;
			const unpublished = await renderComponent(
				createAgent({ activeVersionId: null, draftIncludesN8nChat: true }),
			);
			expect(unpublished.find('[data-test-id="agent-card-talk-to-agent"]').exists()).toBe(false);

			const archived = await renderComponent(
				createAgent({ activeVersionId: 'v1', isArchived: true, publishedIncludesN8nChat: true }),
			);
			expect(archived.find('[data-test-id="agent-card-talk-to-agent"]').exists()).toBe(false);
		});
	});

	describe('publication indicator', () => {
		const findIndicator = (wrapper: Awaited<ReturnType<typeof renderComponent>>) =>
			wrapper.find('[data-test-id="agent-card-publish-indicator"]');

		it('is hidden on an unpublished agent', async () => {
			const wrapper = await renderComponent(createAgent({ activeVersionId: null }));

			expect(findIndicator(wrapper).exists()).toBe(false);
		});

		it('shows Published with a success dot when the draft matches the published version', async () => {
			const wrapper = await renderComponent(
				createAgent({ versionId: 'v1', activeVersionId: 'v1' }),
			);

			const indicator = findIndicator(wrapper);
			expect(indicator.text()).toBe('agents.list.published');
			expect(indicator.attributes('data-state')).toBe('published');
			expect(indicator.attributes('data-variant')).toBe('success');
		});

		it('shows Changes to publish with a warning dot when the draft differs from the published version', async () => {
			const wrapper = await renderComponent(
				createAgent({ versionId: 'v2', activeVersionId: 'v1' }),
			);

			const indicator = findIndicator(wrapper);
			expect(indicator.text()).toBe('agents.list.changesToPublish');
			expect(indicator.attributes('data-state')).toBe('changes-to-publish');
			expect(indicator.attributes('data-variant')).toBe('warning');
		});

		it('returns to Published after the agent is republished', async () => {
			const wrapper = await renderComponent(
				createAgent({ versionId: 'v2', activeVersionId: 'v1' }),
			);

			await wrapper.setProps({
				agent: createAgent({ versionId: 'v2', activeVersionId: 'v2' }),
			});

			const indicator = findIndicator(wrapper);
			expect(indicator.text()).toBe('agents.list.published');
			expect(indicator.attributes('data-variant')).toBe('success');
		});

		it('shows skill-only changes without a new agent version', async () => {
			const wrapper = await renderComponent(
				createAgent({
					versionId: 'v1',
					activeVersionId: 'v1',
					skillVersions: { tone: { draft: 2, published: 1, latest: 2, pinned: false } },
				}),
			);
			expect(findIndicator(wrapper).attributes('data-state')).toBe('changes-to-publish');
		});
	});
});
