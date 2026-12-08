import { render, fireEvent, waitFor, within } from '@testing-library/vue';
import type { SelfHealingConfigurationDto } from '@n8n/api-types';
import { waitAllPromises } from '@n8n/frontend-test-utils';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	PERSONAL_SELF_HEALING_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { INSTANCE_AI_SETTINGS_VIEW } from '@n8n/frontend-constants/instance-ai';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createMemoryHistory, createRouter, RouterView, type Router } from 'vue-router';

import * as api from '../self-healing.api';
import { useSelfHealingStore } from '../self-healing.store';
import SelfHealingConfigView from './SelfHealingConfigView.vue';

const { confirm, showError, showMessage } = vi.hoisted(() => ({
	confirm: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));
vi.mock('@n8n/design-system/legacy', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/design-system/legacy')>()),
	useMessage: () => ({ confirm }),
}));
vi.mock('../self-healing.api', async (importOriginal) => ({
	...(await importOriginal<typeof import('../self-healing.api')>()),
	fetchWorkflowDependencies: vi.fn(),
}));
vi.mock('@n8n/stores/users.store', () => ({
	useUsersStore: () => ({ currentUser: { id: 'creator' } }),
}));

const configuration: SelfHealingConfigurationDto = {
	id: 1,
	projectId: 'project',
	scope: 'all',
	workflowIds: [],
	reviewerIds: ['creator'],
	includeAllProjectMembers: false,
	includeSubWorkflows: false,
	enabled: false,
	enabledById: null,
	lastActivity: null,
};

let router: Router;

async function renderView(configurationId: string) {
	await router.push(`/projects/project/settings/self-healing/${configurationId}`);
	return render(RouterView, { global: { plugins: [router] } });
}

beforeEach(() => {
	vi.clearAllMocks();
	router = createRouter({
		history: createMemoryHistory(),
		routes: [
			{
				path: '/projects/:projectId/settings/self-healing/:configurationId',
				component: SelfHealingConfigView,
				props: true,
			},
			{
				path: '/projects/:projectId/settings/:section?',
				name: VIEWS.PROJECT_SETTINGS,
				component: { render: () => null },
			},
			{
				path: '/projects/:projectId/self-healing',
				name: PERSONAL_SELF_HEALING_VIEW,
				component: { render: () => null },
			},
			{
				path: '/projects/:projectId/self-healing/:configurationId',
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				component: SelfHealingConfigView,
				props: true,
			},
			{
				path: '/settings/assistant',
				name: INSTANCE_AI_SETTINGS_VIEW,
				component: { render: () => null },
			},
		],
	});
	const store = useSelfHealingStore();
	store.configurations.project = [];
	store.options.project = {
		project: { name: 'Acme project', icon: { type: 'icon', value: 'rocket' } },
		workflows: [{ id: 'workflow', name: 'Production workflow' }],
		reviewers: [
			{ id: 'creator', email: 'creator@example.com', firstName: 'Test', lastName: 'Reviewer' },
		],
	};
	vi.spyOn(store, 'load').mockResolvedValue();
	vi.mocked(api.fetchWorkflowDependencies).mockResolvedValue({});
});

it.each([
	[true, 'Self-healing uses your Assistant credits each time it investigates a failed workflow.'],
	[
		false,
		'Self-healing uses tokens from your AI provider each time it investigates a failed workflow.',
	],
])(
	'explains the cost of investigations when the credit proxy is %s',
	async (proxyEnabled, text) => {
		const settingsStore = useSettingsStore();
		settingsStore.moduleSettings = {
			'instance-ai': { proxyEnabled },
		} as typeof settingsStore.moduleSettings;
		const view = await renderView('new');
		expect(await view.findByTestId('self-healing-cost-note')).toHaveTextContent(text);
	},
);

const DISABLED = "The n8n Assistant is disabled, so self-healing can't run.";
const SETUP_INCOMPLETE = "The n8n Assistant isn't set up, so self-healing can't run.";

it('shows no Assistant notice when the Assistant is enabled and set up', async () => {
	const settingsStore = useSettingsStore();
	settingsStore.moduleSettings = {
		'instance-ai': { enabled: true, setupCompleted: true },
	} as typeof settingsStore.moduleSettings;

	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	expect(view.queryByTestId('self-healing-assistant-notice')).not.toBeInTheDocument();
});

it.each([
	{
		assistant: { enabled: false, setupCompleted: true },
		expected: `${DISABLED} Ask an instance owner or admin to turn it on.`,
	},
	{
		assistant: { enabled: true, setupCompleted: false },
		expected: `${SETUP_INCOMPLETE} Ask an instance owner or admin to finish the setup.`,
	},
])('tells a member to ask an admin for $assistant', async ({ assistant, expected }) => {
	const settingsStore = useSettingsStore();
	settingsStore.moduleSettings = {
		'instance-ai': assistant,
	} as typeof settingsStore.moduleSettings;

	const view = await renderView('new');
	expect(await view.findByTestId('self-healing-assistant-notice')).toHaveTextContent(expected);
	expect(view.queryByTestId('self-healing-assistant-notice-link')).not.toBeInTheDocument();
});

it.each([
	{
		assistant: { enabled: false, setupCompleted: true },
		reason: DISABLED,
		link: 'Turn it on',
	},
	{
		assistant: { enabled: true, setupCompleted: false },
		reason: SETUP_INCOMPLETE,
		link: 'Finish the setup',
	},
])(
	'links an Assistant manager to the Assistant settings for $assistant',
	async ({ assistant, reason, link }) => {
		const settingsStore = useSettingsStore();
		settingsStore.moduleSettings = {
			'instance-ai': assistant,
		} as typeof settingsStore.moduleSettings;
		useRBACStore().setGlobalScopes(['instanceAi:manage']);

		const view = await renderView('new');
		const notice = await view.findByTestId('self-healing-assistant-notice');
		expect(notice).toHaveTextContent(reason);
		expect(notice).not.toHaveTextContent('Ask an instance owner or admin');
		expect(within(notice).getByRole('link', { name: link })).toHaveAttribute(
			'href',
			'/settings/assistant',
		);
	},
);

it('creates an enabled configuration with the creator as reviewer', async () => {
	const store = useSelfHealingStore();
	const save = vi.spyOn(store, 'save').mockResolvedValue({
		...configuration,
		enabled: true,
		enabledById: 'creator',
	});
	const view = await renderView('new');
	const button = await view.findByRole('button', { name: 'Create configuration' });
	expect(button).toBeEnabled();
	expect(view.queryByRole('switch', { name: /enable/i })).not.toBeInTheDocument();
	const reviewer = within(view.getByTestId('self-healing-selected-reviewer'));
	expect(reviewer.getByText('Test Reviewer (you)')).toBeVisible();
	expect(reviewer.getAllByText(/\(you\)/)).toHaveLength(1);
	expect(reviewer.getByText('creator@example.com')).toBeVisible();
	await fireEvent.click(button);
	await waitFor(() =>
		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: ['creator'],
				includeAllProjectMembers: false,
				includeSubWorkflows: true,
				enabled: true,
			},
			undefined,
		),
	);
	await waitFor(() =>
		expect(router.currentRoute.value.fullPath).toBe('/projects/project/settings/self-healing'),
	);
});

it('requires a workflow selection when an all-workflows configuration already exists', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [configuration];
	const view = await renderView('new');
	expect(await view.findByRole('button', { name: 'Create configuration' })).toBeDisabled();
	expect(view.getByTestId('self-healing-workflows')).toBeVisible();
});

it('loads an existing configuration without offering to save unchanged values', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [{ ...configuration, enabled: true, enabledById: 'creator' }];
	const view = await renderView('1');
	expect(await view.findByRole('button', { name: 'Save changes' })).toBeDisabled();
});

it.each(['resolves', 'rejects'])(
	'keeps newer form edits when an obsolete load %s',
	async (outcome) => {
		const store = useSelfHealingStore();
		store.configurations.project = [
			configuration,
			{ ...configuration, id: 2, scope: 'selected', workflowIds: ['workflow'] },
		];
		const pending = Promise.withResolvers<undefined>();
		vi.mocked(store.load).mockReturnValueOnce(pending.promise).mockResolvedValueOnce();
		const view = await renderView('1');
		await router.push('/projects/project/settings/self-healing/2');
		await fireEvent.click(await view.findByRole('button', { name: 'Remove reviewer' }));

		if (outcome === 'rejects') {
			pending.reject(new Error('Could not load the previous configuration'));
		} else {
			pending.resolve(undefined);
		}
		await waitAllPromises();

		expect(view.queryByTestId('self-healing-selected-reviewer')).not.toBeInTheDocument();
		expect(view.getByRole('button', { name: 'Discard changes' })).toBeEnabled();
		expect(view.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();
		confirm.mockResolvedValueOnce('cancel');
		await router.push('/projects/project/settings');
		expect(confirm).toHaveBeenCalledOnce();
		expect(router.currentRoute.value.params.configurationId).toBe('2');
	},
);

it.each(['resolves', 'rejects'])(
	'keeps loading the current configuration when an obsolete load %s',
	async (outcome) => {
		const store = useSelfHealingStore();
		store.configurations.project = [configuration, { ...configuration, id: 2 }];
		const previous = Promise.withResolvers<undefined>();
		const current = Promise.withResolvers<undefined>();
		vi.mocked(store.load)
			.mockReturnValueOnce(previous.promise)
			.mockReturnValueOnce(current.promise);
		const view = await renderView('1');
		await router.push('/projects/project/settings/self-healing/2');

		if (outcome === 'rejects') {
			previous.reject(new Error('Could not load the previous configuration'));
		} else {
			previous.resolve(undefined);
		}
		await waitAllPromises();

		expect(view.getByTestId('self-healing-config-loading')).toBeVisible();
		expect(view.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
		expect(showError).not.toHaveBeenCalled();
		current.resolve(undefined);
		expect(await view.findByRole('button', { name: 'Save changes' })).toBeDisabled();
		expect(view.queryByTestId('self-healing-config-loading')).not.toBeInTheDocument();
	},
);

it.each([false, true])(
	'omits enabled=%s when saving edits and blocks changes during save',
	async (enabled) => {
		const store = useSelfHealingStore();
		const selected = {
			...configuration,
			enabled,
			enabledById: enabled ? 'creator' : null,
			scope: 'selected' as const,
			workflowIds: ['workflow'],
		};
		store.configurations.project = [selected];
		const pending = Promise.withResolvers<SelfHealingConfigurationDto>();
		const save = vi.spyOn(store, 'save').mockReturnValue(pending.promise);
		const view = await renderView('1');
		const button = await view.findByRole('button', { name: 'Save changes' });
		await fireEvent.click(view.getByRole('radio', { name: 'All' }));
		await fireEvent.click(button);

		for (const select of view.getAllByRole('combobox')) {
			expect(select).toBeDisabled();
		}
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeDisabled();
		expect(view.getByRole('button', { name: 'Remove reviewer' })).toBeDisabled();
		pending.resolve({ ...selected, scope: 'all', workflowIds: [] });
		await waitFor(() => expect(button).toBeDisabled());
		expect(router.currentRoute.value.path).toBe('/projects/project/settings/self-healing/1');
		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: ['creator'],
				includeAllProjectMembers: false,
				includeSubWorkflows: false,
			},
			1,
		);
	},
);

it('keeps the sub-workflow setting when saving edits', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [
		{ ...configuration, scope: 'selected', workflowIds: ['workflow'], includeSubWorkflows: true },
	];
	const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
	const view = await renderView('1');
	await fireEvent.click(await view.findByRole('radio', { name: 'All' }));
	await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));

	expect(save).toHaveBeenCalledWith(
		'project',
		expect.objectContaining({ scope: 'all', includeSubWorkflows: true }),
		1,
	);
});

it('saves the sub-workflow setting from its switch', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [configuration];
	const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
	const view = await renderView('1');
	const toggle = await view.findByRole('switch', { name: 'Include sub-workflows' });
	expect(toggle).not.toBeChecked();
	await fireEvent.click(toggle);
	await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));

	expect(save).toHaveBeenCalledWith(
		'project',
		expect.objectContaining({ scope: 'all', includeSubWorkflows: true }),
		1,
	);
});

describe('sub-workflow coverage', () => {
	const dependency = (id: string, name: string) => ({ type: 'workflowCall' as const, id, name });

	beforeEach(() => {
		const store = useSelfHealingStore();
		store.options.project.workflows = [
			{ id: 'workflow', name: 'Production workflow' },
			{ id: 'child', name: 'Child workflow' },
			{ id: 'grandchild', name: 'Grandchild workflow' },
		];
		store.configurations.project = [
			{ ...configuration, scope: 'selected', workflowIds: ['workflow'] },
		];
		vi.mocked(api.fetchWorkflowDependencies).mockImplementation(async (_context, ids) =>
			Object.fromEntries(
				ids.map((id) => [
					id,
					{
						inaccessibleCount: 0,
						dependencies:
							id === 'workflow'
								? [
										dependency('child', 'Child workflow'),
										dependency('external', 'Other project workflow'),
										{ type: 'credentialId' as const, id: 'credential', name: 'Credential' },
									]
								: id === 'child'
									? [dependency('grandchild', 'Grandchild workflow')]
									: [],
					},
				]),
			),
		);
	});

	it('follows sub-workflows in this project and explains the ones a fix cannot change', async () => {
		const view = await renderView('1');
		const row = within(await view.findByTestId('self-healing-selected-workflow'));

		expect(
			await row.findByText(
				"2 sub-workflows aren't covered. 1 sub-workflow in another project isn't covered.",
			),
		).toBeVisible();
		expect(row.getByTestId('self-healing-sub-workflow-pill')).toHaveTextContent('3');
		expect(api.fetchWorkflowDependencies).toHaveBeenCalledWith(expect.anything(), ['workflow']);
		expect(api.fetchWorkflowDependencies).toHaveBeenCalledWith(expect.anything(), ['child']);
		expect(api.fetchWorkflowDependencies).not.toHaveBeenCalledWith(
			expect.anything(),
			expect.arrayContaining(['external']),
		);

		await fireEvent.click(view.getByRole('switch', { name: 'Include sub-workflows' }));

		expect(row.getByText("1 sub-workflow in another project isn't covered.")).toBeVisible();
	});

	it('keeps sub-workflows of another selection available in the picker', async () => {
		const view = await renderView('1');
		await fireEvent.click(await view.findByRole('switch', { name: 'Include sub-workflows' }));
		await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);

		expect(await view.findByRole('option', { name: 'Child workflow' })).not.toHaveAttribute(
			'aria-disabled',
			'true',
		);
	});

	it('shows no coverage summary when the dependency lookup fails', async () => {
		vi.mocked(api.fetchWorkflowDependencies).mockRejectedValue(new Error('Offline'));
		const view = await renderView('1');
		const row = await view.findByTestId('self-healing-selected-workflow');
		await waitAllPromises();

		expect(row).toHaveTextContent('Production workflow');
		expect(row).not.toHaveTextContent(/covered|Checking/);
		expect(within(row).queryByTestId('self-healing-sub-workflow-pill')).not.toBeInTheDocument();
	});
});

it.each([
	'/projects/project/settings',
	'/projects/project/settings/self-healing/2',
	'/projects/other/settings/self-healing/1',
])('asks before discarding edits when navigating to %s', async (destination) => {
	const store = useSelfHealingStore();
	store.configurations.project = [
		configuration,
		{ ...configuration, id: 2, scope: 'selected', workflowIds: ['workflow'] },
	];
	store.configurations.other = [{ ...configuration, projectId: 'other' }];
	store.options.other = store.options.project;
	const view = await renderView('1');
	const selected = await view.findByRole('radio', { name: 'Select manually' });
	await fireEvent.click(selected);

	confirm.mockResolvedValueOnce('cancel');
	await router.push(destination);

	expect(confirm).toHaveBeenCalledOnce();
	expect(router.currentRoute.value.path).toBe('/projects/project/settings/self-healing/1');
	expect(selected).toBeChecked();

	confirm.mockResolvedValueOnce('confirm');
	await router.push(destination);

	expect(confirm).toHaveBeenCalledTimes(2);
	expect(router.currentRoute.value.path).toBe(destination);
});

it('selects workflow rows and reviewers before saving', async () => {
	const store = useSelfHealingStore();
	const save = vi.spyOn(store, 'save').mockResolvedValue({
		...configuration,
		scope: 'selected',
		workflowIds: ['workflow'],
		enabled: true,
		enabledById: 'creator',
	});
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	expect(view.getByRole('button', { name: 'Create configuration' })).toBeDisabled();
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));
	expect(view.getByTestId('self-healing-selected-workflow')).toHaveTextContent(
		'Production workflow',
	);
	await fireEvent.click(view.getByRole('button', { name: 'Remove reviewer' }));
	expect(view.getByRole('button', { name: 'Create configuration' })).toBeDisabled();
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[1]);
	await fireEvent.click(await view.findByRole('option', { name: /Test Reviewer/ }));
	await fireEvent.click(view.getByRole('button', { name: 'Create configuration' }));

	expect(save).toHaveBeenCalledWith(
		'project',
		{
			scope: 'selected',
			workflowIds: ['workflow'],
			reviewerIds: ['creator'],
			includeAllProjectMembers: false,
			includeSubWorkflows: true,
			enabled: true,
		},
		undefined,
	);
});

it('discards edits in place without changing the saved configuration', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [
		{ ...configuration, scope: 'selected', workflowIds: ['workflow'] },
	];
	const save = vi.spyOn(store, 'save');
	const view = await renderView('1');
	await view.findByRole('button', { name: 'Remove workflow' });
	for (let edit = 0; edit < 2; edit++) {
		await fireEvent.click(view.getByRole('button', { name: 'Remove workflow' }));
		await fireEvent.click(view.getByRole('button', { name: 'Remove reviewer' }));
		expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
		await fireEvent.click(view.getByRole('radio', { name: 'All' }));
		await fireEvent.click(view.getByRole('button', { name: 'Discard changes' }));
		expect(await view.findByTestId('self-healing-selected-workflow')).toHaveTextContent(
			'Production workflow',
		);
		expect(view.getByTestId('self-healing-selected-reviewer')).toHaveTextContent('Test Reviewer');
		expect(view.getByRole('button', { name: 'Save changes' })).toBeDisabled();
		expect(view.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
	}
	expect(router.currentRoute.value.params.configurationId).toBe('1');
	expect(save).not.toHaveBeenCalled();
	expect(store.load).toHaveBeenCalledOnce();
});

it('keeps draft workflow picks when switching from selected to all and back', async () => {
	const view = await renderView('new');
	await fireEvent.click(await view.findByRole('radio', { name: 'Select manually' }));
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));
	await fireEvent.click(view.getByRole('radio', { name: 'All' }));
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));

	expect(view.getByTestId('self-healing-selected-workflow')).toHaveTextContent(
		'Production workflow',
	);
	expect(view.getByRole('button', { name: 'Create configuration' })).toBeEnabled();
});

it('saves all scope with no workflow IDs and uses it as the discard baseline', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [
		{ ...configuration, scope: 'selected', workflowIds: ['workflow'] },
	];
	const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
	const view = await renderView('1');
	await fireEvent.click(await view.findByRole('radio', { name: 'All' }));
	await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));
	await waitFor(() => expect(showMessage).toHaveBeenCalledOnce());

	expect(save).toHaveBeenCalledWith(
		'project',
		expect.objectContaining({ scope: 'all', workflowIds: [] }),
		1,
	);
	expect(view.getByRole('button', { name: 'Save changes' })).toBeDisabled();
	expect(view.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));
	await fireEvent.click(view.getByRole('button', { name: 'Discard changes' }));
	expect(view.getByRole('radio', { name: 'All' })).toBeChecked();
	expect(view.getByRole('button', { name: 'Save changes' })).toBeDisabled();
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
	expect(store.load).toHaveBeenCalledOnce();
});

it('keeps draft workflow picks and the saved baseline when saving all scope fails', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [configuration];
	const error = new Error('Could not save the configuration');
	const save = vi.spyOn(store, 'save').mockRejectedValue(error);
	const view = await renderView('1');
	await fireEvent.click(await view.findByRole('radio', { name: 'Select manually' }));
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));
	await fireEvent.click(view.getByRole('radio', { name: 'All' }));
	await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));
	await waitFor(() => expect(showError).toHaveBeenCalledWith(error, expect.any(String)));

	expect(save).toHaveBeenCalledWith(
		'project',
		expect.objectContaining({ scope: 'all', workflowIds: [] }),
		1,
	);
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	expect(view.getByTestId('self-healing-selected-workflow')).toHaveTextContent(
		'Production workflow',
	);
	expect(view.getByRole('button', { name: 'Save changes' })).toBeEnabled();
	await fireEvent.click(view.getByRole('button', { name: 'Discard changes' }));
	expect(view.getByRole('radio', { name: 'All' })).toBeChecked();
	expect(view.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
	expect(store.load).toHaveBeenCalledOnce();
});

it('keeps workflows reserved by other configurations unavailable in the picker', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [
		{ ...configuration, scope: 'selected', workflowIds: ['workflow'] },
	];
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);

	const option = await view.findByRole('option', { name: /Production workflow/ });
	expect(option).toHaveAttribute('data-disabled');

	await fireEvent.click(option);
	expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
});

it('keeps the workflow picker open so several workflows can be added in a row', async () => {
	const store = useSelfHealingStore();
	store.options.project.workflows.push({ id: 'other', name: 'Other workflow' });
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));

	expect(view.queryByRole('option', { name: 'Production workflow' })).not.toBeInTheDocument();
	await fireEvent.click(view.getByRole('option', { name: 'Other workflow' }));

	expect(
		view.getAllByTestId('self-healing-selected-workflow').map((row) => row.textContent?.trim()),
	).toEqual(['Production workflow', 'Other workflow']);
	// Nothing is left to add, so the picker closes.
	await waitFor(() => expect(view.queryByRole('listbox')).not.toBeInTheDocument());
});

it('reopens the workflow picker when its field is clicked again after it closes', async () => {
	const store = useSelfHealingStore();
	store.options.project.workflows.push({ id: 'other', name: 'Other workflow' });
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
	await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
	await fireEvent.click(await view.findByRole('option', { name: 'Production workflow' }));
	const input = view.getByRole('combobox', { name: 'Workflows' });
	await fireEvent.keyDown(input, { key: 'Escape' });
	await waitFor(() => expect(view.queryByRole('option')).not.toBeInTheDocument());

	await fireEvent.click(input);

	expect(await view.findByRole('option', { name: 'Other workflow' })).toBeVisible();
});

it('reopens the reviewer picker when its field is clicked again after a selection', async () => {
	const store = useSelfHealingStore();
	store.options.project.reviewers.push({
		id: 'maya',
		email: 'maya@example.com',
		firstName: 'Maya',
		lastName: 'Editor',
	});
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });
	await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
	await fireEvent.click(await view.findByRole('option', { name: /Maya Editor/ }));
	await waitFor(() => expect(view.queryByRole('option')).not.toBeInTheDocument());

	await fireEvent.click(view.getByRole('combobox', { name: 'Reviewers' }));

	expect(await view.findByRole('option', { name: 'People from Acme project' })).toBeVisible();
});

it('returns to project settings at the self-healing section', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [configuration];
	const view = await renderView('1');
	await view.findByRole('button', { name: 'Save changes' });
	await fireEvent.click(view.getByRole('button', { name: 'Project settings' }));

	await waitFor(() =>
		expect(router.currentRoute.value).toMatchObject({
			name: VIEWS.PROJECT_SETTINGS,
			params: { projectId: 'project', section: 'self-healing' },
		}),
	);
});

it('returns to the self-healing tab of a personal project', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [configuration];
	await router.push('/projects/project/self-healing/1');
	const view = render(RouterView, { global: { plugins: [router] } });
	await view.findByRole('button', { name: 'Save changes' });
	await fireEvent.click(view.getByRole('button', { name: 'Self-healing' }));

	await waitFor(() =>
		expect(router.currentRoute.value).toMatchObject({
			name: PERSONAL_SELF_HEALING_VIEW,
			params: { projectId: 'project' },
		}),
	);
});

describe('personal project', () => {
	it('creates a personal configuration with the project member group and no reviewer section', async () => {
		const store = useSelfHealingStore();
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		await router.push('/projects/project/self-healing/new');
		const view = render(RouterView, { global: { plugins: [router] } });
		const button = await view.findByRole('button', { name: 'Create configuration' });

		expect(view.queryByText('Reviewers')).not.toBeInTheDocument();
		expect(view.queryByTestId('self-healing-reviewers')).not.toBeInTheDocument();
		expect(view.queryByText(/who reviews its fixes/)).not.toBeInTheDocument();
		await fireEvent.click(button);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				'project',
				expect.objectContaining({ reviewerIds: [], includeAllProjectMembers: true }),
				undefined,
			),
		);
	});

	it.each([
		['/projects/project/settings/self-healing/new', true],
		['/projects/project/self-healing/new', false],
	])(
		'shows the reviewer skeleton only outside the personal tab (%s)',
		async (path, showsReviewers) => {
			const store = useSelfHealingStore();
			vi.spyOn(store, 'load').mockReturnValue(new Promise(() => {}));
			await router.push(path);
			const view = render(RouterView, { global: { plugins: [router] } });

			expect(view.getByTestId('self-healing-config-loading')).toBeVisible();
			expect(!!view.queryByText('Reviewers')).toBe(showsReviewers);
		},
	);

	it('reports a missing configuration without pointing to project settings', async () => {
		await router.push('/projects/project/self-healing/1');
		render(RouterView, { global: { plugins: [router] } });

		await waitFor(() =>
			expect(showError).toHaveBeenCalledWith(
				new Error('This configuration is no longer available.'),
				expect.any(String),
			),
		);
	});

	it('uses the project member group when it saves an existing personal configuration', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [configuration];
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		store.options.project.workflows.push({ id: 'other', name: 'Other workflow' });
		await router.push('/projects/project/self-healing/1');
		const view = render(RouterView, { global: { plugins: [router] } });
		await view.findByRole('button', { name: 'Save changes' });

		await fireEvent.click(view.getByRole('radio', { name: 'Select manually' }));
		await fireEvent.click(view.getAllByRole('button', { name: 'Show popup' })[0]);
		await fireEvent.click(await view.findByRole('option', { name: /Other workflow/ }));
		await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));

		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				'project',
				expect.objectContaining({ reviewerIds: [], includeAllProjectMembers: true }),
				1,
			),
		);
	});
});

it('lists reviewer options alphabetically after the project member group', async () => {
	const store = useSelfHealingStore();
	store.options.project!.reviewers.push(
		{ id: 'zoe', email: 'zoe@example.com', firstName: 'Zoe', lastName: 'Young' },
		{ id: 'email-only', email: 'bob@example.com', firstName: null, lastName: null },
		{ id: 'anna', email: 'anna@example.com', firstName: 'anna', lastName: 'Smith' },
	);
	const view = await renderView('new');
	await view.findByRole('button', { name: 'Create configuration' });

	await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
	await view.findByRole('option', { name: 'People from Acme project' });
	expect(view.getAllByRole('option').map((option) => option.textContent?.trim())).toEqual([
		'People from Acme project',
		expect.stringContaining('anna Smith'),
		expect.stringContaining('bob@example.com'),
		expect.stringContaining('Zoe Young'),
	]);
});

it('shows an email-only reviewer once and allows removal', async () => {
	const store = useSelfHealingStore();
	store.options.project.reviewers = [
		{ id: 'creator', email: 'creator@example.com', firstName: null, lastName: null },
	];
	const view = await renderView('new');
	const reviewer = within(await view.findByTestId('self-healing-selected-reviewer'));

	expect(reviewer.getAllByText(/creator@example\.com/)).toHaveLength(1);
	expect(reviewer.getAllByText(/\(you\)/)).toHaveLength(1);
	await fireEvent.click(reviewer.getByRole('button', { name: 'Remove reviewer' }));
	expect(view.queryByTestId('self-healing-selected-reviewer')).not.toBeInTheDocument();
});

it('keeps a saved unavailable reviewer visible and removable', async () => {
	const store = useSelfHealingStore();
	store.configurations.project = [{ ...configuration, reviewerIds: ['creator', 'unavailable'] }];
	const view = await renderView('1');
	await view.findByRole('button', { name: 'Save changes' });
	const rows = view.getAllByTestId('self-healing-selected-reviewer');
	expect(rows).toHaveLength(2);
	const reviewer = within(rows[1]);
	expect(reviewer.getByText('Reviewer no longer available')).toBeVisible();

	await fireEvent.click(reviewer.getByRole('button', { name: 'Remove reviewer' }));
	expect(view.getAllByTestId('self-healing-selected-reviewer')).toHaveLength(1);
	expect(view.getByText('Test Reviewer (you)')).toBeVisible();
	expect(view.getByRole('button', { name: 'Save changes' })).toBeEnabled();
});

describe('project members', () => {
	it('adds project members from the picker and saves them without individual reviewers', async () => {
		const store = useSelfHealingStore();
		const save = vi.spyOn(store, 'save').mockResolvedValue({
			...configuration,
			reviewerIds: [],
			includeAllProjectMembers: true,
		});
		const view = await renderView('new');
		await view.findByRole('button', { name: 'Create configuration' });
		expect(view.queryByTestId('self-healing-project-members')).not.toBeInTheDocument();

		await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
		const option = await view.findByRole('option', { name: 'People from Acme project' });
		expect(within(option).getByTestId('project-members-icon')).toBeInTheDocument();
		await fireEvent.click(option);

		const group = view.getByTestId('self-healing-project-members');
		expect(group).toHaveTextContent('People from Acme project');
		expect(within(group).getByTestId('project-members-icon')).toBeInTheDocument();
		expect(view.getByTestId('self-healing-selected-reviewer')).toHaveTextContent('Test Reviewer');
		expect(view.getByRole('combobox', { name: 'Reviewers' })).toBeDisabled();
		expect(view.getByText('All eligible project members are included.')).toBeVisible();

		await fireEvent.click(view.getByRole('button', { name: 'Remove reviewer' }));
		expect(view.queryByText('No reviewers yet.')).not.toBeInTheDocument();
		await fireEvent.click(view.getByRole('button', { name: 'Create configuration' }));

		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: [],
				includeAllProjectMembers: true,
				includeSubWorkflows: true,
				enabled: true,
			},
			undefined,
		);
	});

	it('keeps individual reviewers while the project group is selected and after its removal', async () => {
		const store = useSelfHealingStore();
		store.options.project.reviewers.push({
			id: 'maya',
			email: 'maya@example.com',
			firstName: 'Maya',
			lastName: 'Editor',
		});
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		const view = await renderView('new');
		await view.findByRole('button', { name: 'Create configuration' });
		await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
		await fireEvent.click(await view.findByRole('option', { name: /Maya Editor/ }));
		await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
		await fireEvent.click(await view.findByRole('option', { name: 'People from Acme project' }));

		expect(view.getByRole('combobox', { name: 'Reviewers' })).toBeDisabled();
		expect(view.getByText('All eligible project members are included.')).toBeVisible();
		expect(view.getAllByTestId('self-healing-selected-reviewer')).toHaveLength(2);

		await fireEvent.click(
			view.getByRole('button', { name: 'Remove project members from reviewers' }),
		);
		expect(view.getByRole('combobox', { name: 'Reviewers' })).toBeEnabled();
		expect(view.queryByText('All eligible project members are included.')).not.toBeInTheDocument();
		expect(view.getAllByTestId('self-healing-selected-reviewer')).toHaveLength(2);
		await fireEvent.click(view.getByRole('button', { name: 'Create configuration' }));

		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: ['creator', 'maya'],
				includeAllProjectMembers: false,
				includeSubWorkflows: true,
				enabled: true,
			},
			undefined,
		);
	});

	it('does not preselect a creator who cannot review in the project', async () => {
		const store = useSelfHealingStore();
		store.options.project.reviewers = [
			{ id: 'maya', email: 'maya@example.com', firstName: 'Maya', lastName: 'Editor' },
		];
		const view = await renderView('new');
		expect(await view.findByRole('button', { name: 'Create configuration' })).toBeDisabled();
		expect(view.queryByTestId('self-healing-selected-reviewer')).not.toBeInTheDocument();
		expect(view.getByText('No reviewers yet.')).toBeVisible();

		await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
		await fireEvent.click(await view.findByRole('option', { name: 'People from Acme project' }));
		expect(view.getByRole('button', { name: 'Create configuration' })).toBeEnabled();
	});

	it('removes saved project members and requires another reviewer', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [
			{ ...configuration, reviewerIds: [], includeAllProjectMembers: true },
		];
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		const view = await renderView('1');
		expect(await view.findByTestId('self-healing-project-members')).toHaveTextContent(
			'People from Acme project',
		);
		expect(view.queryByTestId('self-healing-selected-reviewer')).not.toBeInTheDocument();

		await fireEvent.click(
			view.getByRole('button', { name: 'Remove project members from reviewers' }),
		);
		expect(view.queryByTestId('self-healing-project-members')).not.toBeInTheDocument();
		expect(view.getByText('No reviewers yet.')).toBeVisible();
		expect(view.getByRole('button', { name: 'Save changes' })).toBeDisabled();

		await fireEvent.click(view.getByRole('button', { name: 'Show popup' }));
		await fireEvent.click(await view.findByRole('option', { name: /Test Reviewer/ }));
		await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));
		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: ['creator'],
				includeAllProjectMembers: false,
				includeSubWorkflows: false,
			},
			1,
		);
	});

	it('keeps project members with individual reviewers when saving edits', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [{ ...configuration, includeAllProjectMembers: true }];
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		const view = await renderView('1');
		await view.findByTestId('self-healing-project-members');
		await fireEvent.click(view.getByRole('button', { name: 'Remove reviewer' }));
		await fireEvent.click(view.getByRole('button', { name: 'Save changes' }));

		expect(save).toHaveBeenCalledWith(
			'project',
			{
				scope: 'all',
				workflowIds: [],
				reviewerIds: [],
				includeAllProjectMembers: true,
				includeSubWorkflows: false,
			},
			1,
		);
	});
});

describe('URL query prefill', () => {
	beforeEach(() => {
		const store = useSelfHealingStore();
		store.options.project.workflows = [
			{ id: 'wf-1', name: 'Workflow One' },
			{ id: 'wf-2', name: 'Workflow Two' },
			{ id: 'wf-reserved', name: 'Reserved Workflow' },
		];
	});

	it('preselects valid workflows and settings from query parameters on a new configuration', async () => {
		const store = useSelfHealingStore();
		const save = vi.spyOn(store, 'save').mockResolvedValue(configuration);
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { scope: 'selected', workflowIds: ['wf-1', 'wf-2'], includeSubWorkflows: 'false' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		const rows = await view.findAllByTestId('self-healing-selected-workflow');
		expect(rows.map((row) => row.textContent)).toEqual([
			expect.stringContaining('Workflow One'),
			expect.stringContaining('Workflow Two'),
		]);
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
		expect(view.getByRole('switch', { name: 'Include sub-workflows' })).not.toBeChecked();

		await fireEvent.click(view.getByRole('button', { name: 'Create configuration' }));
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				'project',
				{
					scope: 'selected',
					workflowIds: ['wf-1', 'wf-2'],
					reviewerIds: ['creator'],
					includeAllProjectMembers: false,
					includeSubWorkflows: false,
					enabled: true,
				},
				undefined,
			),
		);
	});

	it('accepts repeated workflowIds query params and switches to selected scope implicitly', async () => {
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: ['wf-1', 'wf-2', 'wf-1'] },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		const rows = await view.findAllByTestId('self-healing-selected-workflow');
		expect(rows).toHaveLength(2);
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
		expect(view.getByRole('switch', { name: 'Include sub-workflows' })).toBeChecked();
	});

	it('ignores unknown and reserved workflow IDs from query parameters', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [
			{ ...configuration, id: 9, scope: 'selected', workflowIds: ['wf-reserved'] },
		];
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: ['missing-id', 'wf-reserved', 'wf-1'] },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		const rows = await view.findAllByTestId('self-healing-selected-workflow');
		expect(rows).toHaveLength(1);
		expect(rows[0]).toHaveTextContent('Workflow One');
		expect(view.getByRole('button', { name: 'Create configuration' })).toBeEnabled();
	});

	it('uses selected scope when a link has workflow IDs but none of them is valid', async () => {
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: 'missing-id', includeSubWorkflows: 'invalid' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		expect(await view.findByRole('button', { name: 'Create configuration' })).toBeDisabled();
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
		expect(view.getByRole('switch', { name: 'Include sub-workflows' })).toBeChecked();
	});

	it('matches each workflowIds value as one whole workflow ID', async () => {
		const store = useSelfHealingStore();
		store.options.project.workflows.push({ id: 'wf-1,wf-2', name: 'Comma Workflow' });
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: 'wf-1,wf-2' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		const rows = await view.findAllByTestId('self-healing-selected-workflow');
		expect(rows).toHaveLength(1);
		expect(rows[0]).toHaveTextContent('Comma Workflow');
	});

	it('applies a new prefill when only the query changes', async () => {
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: 'wf-1' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });
		expect(await view.findByTestId('self-healing-selected-workflow')).toHaveTextContent(
			'Workflow One',
		);

		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { workflowIds: 'wf-2' },
		});

		await waitFor(() =>
			expect(view.getByTestId('self-healing-selected-workflow')).toHaveTextContent('Workflow Two'),
		);
	});

	it('ignores scope=all when an all-workflows configuration already exists', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [configuration];
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { scope: 'all' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		expect(await view.findByRole('button', { name: 'Create configuration' })).toBeDisabled();
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
	});

	it('keeps scope=selected when workflowIds are all filtered out', async () => {
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { scope: 'selected', workflowIds: 'missing-id' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		expect(await view.findByRole('button', { name: 'Create configuration' })).toBeDisabled();
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
		expect(view.queryByTestId('self-healing-selected-workflow')).not.toBeInTheDocument();
	});

	it('ignores prefill query parameters when editing an existing configuration', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [configuration];
		await router.push({
			path: '/projects/project/settings/self-healing/1',
			query: { scope: 'selected', workflowIds: 'wf-1', includeSubWorkflows: 'true' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		expect(await view.findByRole('button', { name: 'Save changes' })).toBeDisabled();
		expect(view.getByRole('radio', { name: 'All' })).toBeChecked();
		expect(view.getByRole('switch', { name: 'Include sub-workflows' })).not.toBeChecked();
	});

	it('gives workflowIds precedence over scope=all on a new configuration', async () => {
		await router.push({
			path: '/projects/project/settings/self-healing/new',
			query: { scope: 'all', workflowIds: 'wf-1' },
		});
		const view = render(RouterView, { global: { plugins: [router] } });

		const rows = await view.findAllByTestId('self-healing-selected-workflow');
		expect(rows).toHaveLength(1);
		expect(rows[0]).toHaveTextContent('Workflow One');
		expect(view.getByRole('radio', { name: 'Select manually' })).toBeChecked();
	});

	it('keeps unsaved edits when an unrelated query parameter or hash changes', async () => {
		const store = useSelfHealingStore();
		store.configurations.project = [configuration];
		const loadSpy = vi.spyOn(store, 'load').mockResolvedValue();
		const view = await renderView('1');

		const subWorkflowSwitch = await view.findByRole('switch', { name: 'Include sub-workflows' });
		expect(subWorkflowSwitch).not.toBeChecked();
		await fireEvent.click(subWorkflowSwitch);
		expect(subWorkflowSwitch).toBeChecked();
		expect(loadSpy).toHaveBeenCalledTimes(1);

		await router.push({
			path: '/projects/project/settings/self-healing/1',
			query: { sourceControl: 'push' },
			hash: '#section',
		});
		await waitAllPromises();

		expect(loadSpy).toHaveBeenCalledTimes(1);
		expect(subWorkflowSwitch).toBeChecked();
		expect(view.getByRole('button', { name: 'Save changes' })).toBeEnabled();
	});
});
