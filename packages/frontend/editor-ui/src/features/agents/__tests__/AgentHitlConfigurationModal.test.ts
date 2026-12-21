import { mount, flushPromises } from '@vue/test-utils';
import type { AgentHitlConfiguration } from '@n8n/api-types';
import AgentHitlConfigurationModal from '../components/AgentHitlConfigurationModal.vue';
import AgentApprovalDestinationMenu from '../components/AgentApprovalDestinationMenu.vue';
import AgentFormSettingRow from '../components/AgentFormSettingRow.vue';
import AgentHitlToolsSelect from '../components/AgentHitlToolsSelect.vue';
import type { AgentHitlContext } from '../components/agent-hitl.types';

vi.unmock('reka-ui');

const mocks = vi.hoisted(() => ({
	search: vi.fn(),
	create: vi.fn(),
	channels: vi.fn(),
	options: vi.fn(),
	showError: vi.fn(),
	open: vi.fn(),
	resolve: vi.fn(({ params }: { params: { workflowId: string } }) => ({
		href: `/workflow/${params.workflowId}`,
	})),
}));
vi.mock('@/app/stores/workflows.store', () => ({
	useWorkflowsStore: () => ({ createNewWorkflow: mocks.create }),
}));
vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({ searchWorkflows: mocks.search }),
}));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: mocks.showError }) }));
vi.mock('../composables/useAgentApi', () => ({
	getAgentHitlChannels: mocks.channels,
	getAgentHitlChannelOptions: mocks.options,
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ resolve: mocks.resolve }) }));

const configuration: AgentHitlConfiguration = {
	id: 'approval',
	method: 'channel',
	channel: 'slack',
	credentialId: 'slack',
	name: 'Slack #finance',
	recipient: { id: 'C1', kind: 'channel', name: '#finance' },
};
const context = { agentId: 'agent', getConfig: () => null, saveConfiguration: vi.fn() };

function render(
	overrides: Partial<AgentHitlConfiguration> = {},
	approvalContext: AgentHitlContext = context,
) {
	return mount(AgentHitlConfigurationModal, {
		props: {
			projectId: 'project',
			context: approvalContext,
			configuration: { ...configuration, ...overrides } as AgentHitlConfiguration,
		},
		global: {
			stubs: {
				AgentHitlToolsSelect: true,
				AgentModal: {
					props: ['title'],
					template:
						'<div><span data-testid="title">{{ title }}</span><slot /><slot name="footerActions" /></div>',
				},
			},
		},
	});
}

function getMenus(): HTMLElement[] {
	return Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]'));
}

function getMenuItems(menu: Element | null = getMenus()[0]): HTMLElement[] {
	return Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
}

async function openSubmenuByKeyboard(menu: Element, stepsDown: number) {
	const input = menu.querySelector<HTMLInputElement>('input');
	expect(input).toBeTruthy();
	for (let i = 0; i < stepsDown; i++) {
		input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await flushPromises();
	}
	input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
	await flushPromises();
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.resolve.mockImplementation(({ params }: { params: { workflowId: string } }) => ({
		href: `/workflow/${params.workflowId}`,
	}));
	mocks.search.mockResolvedValue([]);
	mocks.channels.mockResolvedValue([
		{
			channel: 'slack',
			credentialId: 'slack',
			label: 'Slack',
			fields: [{ name: 'recipient', type: 'search' }],
		},
	]);
	mocks.options.mockResolvedValue({
		options: [
			{ id: 'U1', name: 'Alex', kind: 'user' },
			{ id: 'C1', name: '#finance', kind: 'channel' },
		],
	});
});

it('shows the saved destination inline without the platform prefix and updates the automatic name', async () => {
	const wrapper = render();
	const settingRow = wrapper.findAllComponents(AgentFormSettingRow)[0];
	expect(settingRow.props('layout')).not.toBe('vertical');
	expect(wrapper.find('[data-testid="agent-hitl-destination-open"]').exists()).toBe(false);

	const trigger = wrapper.get('[data-testid="agent-hitl-destination"]');
	expect(trigger.text()).toBe('#finance');
	await trigger.trigger('click');
	await flushPromises();
	expect(trigger.attributes('aria-expanded')).toBe('true');

	wrapper.getComponent(AgentApprovalDestinationMenu).vm.$emit('select', {
		method: 'workflow',
		workflowId: 'wf',
		name: 'Finance approval',
	});
	await flushPromises();
	expect(wrapper.find('[data-testid="agent-hitl-destination-open"]').exists()).toBe(true);

	await wrapper.get('[data-testid="agent-hitl-save"]').trigger('click');
	expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({
		id: 'approval',
		method: 'workflow',
		workflowId: 'wf',
		name: 'Finance approval',
		nameOverridden: false,
	});
	wrapper.unmount();
});

it('announces the label and selected destination on the trigger and keeps the open menu named', async () => {
	const wrapper = mount(AgentHitlConfigurationModal, {
		attachTo: document.body,
		props: {
			projectId: 'project',
			context,
			configuration,
		},
		global: {
			stubs: {
				AgentHitlToolsSelect: true,
				AgentModal: {
					props: ['title'],
					template:
						'<div><span data-testid="title">{{ title }}</span><slot /><slot name="footerActions" /></div>',
				},
			},
		},
	});
	try {
		const trigger = wrapper.get('[data-testid="agent-hitl-destination"]');
		expect(trigger.element).toHaveAccessibleName('Send approval to #finance');
		expect(trigger.element).toHaveAccessibleDescription(
			'A workflow, a person or a group in one of your channels',
		);

		await trigger.trigger('click');
		await flushPromises();
		const menu = wrapper.get('[role="menu"]');
		expect(menu.attributes('aria-labelledby')).toBe(trigger.attributes('id'));
		expect(menu.element).toHaveAccessibleName('#finance');
	} finally {
		wrapper.unmount();
	}
});

it('opens the selected approval workflow in a new tab from the external link button', async () => {
	const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
	const wrapper = render({
		id: 'approval',
		method: 'workflow',
		workflowId: 'wf-123',
		name: 'Finance approval',
	});
	try {
		const openButton = wrapper.get('[data-testid="agent-hitl-destination-open"]');
		await openButton.trigger('click');
		expect(openSpy).toHaveBeenCalledWith('/workflow/wf-123', '_blank', 'noopener,noreferrer');
	} finally {
		wrapper.unmount();
		openSpy.mockRestore();
	}
});

it('updates expiry through N8nSelect2', async () => {
	const wrapper = render();
	const trigger = wrapper.get('[data-testid="agent-hitl-expiry"]');
	expect(trigger.text()).toBe('Never expires');
	// A fixed-width control keeps the value from truncating.
	expect(wrapper.get('.expiryControl').element.contains(trigger.element)).toBe(true);
	await trigger.trigger('keydown', { key: 'Enter' });
	await flushPromises();

	const dayOption = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
		(item) => item.textContent?.trim() === '1 day',
	);
	expect(dayOption).toBeTruthy();
	dayOption!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
	await flushPromises();

	expect(trigger.text()).toBe('1 day');
	await wrapper.get('[data-testid="agent-hitl-save"]').trigger('click');
	expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({ expirySeconds: 86400 });
	wrapper.unmount();
});

it('renders the tool picker as an embedded row when the agent has tools', () => {
	const wrapper = render(
		{},
		{
			...context,
			getConfig: () => ({
				name: 'Agent',
				model: 'anthropic/test',
				instructions: 'Help',
				tools: [{ type: 'custom', id: 'test-tool' }],
			}),
		},
	);
	expect(wrapper.getComponent(AgentHitlToolsSelect).props('embedded')).toBe(true);
	wrapper.unmount();
});

it('keeps a custom name when the destination changes', async () => {
	const wrapper = render({ name: 'Finance check', nameOverridden: true });
	wrapper.getComponent(AgentApprovalDestinationMenu).vm.$emit('select', {
		method: 'workflow',
		workflowId: 'wf',
		name: 'Finance approval',
	});
	await wrapper.get('[data-testid="agent-hitl-save"]').trigger('click');
	expect(wrapper.emitted('save')?.[0]?.[0]).toMatchObject({
		name: 'Finance check',
		nameOverridden: true,
	});
	wrapper.unmount();
});

it('offers workflow destinations only when a guardrail sends its flags to this review', async () => {
	const wrapper = render(
		{},
		{
			...context,
			getConfig: () => ({
				name: 'Agent',
				model: 'anthropic/test',
				instructions: 'Help',
				config: {
					guardrails: {
						tools: [
							{
								kind: 'keywords',
								id: 'g1',
								keywords: ['secret'],
								response: 'approval',
								approvalConfigurationId: 'approval',
							},
						],
					},
				},
			}),
		},
	);

	expect(wrapper.getComponent(AgentApprovalDestinationMenu).props('workflowOnly')).toBe(true);
	expect(wrapper.get('[data-testid="agent-hitl-guardrail-destination-hint"]').text()).toContain(
		'stay a workflow',
	);

	await wrapper.get('[data-testid="agent-hitl-destination"]').trigger('click');
	await flushPromises();
	expect(mocks.channels).not.toHaveBeenCalled();
	wrapper.unmount();
});

it('offers workflow destinations only when a model guardrail sends its flags to this review', () => {
	const wrapper = render(
		{},
		{
			...context,
			getConfig: () => ({
				name: 'Agent',
				model: 'anthropic/test',
				instructions: 'Help',
				config: {
					guardrails: {
						main: [
							{
								kind: 'keywords',
								id: 'g1',
								keywords: ['secret'],
								response: 'approval',
								approvalConfigurationId: 'approval',
							},
						],
					},
				},
			}),
		},
	);

	expect(wrapper.getComponent(AgentApprovalDestinationMenu).props('workflowOnly')).toBe(true);
	expect(wrapper.get('[data-testid="agent-hitl-guardrail-destination-hint"]').text()).toContain(
		'stay a workflow',
	);
	wrapper.unmount();
});

it('keeps channel destinations when no guardrail sends to this review', () => {
	const wrapper = render(
		{},
		{
			...context,
			getConfig: () => ({
				name: 'Agent',
				model: 'anthropic/test',
				instructions: 'Help',
				config: {
					guardrails: {
						tools: [
							{
								kind: 'keywords',
								id: 'g1',
								keywords: ['secret'],
								response: 'approval',
								approvalConfigurationId: 'other-review',
							},
						],
					},
				},
			}),
		},
	);

	expect(wrapper.getComponent(AgentApprovalDestinationMenu).props('workflowOnly')).toBe(false);
	expect(wrapper.find('[data-testid="agent-hitl-guardrail-destination-hint"]').exists()).toBe(
		false,
	);
	wrapper.unmount();
});

it.each([true, undefined])(
	'keeps the menu linked to its trigger and opens submenus (teleported: %s)',
	async (teleported) => {
		const column = document.createElement('div');
		document.body.append(column);
		const wrapper = mount(AgentApprovalDestinationMenu, {
			attachTo: column,
			props: {
				context,
				projectId: 'project',
				label: 'Add approver',
				testId: 'add',
				teleported,
			},
		});
		try {
			const trigger = wrapper.get('[data-testid="add"]');
			await trigger.trigger('click');
			await flushPromises();
			const menu = document.querySelector<HTMLElement>(
				`[role="menu"][aria-labelledby="${trigger.attributes('id')}"]`,
			);
			expect(menu).toBeInTheDocument();
			expect(column.contains(menu)).toBe(teleported !== true);

			await openSubmenuByKeyboard(menu!, 2);
			const subMenu = getMenus().find((candidate) => candidate !== menu);
			expect(subMenu).toBeInTheDocument();
			expect(subMenu?.textContent).toContain('Alex');
		} finally {
			wrapper.unmount();
			column.remove();
		}
	},
);

it('lists available approvals above the divider, sources below, and create action in the footer', async () => {
	const wrapper = mount(AgentApprovalDestinationMenu, {
		props: {
			context: {
				...context,
				getConfig: () => ({
					name: 'Agent',
					model: 'anthropic/test',
					instructions: 'Help',
					hitlConfigurations: [
						configuration,
						{ id: 'attached', method: 'workflow', workflowId: 'wf', name: 'Attached workflow' },
					],
				}),
			},
			projectId: 'project',
			label: 'Add approver',
			testId: 'add',
			existing: true,
			excludeIds: ['attached'],
		},
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();

		const menu = wrapper.get('[role="menu"]');
		const listEntries = menu
			.get('[data-menu-items]')
			.findAll('[role="menuitem"], [role="separator"]');
		expect(listEntries.map((entry) => entry.text().trim())).toEqual([
			'#finance',
			'',
			'Workflow',
			'Slack',
		]);
		expect(listEntries[1].attributes('role')).toBe('separator');

		const createFooterItem = menu.get('[data-test-id="approval-create-workflow"]');
		expect(createFooterItem.text().trim()).toBe('Create new workflow');

		await listEntries[0].trigger('click');
		expect(wrapper.emitted('attach')).toEqual([['approval']]);
	} finally {
		wrapper.unmount();
	}
});

it('loads connected channel recipients by group and selects a person directly', async () => {
	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		await openSubmenuByKeyboard(rootMenu, 2);

		const subMenu = getMenus().find((candidate) => candidate !== rootMenu);
		expect(subMenu?.textContent).toContain('People');
		expect(subMenu?.textContent).toContain('Channels');
		const alex = getMenuItems(subMenu).find((item) => item.textContent?.trim() === 'Alex');
		expect(alex).toBeTruthy();
		alex!.click();
		await flushPromises();

		expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
			method: 'channel',
			channel: 'slack',
			name: 'Alex',
			recipient: { id: 'U1', kind: 'user' },
		});
	} finally {
		wrapper.unmount();
	}
});

it('searches Discord people from the root search input and shows the search hint in browse mode', async () => {
	mocks.channels.mockResolvedValue([
		{
			channel: 'discord',
			credentialId: 'bot',
			label: 'Discord',
			fields: [
				{ name: 'guild', type: 'search' },
				{ name: 'recipient', type: 'search' },
			],
		},
	]);
	mocks.options
		.mockResolvedValueOnce({ options: [{ id: '42', name: 'Server' }] })
		.mockResolvedValueOnce({ options: [{ id: '3', name: '#general', kind: 'channel' }] })
		.mockResolvedValueOnce({ options: [{ id: '1', name: 'Alex', kind: 'user' }] });
	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		await openSubmenuByKeyboard(rootMenu, 2);

		const subMenu = getMenus().find((candidate) => candidate !== rootMenu);
		const server = getMenuItems(subMenu).find((item) => item.textContent?.trim() === 'Server');
		expect(server).toBeTruthy();
		server!.click();
		await flushPromises();

		expect(subMenu?.textContent).toContain('People');
		expect(subMenu?.textContent).toContain('Type the start of a username or server nickname');
		expect(subMenu?.textContent).toContain('#general');

		const searchInput = wrapper.get('[role="menu"] input');
		expect(wrapper.find('[data-test-id="approval-create-workflow"]').exists()).toBe(true);
		await searchInput.setValue('Alex');
		await vi.waitFor(() => {
			const alex = getMenuItems(rootMenu).find((item) => item.textContent?.trim() === 'Alex');
			expect(alex).toBeTruthy();
		});
		expect(wrapper.find('[data-test-id="approval-create-workflow"]').exists()).toBe(false);
		getMenuItems(rootMenu)
			.find((item) => item.textContent?.trim() === 'Alex')!
			.click();
		await flushPromises();

		expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
			channel: 'discord',
			credentialId: 'bot',
			guildId: '42',
			recipient: { id: '1', kind: 'user', name: 'Alex' },
		});
	} finally {
		wrapper.unmount();
	}
});

it('fetches workflows in pages of 20 via Load more', async () => {
	mocks.search
		.mockResolvedValueOnce(
			Array.from({ length: 20 }, (_, index) => ({
				id: String(index),
				name: `Approval ${index}`,
			})),
		)
		.mockResolvedValueOnce([{ id: 'next', name: 'Next workflow' }]);
	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		await openSubmenuByKeyboard(rootMenu, 1);

		const subMenu = getMenus().find((candidate) => candidate !== rootMenu);
		const loadMore = getMenuItems(subMenu).find((item) => item.textContent?.trim() === 'Load more');
		expect(loadMore).toBeTruthy();
		loadMore!.click();
		await flushPromises();

		expect(mocks.search).toHaveBeenLastCalledWith(
			expect.objectContaining({
				options: expect.objectContaining({ take: 20, skip: 20 }),
			}),
		);
		expect(subMenu?.textContent).toContain('Next workflow');
	} finally {
		wrapper.unmount();
	}
});

it('creates and opens an approval workflow from the footer action', async () => {
	const tab = { opener: window, location: { href: '' } };
	vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
	mocks.search.mockResolvedValue([]);
	mocks.create.mockResolvedValue({ id: 'new', name: 'Approval workflow' });
	const wrapper = mount(AgentApprovalDestinationMenu, {
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		await wrapper.get('[data-test-id="approval-create-workflow"]').trigger('click');
		await flushPromises();

		expect(mocks.create).toHaveBeenCalledWith(
			expect.objectContaining({
				nodes: [
					expect.objectContaining({ name: 'Request from agent', position: [0, 0] }),
					expect.objectContaining({
						name: 'Replace Me',
						type: 'n8n-nodes-base.noOp',
						placeholder: true,
						position: [256, 0],
					}),
					expect.objectContaining({ name: 'Respond to agent', position: [512, 0] }),
				],
				connections: {
					'Request from agent': { main: [[{ node: 'Replace Me', type: 'main', index: 0 }]] },
					'Replace Me': { main: [[{ node: 'Respond to agent', type: 'main', index: 0 }]] },
				},
			}),
		);
		expect(mocks.search).toHaveBeenCalledWith({ projectId: 'project', select: ['name'] });
		expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('nodeGroups');
		expect(tab.location.href).toBe('/workflow/new');
		expect(wrapper.emitted('select')).toEqual([
			[{ method: 'workflow', workflowId: 'new', name: 'Approval workflow' }],
		]);
	} finally {
		wrapper.unmount();
		vi.restoreAllMocks();
	}
});

it('fills the first Slack page across provider pages and reuses it when switching sources', async () => {
	const rows = (start: number, length: number) =>
		Array.from({ length }, (_, index) => ({
			id: String(start + index),
			name: `Person ${start + index}`,
			kind: 'user',
		}));
	mocks.options
		.mockResolvedValueOnce({ options: rows(1, 5), nextCursor: 'a' })
		.mockResolvedValueOnce({ options: rows(6, 5), nextCursor: 'b' })
		.mockResolvedValueOnce({ options: rows(11, 10), nextCursor: 'c' })
		.mockResolvedValueOnce({ options: rows(21, 1) });
	mocks.search.mockResolvedValue([{ id: 'wf', name: 'A workflow' }]);
	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add', iconOnly: true },
	});
	try {
		const add = wrapper.get('[data-testid="add"]');
		expect(add.text()).toBe('');
		expect(add.attributes('aria-label')).toBe('Add approver');
		await add.trigger('click');
		await flushPromises();

		const rootMenu = getMenus()[0];
		await openSubmenuByKeyboard(rootMenu, 2);
		const slackMenu = getMenus().find((candidate) => candidate !== rootMenu);
		expect(
			getMenuItems(slackMenu).filter((item) => item.textContent?.startsWith('Person ')),
		).toHaveLength(20);
		expect(mocks.options).toHaveBeenCalledTimes(3);

		// Close Slack submenu, open Workflow, then reopen Slack — cached page is reused.
		const input = rootMenu.querySelector<HTMLInputElement>('input')!;
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
		await flushPromises();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		await flushPromises();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		await flushPromises();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
		await flushPromises();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await flushPromises();
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
		await flushPromises();
		expect(mocks.options).toHaveBeenCalledTimes(3);

		const reopenedSlackMenu = getMenus().find((candidate) => candidate !== rootMenu);
		const loadMore = getMenuItems(reopenedSlackMenu).find(
			(item) => item.textContent?.trim() === 'Load more',
		);
		expect(loadMore).toBeTruthy();
		loadMore!.click();
		await flushPromises();
		expect(reopenedSlackMenu?.textContent).toContain('Person 21');
		expect(mocks.options).toHaveBeenCalledTimes(4);
	} finally {
		wrapper.unmount();
	}
});

it('accepts a numeric Telegram user ID in root search and rejects non-numeric text', async () => {
	mocks.channels.mockResolvedValue([
		{
			channel: 'telegram',
			credentialId: 'bot',
			label: 'Telegram',
			fields: [{ name: 'recipient', type: 'text' }],
		},
	]);
	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		const input = wrapper.get('[role="menu"] input');

		await input.setValue('@alex');
		await vi.waitFor(() => {
			expect(
				getMenuItems(rootMenu).some((item) => item.textContent?.includes('Use this user ID')),
			).toBe(false);
		});

		await input.setValue(' 1234567890123 ');
		await vi.waitFor(() => {
			expect(
				getMenuItems(rootMenu).some((item) => item.textContent?.includes('1234567890123')),
			).toBe(true);
		});
		const telegramItem = getMenuItems(rootMenu).find((item) =>
			item.textContent?.includes('1234567890123'),
		);
		telegramItem!.click();
		await flushPromises();

		expect(wrapper.emitted('select')?.[0]?.[0]).toMatchObject({
			channel: 'telegram',
			credentialId: 'bot',
			recipient: { kind: 'user', id: '1234567890123' },
		});
	} finally {
		wrapper.unmount();
	}
});

it('awaits an in-flight Discord server list before searching a newer query', async () => {
	let resolveGuilds!: (value: { options: Array<{ id: string; name: string }> }) => void;
	const guildPromise = new Promise<{ options: Array<{ id: string; name: string }> }>((resolve) => {
		resolveGuilds = resolve;
	});
	mocks.channels.mockResolvedValue([
		{
			channel: 'discord',
			credentialId: 'bot',
			label: 'Discord',
			fields: [
				{ name: 'guild', type: 'search' },
				{ name: 'recipient', type: 'search' },
			],
		},
	]);
	mocks.options.mockImplementation((_api, _projectId, _agentId, params) => {
		if (params.field === 'guild') return guildPromise;
		if (params.query === 'ali') {
			return Promise.resolve({ options: [{ id: '2', name: 'Alice', kind: 'user' }] });
		}
		return Promise.resolve({ options: [] });
	});

	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		const input = wrapper.get('[role="menu"] input');

		await input.setValue('al');
		await vi.waitFor(() => {
			expect(mocks.options).toHaveBeenCalledWith(
				expect.anything(),
				'project',
				'agent',
				expect.objectContaining({ field: 'guild' }),
			);
		});

		await input.setValue('ali');
		await new Promise((resolve) => setTimeout(resolve, 250));
		resolveGuilds({ options: [{ id: '42', name: 'Server' }] });

		await vi.waitFor(() => {
			const alice = getMenuItems(rootMenu).find((item) => item.textContent?.trim() === 'Alice');
			expect(alice).toBeTruthy();
		});
	} finally {
		wrapper.unmount();
	}
});

it('shows Retry when a search fails and Load more when search has more than 20 results', async () => {
	mocks.channels.mockResolvedValue([]);
	mocks.search
		.mockRejectedValueOnce(new Error('network error'))
		.mockResolvedValueOnce(
			Array.from({ length: 20 }, (_, index) => ({
				id: String(index),
				name: `Approval ${index}`,
			})),
		)
		.mockResolvedValueOnce([{ id: '20', name: 'Approval 20' }]);

	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		const input = wrapper.get('[role="menu"] input');
		const itemsContainer = rootMenu.querySelector('[data-menu-items]')?.parentElement;
		expect(itemsContainer?.nextElementSibling).toHaveTextContent('Create new workflow');

		await input.setValue('Approval');
		await vi.waitFor(() => {
			expect(rootMenu.textContent).toContain('Could not load destinations');
		});
		expect(itemsContainer?.nextElementSibling).toBeNull();
		const retry = getMenuItems(rootMenu).find((item) => item.textContent?.trim() === 'Try again');
		expect(retry).toBeTruthy();
		retry!.click();

		await vi.waitFor(() => {
			expect(rootMenu.textContent).toContain('Approval 0');
		});
		const loadMore = getMenuItems(rootMenu).find(
			(item) => item.textContent?.trim() === 'Load more',
		);
		expect(loadMore).toBeTruthy();
		loadMore!.click();

		await vi.waitFor(() => {
			expect(rootMenu.textContent).toContain('Approval 20');
		});
	} finally {
		wrapper.unmount();
	}
});

it('caps search queries at 200 characters so long queries still show results', async () => {
	mocks.channels.mockResolvedValue([]);
	mocks.search.mockResolvedValue([{ id: 'wf-long', name: 'Long query match' }]);

	const wrapper = mount(AgentApprovalDestinationMenu, {
		attachTo: document.body,
		props: { context, projectId: 'project', label: 'Add approver', testId: 'add' },
	});
	try {
		await wrapper.get('[data-testid="add"]').trigger('click');
		await flushPromises();
		const rootMenu = getMenus()[0];
		const input = wrapper.get('[role="menu"] input');

		await input.setValue('a'.repeat(250));
		await vi.waitFor(() => {
			expect(rootMenu.textContent).toContain('Long query match');
		});
	} finally {
		wrapper.unmount();
	}
});
