/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor } from '@testing-library/vue';
import AgentSelectorParameterInput, { type Props } from './AgentSelectorParameterInput.vue';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, type MockedStore } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

const { listAgentsPage, listAgentsPageGlobal, getAgent } = vi.hoisted(() => ({
	listAgentsPage: vi.fn(),
	listAgentsPageGlobal: vi.fn(),
	getAgent: vi.fn(),
}));

const { routerPush } = vi.hoisted(() => ({
	routerPush: vi.fn(),
}));

const flushPromises = async () => await new Promise(setImmediate);

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	listAgentsPage,
	listAgentsPageGlobal,
	getAgent,
}));

vi.mock('@/app/composables/useDocumentVisibility', () => ({
	useDocumentVisibility: () => ({ onDocumentVisible: vi.fn() }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: vi.fn() }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '', pushRef: '' } }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: routerPush,
		resolve: vi.fn().mockReturnValue({ href: '/projects/proj-1/agents/v2/agent-1' }),
	}),
	useRoute: () => ({ params: {} }),
	RouterLink: vi.fn(),
}));

const renderComponent = createComponentRenderer(AgentSelectorParameterInput);

let projectsStore: MockedStore<typeof useProjectsStore>;

const baseParameter = {
	displayName: 'Agent',
	type: 'agentSelector' as const,
	name: 'agentId',
	default: '',
};

function makeProps(overrides: Partial<Props> = {}): Props {
	return {
		modelValue: { __rl: true, value: '', mode: 'list' },
		path: '',
		parameter: baseParameter,
		...overrides,
	};
}

describe('AgentSelectorParameterInput', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({}));

		projectsStore = mockedStore(useProjectsStore);
		projectsStore.isTeamProjectFeatureEnabled = false;
		projectsStore.currentProjectId = 'proj-1';

		listAgentsPage.mockResolvedValue({ count: 0, data: [] });
		listAgentsPageGlobal.mockResolvedValue({ count: 0, data: [] });
		getAgent.mockResolvedValue({ id: 'agent-1', name: 'Fresh Name', projectId: 'proj-1' });
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it.each([undefined, 'Previously selected agent'])(
		'hides setup markers while preserving the cached name: %s',
		async (cachedResultName) => {
			const view = renderComponent({
				props: makeProps({
					modelValue: {
						__rl: true,
						mode: 'list',
						value: '<__PLACEHOLDER_VALUE__Choose an agent__>',
						cachedResultName,
					},
				}),
			});
			await flushPromises();
			const input = view.getByRole('textbox');
			expect(input).not.toHaveDisplayValue(/__PLACEHOLDER_VALUE__/);
			expect(input).toHaveValue(cachedResultName ?? '');
			expect(getAgent).not.toHaveBeenCalled();
			expect(view.queryByTestId('rlc-open-resource-link')).not.toBeInTheDocument();
			expect(view.emitted('update:modelValue')).toBeUndefined();
		},
	);

	it('closes with Escape and reopens its agent list', async () => {
		listAgentsPage.mockResolvedValue({
			count: 1,
			data: [{ id: 'agent-choice', name: 'Agent option', projectId: 'proj-1' }],
		});
		const view = renderComponent({ props: makeProps() });
		await flushPromises();
		await userEvent.click(view.getByTestId('rlc-input'));
		expect(await view.findByText('Agent option')).toBeVisible();
		await userEvent.click(view.getByTestId('rlc-search'));
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(view.queryByText('Agent option')).toBeNull());
		await userEvent.click(view.getByTestId('rlc-input'));
		expect(await view.findByText('Agent option')).toBeVisible();
	});

	it('toggles the list from the chevron and leaves outside dismissal available', async () => {
		listAgentsPage.mockResolvedValue({
			count: 1,
			data: [{ id: 'agent-chevron', name: 'Chevron agent', projectId: 'proj-1' }],
		});

		const view = renderComponent({ props: makeProps() });
		await flushPromises();

		const trigger = view.getByRole('button', { name: 'Show options' });
		const icon = trigger.querySelector('svg');
		if (!icon) throw new Error('Chevron icon was not rendered');

		// Click the nested SVG to exercise the click-outside exclusion.
		await userEvent.click(icon);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(await view.findByText('Chevron agent')).toBeVisible();

		// A second chevron click closes the list.
		const expandedIcon = trigger.querySelector('svg');
		if (!expandedIcon) throw new Error('Chevron icon was not rendered');
		await userEvent.click(expandedIcon);

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));

		// Reopen before checking dismissal from outside the control.
		const closedIcon = trigger.querySelector('svg');
		if (!closedIcon) throw new Error('Chevron icon was not rendered');
		await userEvent.click(closedIcon);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');
		expect(await view.findByText('Chevron agent')).toBeVisible();

		await userEvent.click(document.body);

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
	});

	it.each(['{Enter}', ' '])('opens from the chevron with keyboard input %s', async (key) => {
		const view = renderComponent({ props: makeProps() });
		await flushPromises();

		const trigger = view.getByRole('button', { name: 'Show options' });

		trigger.focus();
		await userEvent.keyboard(key);

		expect(trigger).toHaveAttribute('aria-expanded', 'true');

		// Searchable lists move focus to the search field when they open.
		trigger.focus();
		await userEvent.keyboard(' ');

		await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'false'));
	});

	describe('keyboard and focus handling', () => {
		const renderOpenable = async (props: Partial<Props> = {}) => {
			listAgentsPage.mockResolvedValue({
				count: 1,
				data: [{ id: 'agent-key', name: 'Keyboard agent', projectId: 'proj-1' }],
			});
			const view = renderComponent({ props: makeProps(props) });
			await flushPromises();
			return view;
		};

		it.each([
			['Enter', '{Enter}'],
			['ArrowDown', '{ArrowDown}'],
			['Space', ' '],
		])('opens the list with %s on the focused input', async (_name, key) => {
			const view = await renderOpenable();
			const trigger = view.getByRole('button', { name: 'Show options' });

			view.getByTestId('rlc-input').focus();
			expect(trigger).toHaveAttribute('aria-expanded', 'false');
			await userEvent.keyboard(key);

			await waitFor(() => expect(trigger).toHaveAttribute('aria-expanded', 'true'));
			expect(await view.findByText('Keyboard agent')).toBeVisible();
		});

		it('keeps the list open after Enter on the focused chevron', async () => {
			const view = await renderOpenable();
			const trigger = view.getByRole('button', { name: 'Show options' });

			trigger.focus();
			await userEvent.keyboard('{Enter}');

			expect(await view.findByText('Keyboard agent')).toBeVisible();
			await waitFor(() => expect(view.getByTestId('rlc-search')).toHaveFocus());
			await flushPromises();
			expect(trigger).toHaveAttribute('aria-expanded', 'true');
		});

		it('does not open the list with Enter on a read-only input', async () => {
			const view = await renderOpenable({ isReadOnly: true });
			const trigger = view.getByRole('button', { name: 'Show options' });

			await fireEvent.keyDown(view.getByTestId('rlc-input'), { key: 'Enter' });
			await flushPromises();

			expect(trigger).toHaveAttribute('aria-expanded', 'false');
			expect(view.queryByText('Keyboard agent')).toBeNull();
		});

		it('keeps the default action of Space in ID mode', async () => {
			const view = await renderOpenable({
				modelValue: { __rl: true, mode: 'id', value: '' },
			});

			const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
			view.getByTestId('rlc-input').dispatchEvent(event);

			expect(event.defaultPrevented).toBe(false);
		});
	});

	it('disables the chevron on read-only selectors', async () => {
		const view = renderComponent({ props: makeProps({ isReadOnly: true }) });
		await flushPromises();
		expect(view.getByRole('button', { name: 'Show options' })).toBeDisabled();
	});

	it('fetches the first project-scoped page on mount', async () => {
		renderComponent({ props: makeProps() });
		await flushPromises();

		expect(listAgentsPage).toHaveBeenCalledWith(
			expect.anything(),
			'proj-1',
			expect.objectContaining({ offset: 0, limit: 40, sortBy: 'updatedAt:desc' }),
		);
		expect(listAgentsPageGlobal).not.toHaveBeenCalled();
	});

	it('scopes to the personal project (never the global catalog) when no project is in context', async () => {
		projectsStore.currentProjectId = undefined;
		projectsStore.personalProject = { id: 'personal-1' } as any;

		renderComponent({ props: makeProps() });
		await flushPromises();

		expect(listAgentsPage).toHaveBeenCalledWith(
			expect.anything(),
			'personal-1',
			expect.objectContaining({ offset: 0, limit: 40 }),
		);
		expect(listAgentsPageGlobal).not.toHaveBeenCalled();
	});

	it('lists agents and prefixes the project name for non-personal projects', async () => {
		projectsStore.isTeamProjectFeatureEnabled = true;
		projectsStore.personalProject = { id: 'personal-1' } as any;
		projectsStore.myProjects = [
			{ id: 'personal-1', name: 'Me', type: 'personal' },
			{ id: 'team-1', name: 'Marketing', type: 'team' },
		] as any;

		listAgentsPage.mockResolvedValue({
			count: 2,
			data: [
				{ id: 'agent-1', name: 'Personal Agent', projectId: 'personal-1' },
				{ id: 'agent-2', name: 'Team Agent', projectId: 'team-1' },
			],
		});

		const { getByTestId, getAllByTestId } = renderComponent({ props: makeProps() });
		await flushPromises();

		await userEvent.click(getByTestId('rlc-input'));
		await flushPromises();

		const items = getAllByTestId('rlc-item').map((el) => el.textContent?.trim());
		expect(items).toContain('Personal Agent');
		expect(items).toContain('Marketing — Team Agent');
	});

	it('filters by query when searching', async () => {
		const { getByTestId } = renderComponent({ props: makeProps() });
		await flushPromises();

		await userEvent.click(getByTestId('rlc-input'));
		await userEvent.type(getByTestId('rlc-search'), 'support');
		await flushPromises();

		expect(listAgentsPage).toHaveBeenLastCalledWith(
			expect.anything(),
			'proj-1',
			expect.objectContaining({ offset: 0, filter: { query: 'support' } }),
		);
	});

	it('emits an RLC value with the cached name when an agent is selected', async () => {
		listAgentsPage.mockResolvedValue({
			count: 1,
			data: [{ id: 'agent-1', name: 'Support Agent', projectId: 'proj-1' }],
		});

		const { getByTestId, emitted } = renderComponent({ props: makeProps() });
		await flushPromises();

		await userEvent.click(getByTestId('rlc-input'));
		await flushPromises();
		await userEvent.click(getByTestId('rlc-item'));

		expect(emitted()['update:modelValue']?.[0]).toEqual([
			{ __rl: true, value: 'agent-1', mode: 'list', cachedResultName: 'Support Agent' },
		]);
	});

	// Inline agent creation from the picker is hidden until polished — the
	// dropdown must not offer a create action.
	it('does not render a create-agent action', async () => {
		const { getByTestId, queryByTestId } = renderComponent({ props: makeProps() });
		await flushPromises();

		await userEvent.click(getByTestId('rlc-input'));
		await flushPromises();

		expect(queryByTestId('rlc-item-add-resource')).toBeNull();
	});

	it('heals a stale cached name by re-fetching the agent on mount', async () => {
		getAgent.mockResolvedValue({ id: 'agent-1', name: 'Renamed Agent', projectId: 'proj-1' });

		const { emitted } = renderComponent({
			props: makeProps({
				modelValue: { __rl: true, value: 'agent-1', mode: 'list', cachedResultName: 'Old Name' },
			}),
		});
		await flushPromises();

		expect(getAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');
		expect(emitted()['update:modelValue']?.[0]).toEqual([
			{ __rl: true, value: 'agent-1', mode: 'list', cachedResultName: 'Renamed Agent' },
		]);
	});

	it('does not re-emit when the cached name is already current', async () => {
		getAgent.mockResolvedValue({ id: 'agent-1', name: 'Same Name', projectId: 'proj-1' });

		const { emitted } = renderComponent({
			props: makeProps({
				modelValue: { __rl: true, value: 'agent-1', mode: 'list', cachedResultName: 'Same Name' },
			}),
		});
		await flushPromises();

		expect(emitted()['update:modelValue']).toBeUndefined();
	});

	it('lists the selected archived agent after a switch from ID mode to list mode', async () => {
		getAgent.mockResolvedValue({
			id: 'agent-1',
			name: 'Archived Agent',
			projectId: 'proj-1',
			isArchived: true,
		});

		const { getByTestId, getAllByTestId, rerender } = renderComponent({
			props: makeProps({ modelValue: { __rl: true, value: 'agent-1', mode: 'id' } }),
		});
		await flushPromises();
		expect(getAgent).not.toHaveBeenCalled();

		await rerender({ modelValue: { __rl: true, value: 'agent-1', mode: 'list' } });
		await flushPromises();

		expect(getAgent).toHaveBeenCalledWith(expect.anything(), 'proj-1', 'agent-1');
		await userEvent.click(getByTestId('rlc-input'));
		await flushPromises();
		const archivedItem = getAllByTestId('rlc-item').find((el) =>
			el.textContent?.includes('Archived Agent'),
		);
		expect(archivedItem).toBeDefined();
		expect(archivedItem?.querySelector('[data-test-id="workflow-archived-tag"]')).toHaveTextContent(
			'Archived',
		);
	});

	it('shows an error with retry that re-fetches the catalog', async () => {
		listAgentsPage.mockRejectedValueOnce(new Error('boom'));

		const { getByTestId } = renderComponent({ props: makeProps() });
		await flushPromises();

		await userEvent.click(getByTestId('rlc-input'));
		await flushPromises();

		expect(getByTestId('rlc-error-container')).toBeInTheDocument();

		listAgentsPage.mockResolvedValue({ count: 0, data: [] });
		await userEvent.click(getByTestId('rlc-error-retry'));
		await flushPromises();

		expect(listAgentsPage).toHaveBeenCalledTimes(2);
	});

	it('renders the list/ID mode selector by default', async () => {
		const { getByTestId } = renderComponent({ props: makeProps() });
		await flushPromises();

		expect(getByTestId('rlc-mode-selector')).toBeInTheDocument();
	});

	it('hides the mode selector when hideModeSelector is set (canvas usage)', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: makeProps({ hideModeSelector: true }),
		});
		await flushPromises();

		expect(queryByTestId('rlc-mode-selector')).toBeNull();
		// The list input itself is still available.
		expect(getByTestId('rlc-input')).toBeInTheDocument();
	});
});
