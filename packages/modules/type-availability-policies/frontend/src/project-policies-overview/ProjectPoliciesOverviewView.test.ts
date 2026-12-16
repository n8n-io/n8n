import type {
	InstanceTypeAccess,
	ProjectPolicySummary,
	TeamProjectTypeAccess,
	TypeProjectAccessResponse,
} from '@n8n/api-types';
import {
	createComponentRenderer,
	waitAllPromises as flushPromises,
} from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createTestingPinia } from '@pinia/testing';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ProjectPoliciesOverviewView from './ProjectPoliciesOverviewView.vue';
import { mockProjectPolicy } from '../__tests__/mocks';
import { findPopupItem, OPTION, popupLabels } from '../__tests__/popups';
import {
	INSTANCE_POLICY_VIEW,
	POLICIES_LANDING_VIEW,
	PROJECT_POLICY_VIEW,
} from '../type-availability-policies.constants';
import { setProjectPoliciesFlag } from '../__tests__/projectPoliciesFlag';

const { push, replace, showMessage, track, api } = vi.hoisted(() => ({
	push: vi.fn(),
	replace: vi.fn(),
	showMessage: vi.fn(),
	track: vi.fn(),
	api: {
		fetchProjectPolicies: vi.fn(),
		createProjectPolicy: vi.fn(),
		deleteProjectPolicy: vi.fn(),
		fetchInstanceAccess: vi.fn(),
		fetchNodeTypeSummaries: vi.fn(),
		fetchCredentialTypeSummaries: vi.fn(),
		fetchTypeProjectAccess: vi.fn(),
	},
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({}),
	useRouter: () => ({ push, replace }),
}));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showMessage }) }));
vi.mock('../type-availability-policies.api', () => api);
vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

// The add-project menu does not open in jsdom, so a native select stands in for that one.
// The table filter keeps the real select: this view opens it and reads its menu.
vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	const { defineComponent, h } = await import('vue');
	return {
		...actual,
		N8nSelect2: defineComponent({
			name: 'N8nSelect2',
			inheritAttrs: false,
			props: {
				modelValue: { type: [String, Number], default: undefined },
				items: { type: Array, default: () => [] },
				disabled: { type: Boolean, default: false },
			},
			emits: ['update:modelValue'],
			setup(props, { attrs, slots, emit }) {
				return () => {
					if (attrs['data-test-id'] === 'add-project-policy-select') {
						const items = props.items ?? [];
						return h(
							'select',
							{
								...attrs,
								value: props.modelValue ?? '',
								disabled: props.disabled || undefined,
								onChange: (event: Event) => {
									const target = event.target;
									if (!(target instanceof HTMLSelectElement)) return;
									emit('update:modelValue', target.value);
								},
							},
							items.map((item) => {
								const option = item as { value?: string | number; label?: string };
								return h(
									'option',
									{ value: option.value, key: String(option.value) },
									option.label,
								);
							}),
						);
					}

					return h(
						actual.N8nSelect2,
						{
							...attrs,
							modelValue: props.modelValue,
							// The mock declares items as a plain array. N8nSelect2 expects its item type.
							items: props.items as never,
							disabled: props.disabled,
							'onUpdate:modelValue': (
								value: string | number | Array<string | number> | undefined,
							) => {
								emit('update:modelValue', value);
							},
						},
						slots,
					);
				};
			},
		}),
	};
});

const INSTANCE = {
	node: { allowed: 40, restricted: 46 },
	credential: { allowed: 20, restricted: 3 },
};

const withPolicy = (
	projectId: string,
	name: string,
	overrides: Partial<ProjectPolicySummary> = {},
) =>
	mockProjectPolicy({
		projectId,
		name,
		hasPolicy: true,
		updatedAt: '2026-11-20T10:00:00.000Z',
		memberCount: 4,
		node: {
			restricted: 5,
			optedIn: 0,
			effective: { allowed: 35, restricted: 51 },
			version: 3,
		},
		credential: {
			restricted: 0,
			optedIn: 0,
			effective: INSTANCE.credential,
			version: 1,
		},
		...overrides,
	});

const withoutPolicy = (projectId: string, name: string) =>
	mockProjectPolicy({
		projectId,
		name,
		node: { restricted: 0, optedIn: 0, effective: INSTANCE.node, version: 0 },
		credential: { restricted: 0, optedIn: 0, effective: INSTANCE.credential, version: 0 },
	});

// 9 team projects, 6 with a policy.
const PROJECTS = [
	withPolicy('finance', 'Finance Automation'),
	withPolicy('marketing', 'Marketing'),
	withPolicy('sales', 'Sales'),
	withPolicy('support', 'Support'),
	withPolicy('legal', 'Legal'),
	withPolicy('it', 'IT Operations'),
	withoutPolicy('people-ops', 'People Ops'),
	withoutPolicy('data', 'Data Team'),
	withoutPolicy('growth', 'Growth'),
];

const renderView = createComponentRenderer(ProjectPoliciesOverviewView, {
	global: {
		stubs: {
			N8nTooltip: {
				props: ['disabled'],
				template:
					'<div><slot /><span v-if="!disabled" data-test-id="tooltip-content"><slot name="content" /></span></div>',
			},
		},
	},
});

function render(
	scopes = ['nodeTypePolicy:manage', 'credentialTypePolicy:manage'],
	{ projectPoliciesEnabled = true } = {},
) {
	const pinia = createTestingPinia({ stubActions: false });
	useSettingsStore().isModuleActive = vi.fn(() => true);
	setProjectPoliciesFlag(projectPoliciesEnabled);
	useRBACStore().setGlobalScopes(scopes as never);
	return renderView({ pinia });
}

async function renderLoaded(projects = PROJECTS) {
	api.fetchProjectPolicies.mockResolvedValue({ projects, instance: INSTANCE });
	const view = render();
	await view.findByTestId('project-policies-table');
	return view;
}

function rowOf(container: Element, name: string) {
	const row = [...container.querySelectorAll('tr')].find((candidate) =>
		candidate.textContent?.includes(name),
	);
	if (!row) throw new Error(`No row for ${name}`);
	return row as HTMLElement;
}

const NOTION_TRIGGER = 'n8n-nodes-base.notionTrigger';
const ANTHROPIC = '@n8n/n8n-nodes-langchain.lmChatAnthropic';

const listed = (name: string): InstanceTypeAccess => ({
	name,
	access: 'allow',
	matchedRuleId: null,
});

// The instance lists no tool variant, so the picker must not offer the one in the summaries.
const NODE_ACCESS = [NOTION_TRIGGER, 'n8n-nodes-base.notion', ANTHROPIC].map(listed);
const CREDENTIAL_ACCESS = ['notionApi'].map(listed);

const summary = (displayName: string) => ({ displayName, hidden: false });
const NODE_SUMMARIES = new Map([
	[NOTION_TRIGGER, summary('Notion Trigger')],
	['n8n-nodes-base.notion', summary('Notion')],
	['n8n-nodes-base.notionTool', summary('Notion Tool')],
	[ANTHROPIC, summary('Anthropic Chat Model')],
]);
const CREDENTIAL_SUMMARIES = new Map([['notionApi', { displayName: 'Notion API' }]]);

function projectAccess(
	instance: InstanceTypeAccess['access'],
	sourceOf: (projectId: string) => Omit<TeamProjectTypeAccess, 'projectId'>,
): TypeProjectAccessResponse {
	return {
		instance: { name: 'picked', access: instance, matchedRuleId: null },
		projects: PROJECTS.map(({ projectId }) => ({ projectId, ...sourceOf(projectId) })),
	};
}

const TYPE_ACCESS_LABEL = 'Check which projects can use a node or credential';

async function pickType(view: Awaited<ReturnType<typeof renderLoaded>>, label: string) {
	const input = view.getByRole('combobox', { name: TYPE_ACCESS_LABEL });
	await userEvent.click(input);
	await userEvent.type(input, label);
	await userEvent.click(await findPopupItem(OPTION, label));
}

function typeAccessCell(container: Element, name: string) {
	return within(rowOf(container, name)).getByTestId('project-policies-type-access-cell');
}

/** The confirm renders in a portal, outside the rendered component. */
const findConfirm = async () => await within(document.body).findByRole('dialog');

async function openMenu(row: HTMLElement) {
	await fireEvent.click(within(row).getByTestId('project-policies-menu-trigger'));
}

describe('ProjectPoliciesOverviewView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		api.deleteProjectPolicy.mockResolvedValue({ success: true });
		api.fetchInstanceAccess.mockImplementation(async (_context, kind: 'node' | 'credential') => ({
			scopeId: null,
			version: 1,
			defaultAction: 'allow',
			types: kind === 'node' ? NODE_ACCESS : CREDENTIAL_ACCESS,
		}));
		api.fetchNodeTypeSummaries.mockResolvedValue(NODE_SUMMARIES);
		api.fetchCredentialTypeSummaries.mockResolvedValue(CREDENTIAL_SUMMARIES);
	});

	it('shows the title, the instance row first, and one row for each team project', async () => {
		const { getByText, container } = await renderLoaded();

		expect(getByText('Project policies')).toBeInTheDocument();
		const bodyRows = [...container.querySelectorAll('tbody tr')];
		expect(bodyRows).toHaveLength(10);
		expect(bodyRows[0]).toHaveTextContent('Global instance policy');
		expect(bodyRows[0]).toHaveTextContent('The baseline every project starts from');
		expect(within(bodyRows[0] as HTMLElement).queryByRole('checkbox')).not.toBeInTheDocument();
	});

	it('names who sets the policy of each project', async () => {
		const { getAllByTestId } = await renderLoaded();

		const labels = getAllByTestId('project-policies-set-by').map((cell) =>
			cell.textContent?.trim(),
		);
		expect(labels.filter((label) => label === 'Project policy')).toHaveLength(6);
		// The 3 projects without a policy, and the instance row.
		expect(labels.filter((label) => label === 'Instance policy')).toHaveLength(4);
	});

	it('shows the effective counts that the server returned, and the instance counts on its row', async () => {
		const { container } = await renderLoaded();

		const counts = (name: string) =>
			within(rowOf(container, name))
				.getAllByRole('img')
				.map((cell) => cell.getAttribute('aria-label'))
				.filter(Boolean);

		expect(counts('Finance Automation')).toEqual([
			'35 allowed · 51 restricted',
			'20 allowed · 3 restricted',
		]);
		expect(counts('Global instance policy')).toEqual([
			'40 allowed · 46 restricted',
			'20 allowed · 3 restricted',
		]);
	});

	it('narrows the rows with the search and says when no project matches', async () => {
		const { getByTestId, queryByText, container, queryByTestId, findByTestId } =
			await renderLoaded();

		await fireEvent.update(getByTestId('project-policies-search'), 'fin');
		await waitFor(() => expect(queryByText('Marketing')).not.toBeInTheDocument());
		expect(rowOf(container, 'Finance Automation')).toBeInTheDocument();
		expect(queryByTestId('project-policies-no-match')).not.toBeInTheDocument();

		await fireEvent.update(getByTestId('project-policies-search'), 'zzz');
		expect(await findByTestId('project-policies-no-match')).toHaveTextContent('No project matches');
		// The instance row stays.
		expect(rowOf(container, 'Global instance policy')).toBeInTheDocument();
	});

	it('keeps the projects that have their own policy with the Project policy filter', async () => {
		const { getByRole, queryByText, getByText } = await renderLoaded();

		await userEvent.click(getByRole('combobox', { name: 'Filter by who sets the policy' }));
		expect(await findPopupItem(OPTION, 'All projects (9)')).toBeInTheDocument();
		expect(await findPopupItem(OPTION, 'Instance policy (3)')).toBeInTheDocument();
		await userEvent.click(await findPopupItem(OPTION, 'Project policy (6)'));

		await waitFor(() => expect(queryByText('People Ops')).not.toBeInTheDocument());
		expect(getByText('Finance Automation')).toBeInTheDocument();
	});

	it('lists the projects with their own policy first, then by name, and reverses on the Set by header', async () => {
		const { getAllByTestId, getByRole } = await renderLoaded();
		const projectIds = () =>
			getAllByTestId('project-policies-open-project').map((button) => button.dataset.projectId);

		expect(projectIds()).toEqual([
			'finance',
			'it',
			'legal',
			'marketing',
			'sales',
			'support',
			'data',
			'growth',
			'people-ops',
		]);

		await fireEvent.click(getByRole('button', { name: 'Set by' }));

		await waitFor(() =>
			expect(projectIds()).toEqual([
				'data',
				'growth',
				'people-ops',
				'finance',
				'it',
				'legal',
				'marketing',
				'sales',
				'support',
			]),
		);
	});

	it('opens the project policy page on a row click and on Edit policy', async () => {
		const { getAllByTestId, container, findByText } = await renderLoaded();

		await fireEvent.click(getAllByTestId('project-policies-open-project')[0]);
		expect(push).toHaveBeenLastCalledWith({
			name: PROJECT_POLICY_VIEW,
			params: { teamProjectId: 'finance' },
		});

		await openMenu(rowOf(container, 'Marketing'));
		await fireEvent.click(await findByText('Edit policy'));
		expect(push).toHaveBeenLastCalledWith({
			name: PROJECT_POLICY_VIEW,
			params: { teamProjectId: 'marketing' },
		});
		expect(track.mock.calls).toEqual([
			[
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY,
				{ project_id: 'finance', source: 'all_projects' },
			],
			[
				TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY,
				{ project_id: 'marketing', source: 'all_projects' },
			],
		]);
	});

	it('opens the instance policy page from the instance row', async () => {
		const { getByTestId } = await renderLoaded();

		await fireEvent.click(getByTestId('project-policies-open-instance'));

		expect(push).toHaveBeenCalledWith({ name: INSTANCE_POLICY_VIEW });
		expect(track).not.toHaveBeenCalled();
	});

	it('offers Delete policy as available only for a project that has its own policy', async () => {
		const { container, findByText } = await renderLoaded();

		await openMenu(rowOf(container, 'People Ops'));
		await findByText('Edit policy');
		expect((await findByText('Delete policy')).closest('[role="menuitem"]')).toHaveAttribute(
			'aria-disabled',
			'true',
		);
	});

	it('has no Delete policy item in the menu of the instance row', async () => {
		const { container, findByText, queryByText } = await renderLoaded();

		await openMenu(rowOf(container, 'Global instance policy'));
		await findByText('Edit policy');
		expect(queryByText('Delete policy')).not.toBeInTheDocument();
	});

	it('deletes one policy after a confirm, sends the listed versions and shows the project as following the instance', async () => {
		const { container, findByText, getByRole } = await renderLoaded();
		api.fetchProjectPolicies.mockResolvedValue({
			projects: PROJECTS.map((project) =>
				project.projectId === 'finance' ? withoutPolicy('finance', 'Finance Automation') : project,
			),
			instance: INSTANCE,
		});

		await openMenu(rowOf(container, 'Finance Automation'));
		await fireEvent.click(await findByText('Delete policy'));
		const confirm = await findConfirm();
		expect(confirm).toHaveTextContent('Delete Finance Automation policy?');
		expect(api.deleteProjectPolicy).not.toHaveBeenCalled();

		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policy' }));

		await waitFor(() =>
			expect(api.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'finance', {
				nodeTypesVersion: 3,
				credentialTypesVersion: 1,
			}),
		);
		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'success', title: 'Finance Automation policy deleted' }),
			),
		);
		await waitFor(() =>
			expect(rowOf(container, 'Finance Automation')).toHaveTextContent('Instance policy'),
		);
		expect(getByRole('button', { name: 'Add project policy' })).toBeInTheDocument();
	});

	it('deletes the selected policies after a confirm and clears the selection', async () => {
		const { getByRole, queryByRole } = await renderLoaded();

		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance Automation' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Select Marketing' }));
		await fireEvent.click(getByRole('button', { name: 'Delete' }));
		const confirm = await findConfirm();
		expect(confirm).toHaveTextContent('Delete 2 project policies?');

		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policies' }));

		await waitFor(() => expect(api.deleteProjectPolicy).toHaveBeenCalledTimes(2));
		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: '2 project policies deleted',
				message: 'The projects follow the instance policy again.',
			}),
		);
		await waitFor(() => expect(queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
	});

	it('has a checkbox only for a project that has its own policy', async () => {
		const { getByRole, queryByRole } = await renderLoaded();

		expect(getByRole('checkbox', { name: 'Select Finance Automation' })).toBeInTheDocument();
		expect(queryByRole('checkbox', { name: 'Select People Ops' })).not.toBeInTheDocument();
	});

	it('selects every project that has a policy with the checkbox in the header', async () => {
		const { getByRole, getAllByText } = await renderLoaded();

		await fireEvent.click(getByRole('checkbox', { name: 'Select all projects with a policy' }));

		// The bar and its live region both say it.
		expect(getAllByText('6 rows selected').length).toBeGreaterThan(0);
		expect(getByRole('checkbox', { name: 'Select Finance Automation' })).toBeChecked();
	});

	it('names the policies that did not delete, keeps them selected and reloads on a stale version', async () => {
		api.deleteProjectPolicy.mockImplementation(async (_context, projectId: string) => {
			if (projectId === 'marketing') {
				throw new ResponseError('The policy changed', { httpStatusCode: 409 });
			}
			return { success: true };
		});
		const { getByRole, findByRole } = await renderLoaded();

		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance Automation' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Select Marketing' }));
		await fireEvent.click(getByRole('button', { name: 'Delete' }));
		const confirm = await findConfirm();
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policies' }));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: '1 project policy deleted',
				message: 'The projects follow the instance policy again.',
			}),
		);
		expect(showMessage).toHaveBeenCalledWith({
			type: 'error',
			title: '1 policy was not deleted',
			message:
				'Not deleted: Marketing. The policy changed after you opened this page. Check the policy and try again.',
		});
		// The list loads again, after the first read.
		expect(api.fetchProjectPolicies).toHaveBeenCalledTimes(2);
		// The page behind the confirm is hidden from the accessibility tree until the confirm closes.
		expect(await findByRole('checkbox', { name: 'Select Marketing' })).toBeChecked();
	});

	it.each([
		{
			case: 'a server error',
			sales: new ResponseError('Internal error', { httpStatusCode: 500 }),
			marketing: new ResponseError('Internal error', { httpStatusCode: 500 }),
			message: 'Not deleted: Marketing, Sales.',
		},
		{
			case: 'a stale version and a server error',
			sales: new ResponseError('Internal error', { httpStatusCode: 500 }),
			marketing: new ResponseError('The policy changed', { httpStatusCode: 409 }),
			message:
				'Not deleted: Marketing, Sales. The policy changed after you opened this page. Check the policy and try again.',
		},
		{
			case: 'two stale versions',
			sales: new ResponseError('The policy changed', { httpStatusCode: 409 }),
			marketing: new ResponseError('The policy changed', { httpStatusCode: 409 }),
			message:
				'Not deleted: Marketing, Sales. 2 policies changed after you opened this page. Check them and try again.',
		},
	])(
		'names every project that failed a bulk delete, with $case',
		async ({ sales, marketing, message }) => {
			api.deleteProjectPolicy.mockImplementation(async (_context, projectId: string) => {
				if (projectId === 'marketing') throw marketing;
				if (projectId === 'sales') throw sales;
				return { success: true };
			});
			const { getByRole } = await renderLoaded();

			await fireEvent.click(getByRole('checkbox', { name: 'Select Finance Automation' }));
			await fireEvent.click(getByRole('checkbox', { name: 'Select Marketing' }));
			await fireEvent.click(getByRole('checkbox', { name: 'Select Sales' }));
			await fireEvent.click(getByRole('button', { name: 'Delete' }));
			const confirm = await findConfirm();
			await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policies' }));

			await waitFor(() =>
				expect(showMessage).toHaveBeenCalledWith({
					type: 'error',
					title: '2 policies were not deleted',
					message,
				}),
			);
		},
	);

	it('keeps the selected rows that were not part of a delete from the row menu', async () => {
		const { getByRole, findByRole, container, findByText } = await renderLoaded();

		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance Automation' }));
		await fireEvent.click(getByRole('checkbox', { name: 'Select Marketing' }));
		await openMenu(rowOf(container, 'Sales'));
		await fireEvent.click(await findByText('Delete policy'));
		const confirm = await findConfirm();
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policy' }));

		await waitFor(() =>
			expect(api.deleteProjectPolicy).toHaveBeenCalledWith(
				expect.anything(),
				'sales',
				expect.anything(),
			),
		);
		await waitFor(() => expect(showMessage).toHaveBeenCalled());
		expect(await findByRole('checkbox', { name: 'Select Finance Automation' })).toBeChecked();
		expect(await findByRole('checkbox', { name: 'Select Marketing' })).toBeChecked();
	});

	it('keeps the confirm open until the list reloads after a delete', async () => {
		const { container, findByText } = await renderLoaded();
		let finishReload: (value: unknown) => void = () => {};
		api.fetchProjectPolicies.mockReturnValue(
			new Promise((resolve) => {
				finishReload = resolve;
			}),
		);

		await openMenu(rowOf(container, 'Sales'));
		await fireEvent.click(await findByText('Delete policy'));
		const confirm = await findConfirm();
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policy' }));
		await waitFor(() => expect(api.deleteProjectPolicy).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(api.fetchProjectPolicies).toHaveBeenCalledTimes(2));

		// The dialog is still there, so the admin sees that work goes on, and no second delete starts.
		expect(await findConfirm()).toHaveTextContent('Delete Sales policy?');
		expect(showMessage).not.toHaveBeenCalled();

		finishReload({ projects: PROJECTS, instance: INSTANCE });

		await waitFor(() =>
			expect(within(document.body).queryByRole('dialog')).not.toBeInTheDocument(),
		);
		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', title: 'Sales policy deleted' }),
		);
	});

	it('counts a 404 from the delete as deleted', async () => {
		api.deleteProjectPolicy.mockRejectedValue(
			new ResponseError('No policy', { httpStatusCode: 404 }),
		);
		const { container, findByText } = await renderLoaded();

		await openMenu(rowOf(container, 'Sales'));
		await fireEvent.click(await findByText('Delete policy'));
		const confirm = await findConfirm();
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policy' }));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'success', title: 'Sales policy deleted' }),
			),
		);
		expect(showMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
	});

	it('drops a selected row from the selection when the search hides it', async () => {
		const { getByRole, getByTestId, queryByRole } = await renderLoaded();

		await fireEvent.click(getByRole('checkbox', { name: 'Select Finance Automation' }));
		expect(getByRole('button', { name: 'Delete' })).toBeInTheDocument();

		await fireEvent.update(getByTestId('project-policies-search'), 'Marketing');

		await waitFor(() => expect(queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
		expect(api.deleteProjectPolicy).not.toHaveBeenCalled();
	});

	it('warns that the list is stale when it does not reload after a delete', async () => {
		const { container, findByText } = await renderLoaded();
		api.fetchProjectPolicies.mockRejectedValue(new Error('offline'));

		await openMenu(rowOf(container, 'Sales'));
		await fireEvent.click(await findByText('Delete policy'));
		const confirm = await findConfirm();
		await fireEvent.click(within(confirm).getByRole('button', { name: 'Delete policy' }));

		await waitFor(() =>
			expect(showMessage).toHaveBeenCalledWith({
				type: 'warning',
				title: 'The list did not update',
				message: 'The policy change was saved. Reload the page to see the current list.',
			}),
		);
		expect(showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'success', title: 'Sales policy deleted' }),
		);
	});

	it('opens the add dialog with the project of a row that has no policy of its own', async () => {
		const { getAllByTestId, findByTestId } = await renderLoaded();

		await fireEvent.click(
			getAllByTestId('project-policies-open-project').find(
				(button) => button.dataset.projectId === 'people-ops',
			)!,
		);

		expect(await findByTestId('add-project-policy-dialog')).toBeInTheDocument();
		expect(push).not.toHaveBeenCalled();
		expect(track).not.toHaveBeenCalled();
		expect(await findByTestId('add-project-policy-select')).toHaveValue('people-ops');
	});

	it('disables Add project policy when every project has a policy', async () => {
		const { getByTestId } = await renderLoaded(PROJECTS.filter((project) => project.hasPolicy));

		expect(getByTestId('project-policies-add')).toBeDisabled();
		expect(getByTestId('tooltip-content')).toHaveTextContent(
			'Every team project already has a custom policy.',
		);
	});

	it('goes back to the policies landing page', async () => {
		const { getByRole } = await renderLoaded();

		await fireEvent.click(getByRole('button', { name: /Node and credential policies/ }));

		expect(push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW });
	});

	it('shows an error with a retry when the first read fails', async () => {
		api.fetchProjectPolicies.mockRejectedValueOnce(new Error('offline'));
		api.fetchProjectPolicies.mockResolvedValue({ projects: PROJECTS, instance: INSTANCE });
		const { findByTestId, getByRole } = render();

		expect(await findByTestId('project-policies-load-error')).toHaveTextContent(
			'The projects did not load.',
		);
		await fireEvent.click(getByRole('button', { name: 'Retry' }));

		expect(await findByTestId('project-policies-table')).toBeInTheDocument();
	});

	it('sends the admin to the landing page when project policies are off', async () => {
		const { queryByTestId } = render(undefined, { projectPoliciesEnabled: false });
		await flushPromises();

		expect(replace).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW });
		expect(api.fetchProjectPolicies).not.toHaveBeenCalled();
		expect(queryByTestId('project-policies-overview-view')).not.toBeInTheDocument();
	});

	it('sends a user with one policy scope to the instance page', async () => {
		api.fetchProjectPolicies.mockResolvedValue({ projects: [], instance: INSTANCE });
		const { queryByTestId } = render(['nodeTypePolicy:manage']);
		await flushPromises();

		expect(replace).toHaveBeenCalledWith({ name: INSTANCE_POLICY_VIEW });
		expect(api.fetchProjectPolicies).not.toHaveBeenCalled();
		expect(queryByTestId('project-policies-overview-view')).not.toBeInTheDocument();
	});
	describe('Check access to a node or credential', () => {
		it('offers the types that the instance lists, grouped under Nodes and Credentials', async () => {
			const view = await renderLoaded();
			const input = view.getByRole('combobox', { name: TYPE_ACCESS_LABEL });
			expect(input).toHaveAttribute('placeholder', 'Check access to a node or credential');

			await userEvent.click(input);
			await userEvent.type(input, 'notion');

			await findPopupItem(OPTION, 'Notion Trigger');
			expect(popupLabels(OPTION)).toEqual(['Notion', 'Notion Trigger', 'Notion API']);
			const listbox = document.querySelector('[role="listbox"]') as HTMLElement;
			expect(within(listbox).getByText('Nodes')).toBeInTheDocument();
			expect(within(listbox).getByText('Credentials')).toBeInTheDocument();
		});

		it('lists every type again when the admin opens the field after a pick', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('deny', () => ({ access: 'deny', source: 'instance-lock' })),
			);
			const view = await renderLoaded();
			await pickType(view, 'Notion Trigger');
			await view.findByText('Notion Trigger access');

			// The admin leaves the field, then comes back to it.
			await userEvent.tab();
			await userEvent.click(view.getByRole('combobox', { name: TYPE_ACCESS_LABEL }));

			expect(await findPopupItem(OPTION, 'Anthropic Chat Model')).toBeInTheDocument();
		});

		it('disables the field and keeps the table when the type lists do not load', async () => {
			api.fetchInstanceAccess.mockRejectedValue(new Error('offline'));
			const view = await renderLoaded();

			await waitFor(() =>
				expect(view.getByRole('combobox', { name: TYPE_ACCESS_LABEL })).toBeDisabled(),
			);
			expect(rowOf(view.container, 'Finance Automation')).toBeInTheDocument();
		});

		it('offers no type before the display names load', async () => {
			const summaries = createDeferredPromise<typeof NODE_SUMMARIES>();
			api.fetchNodeTypeSummaries.mockReturnValue(summaries.promise);
			const view = await renderLoaded();
			const input = view.getByRole('combobox', { name: TYPE_ACCESS_LABEL });

			await userEvent.click(input);
			await userEvent.type(input, 'notion');
			expect(popupLabels(OPTION)).toEqual([]);

			summaries.resolve(NODE_SUMMARIES);
			await findPopupItem(OPTION, 'Notion Trigger');
			expect(popupLabels(OPTION)).toEqual(['Notion', 'Notion Trigger', 'Notion API']);
		});

		it('filters on the first key typed after the field is cleared', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('deny', () => ({ access: 'deny', source: 'instance-lock' })),
			);
			const view = await renderLoaded();
			await pickType(view, 'Notion Trigger');
			await view.findByText('Notion Trigger access');

			await userEvent.click(view.getByRole('button', { name: 'Clear selection' }));
			await userEvent.keyboard('h');

			await findPopupItem(OPTION, 'Anthropic Chat Model');
			expect(popupLabels(OPTION)).toEqual(['Anthropic Chat Model']);
		});

		it('lists at most 50 types of a kind and keeps the picked type in the list', async () => {
			const names = Array.from({ length: 60 }, (_, index) => `n8n-nodes-base.many${index}`);
			const label = (index: number) => `Type ${String(index).padStart(2, '0')}`;
			api.fetchInstanceAccess.mockImplementation(async (_context, kind: 'node' | 'credential') => ({
				scopeId: null,
				version: 1,
				defaultAction: 'allow',
				types: kind === 'node' ? names.map(listed) : CREDENTIAL_ACCESS,
			}));
			api.fetchNodeTypeSummaries.mockResolvedValue(
				new Map(names.map((name, index) => [name, summary(label(index))])),
			);
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('allow', () => ({ access: 'allow', source: 'instance' })),
			);
			const view = await renderLoaded();
			const input = view.getByRole('combobox', { name: TYPE_ACCESS_LABEL });

			await userEvent.click(input);
			await findPopupItem(OPTION, 'Type 00');
			expect(popupLabels(OPTION)).toEqual([
				...Array.from({ length: 50 }, (_, index) => label(index)),
				'Notion API',
			]);

			await userEvent.type(input, 'Type 59');
			await userEvent.click(await findPopupItem(OPTION, 'Type 59'));
			await view.findByText('Type 59 access');
			await userEvent.tab();
			await userEvent.click(input);

			await findPopupItem(OPTION, 'Type 00');
			expect(popupLabels(OPTION)).toEqual([
				...Array.from({ length: 50 }, (_, index) => label(index)),
				'Type 59',
				'Notion API',
			]);
			expect(input).toHaveValue('Type 59');
		});

		it('shows Locked by instance in every project when the instance restricts the type', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('deny', () => ({ access: 'deny', source: 'instance-lock' })),
			);
			const view = await renderLoaded();

			await pickType(view, 'Notion Trigger');

			expect(await view.findByText('Notion Trigger access')).toBeInTheDocument();
			expect(api.fetchTypeProjectAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				NOTION_TRIGGER,
			);
			for (const { name } of PROJECTS) {
				await waitFor(() =>
					expect(typeAccessCell(view.container, name)).toHaveTextContent(
						'RestrictedLocked by instance',
					),
				);
			}
			// The instance row has no source line.
			expect(typeAccessCell(view.container, 'Global instance policy').textContent?.trim()).toBe(
				'Restricted',
			);
			const headers = view.getAllByRole('columnheader').map((header) => header.textContent ?? '');
			const setBy = headers.findIndex((header) => header.startsWith('Set by'));
			expect(headers[setBy + 1]).toBe('Notion Trigger access');
		});

		it('names the project policy as the source in the project that restricts the type', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('allow', (projectId) =>
					projectId === 'finance'
						? { access: 'deny', source: 'project' }
						: { access: 'allow', source: 'instance' },
				),
			);
			const view = await renderLoaded();

			await pickType(view, 'Anthropic Chat Model');

			await waitFor(() =>
				expect(typeAccessCell(view.container, 'Finance Automation')).toHaveTextContent(
					'RestrictedSet by this project',
				),
			);
			for (const { name } of PROJECTS.filter(({ projectId }) => projectId !== 'finance')) {
				expect(typeAccessCell(view.container, name)).toHaveTextContent('AllowedFrom the instance');
			}
			expect(typeAccessCell(view.container, 'Global instance policy')).toHaveTextContent('Allowed');
		});

		it('shows a delegated type as Projects decide on the instance row', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('delegate', () => ({ access: 'deny', source: 'instance' })),
			);
			const view = await renderLoaded();

			await pickType(view, 'Notion API');

			expect(await view.findByText('Notion API access')).toBeInTheDocument();
			expect(api.fetchTypeProjectAccess).toHaveBeenCalledWith(
				expect.anything(),
				'credential',
				'notionApi',
			);
			await waitFor(() =>
				expect(typeAccessCell(view.container, 'Global instance policy').textContent?.trim()).toBe(
					'Projects decide',
				),
			);
			expect(typeAccessCell(view.container, 'Finance Automation')).toHaveTextContent(
				'RestrictedFrom the instance',
			);
		});

		it('keeps the column when the admin searches or filters the projects, and removes it on clear', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('deny', () => ({ access: 'deny', source: 'instance-lock' })),
			);
			const view = await renderLoaded();
			await pickType(view, 'Notion Trigger');
			await view.findByText('Notion Trigger access');

			await fireEvent.update(view.getByTestId('project-policies-search'), 'fin');
			await waitFor(() => expect(view.queryByText('Marketing')).not.toBeInTheDocument());
			expect(view.getByText('Notion Trigger access')).toBeInTheDocument();

			await userEvent.click(view.getByRole('combobox', { name: 'Filter by who sets the policy' }));
			await userEvent.click(await findPopupItem(OPTION, 'Project policy (1)'));
			await waitFor(() =>
				expect(
					view.getByRole('combobox', { name: 'Filter by who sets the policy' }),
				).toHaveTextContent('Project policy (1)'),
			);
			expect(view.getByText('Notion Trigger access')).toBeInTheDocument();
			expect(typeAccessCell(view.container, 'Finance Automation')).toHaveTextContent(
				'RestrictedLocked by instance',
			);
			expect(api.fetchTypeProjectAccess).toHaveBeenCalledTimes(1);

			await userEvent.click(view.getByRole('button', { name: 'Clear selection' }));
			await waitFor(() =>
				expect(view.queryByText('Notion Trigger access')).not.toBeInTheDocument(),
			);
		});

		it('shows an error in the column and keeps the table usable when the access does not load', async () => {
			api.fetchTypeProjectAccess.mockRejectedValue(new Error('Unknown type'));
			const view = await renderLoaded();

			await pickType(view, 'Notion Trigger');

			expect(await view.findByTestId('project-policies-type-access-error')).toHaveTextContent(
				'The access did not load',
			);
			expect(typeAccessCell(view.container, 'Finance Automation').textContent?.trim()).toBe('—');
			await fireEvent.click(rowOf(view.container, 'Finance Automation'));
			expect(push).toHaveBeenCalledWith({
				name: PROJECT_POLICY_VIEW,
				params: { teamProjectId: 'finance' },
			});
		});

		it('reads the access again after a policy delete', async () => {
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('allow', (projectId) =>
					projectId === 'finance'
						? { access: 'deny', source: 'project' }
						: { access: 'allow', source: 'instance' },
				),
			);
			const view = await renderLoaded();
			await pickType(view, 'Anthropic Chat Model');
			await waitFor(() =>
				expect(typeAccessCell(view.container, 'Finance Automation')).toHaveTextContent(
					'Set by this project',
				),
			);
			api.fetchTypeProjectAccess.mockResolvedValue(
				projectAccess('allow', () => ({ access: 'allow', source: 'instance' })),
			);

			await openMenu(rowOf(view.container, 'Finance Automation'));
			await fireEvent.click(await view.findByText('Delete policy'));
			await fireEvent.click(
				within(await findConfirm()).getByRole('button', { name: 'Delete policy' }),
			);

			await waitFor(() =>
				expect(typeAccessCell(view.container, 'Finance Automation')).toHaveTextContent(
					'AllowedFrom the instance',
				),
			);
			expect(api.fetchTypeProjectAccess).toHaveBeenCalledTimes(2);
		});
	});
});
