import type {
	PolicyAction,
	TeamProjectTypeAccess,
	TypeProjectAccessResponse,
	TypeProjectPoliciesResponse,
} from '@n8n/api-types';
import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useInstancePolicyStore } from './instance-policy.store';
import TypeProjectsDialog from './TypeProjectsDialog.vue';
import { mockProjectPolicy } from '../__tests__/mocks';
import { PROJECT_POLICY_VIEW } from '../type-availability-policies.constants';

const mocks = vi.hoisted(() => ({
	fetchTypeProjectAccess: vi.fn(),
	fetchTypeProjectPolicies: vi.fn(),
	fetchProjectPolicies: vi.fn(),
}));

const track = vi.hoisted(() => vi.fn());

vi.mock('../type-availability-policies.api', () => mocks);

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nDialog: {
			name: 'N8nDialog',
			props: ['open', 'header'],
			template: '<div v-if="open" role="dialog"><h2>{{ header }}</h2><slot /></div>',
		},
		N8nDialogDescription: {
			name: 'N8nDialogDescription',
			template: '<p><slot /></p>',
		},
	};
});

const routerLinkStub = {
	props: ['to'],
	template: '<a :data-route="to.name" :data-project="to.params.teamProjectId"><slot /></a>',
};

const ANTHROPIC = '@n8n/n8n-nodes-langchain.lmChatAnthropic';

const PROJECTS = ['Finance Automation', 'Marketing', 'Sales'];

const projectId = (name: string) => name.toLowerCase().replace(/ /g, '-');

const lists = (names: string[] = PROJECTS): TypeProjectPoliciesResponse => ({
	projects: Object.fromEntries(
		names.map((name) => [projectId(name), { projectId: projectId(name), name, icon: null }]),
	),
	types: {},
});

const projectAccess = (
	instance: PolicyAction,
	accessByName: Record<string, TeamProjectTypeAccess['access']>,
): TypeProjectAccessResponse => ({
	instance: { name: ANTHROPIC, access: instance, matchedRuleId: null },
	projects: Object.entries(accessByName).map(([name, access]) => ({
		projectId: projectId(name),
		access,
		// As the server says it: a project without its own rule follows the instance.
		source:
			instance === 'deny'
				? 'instance-lock'
				: instance === 'delegate' && access === 'deny'
					? 'instance'
					: 'project',
	})),
});

const renderDialog = createComponentRenderer(TypeProjectsDialog, {
	global: { stubs: { RouterLink: routerLinkStub } },
});

const setup = async (projectNames: string[] = PROJECTS) => {
	const pinia = createTestingPinia({ stubActions: false });
	useSettingsStore().isModuleActive = vi.fn(() => true);
	mocks.fetchTypeProjectPolicies.mockResolvedValue(lists(projectNames));
	await useInstancePolicyStore().loadProjectPolicies('node');
	return renderDialog({
		pinia,
		props: { open: true, kind: 'node', typeName: ANTHROPIC, typeLabel: 'Anthropic' },
	});
};

const rowNames = (getByTestId: (id: string) => HTMLElement) =>
	within(getByTestId('type-projects-dialog'))
		.queryAllByRole('row')
		.slice(1)
		.map((row) => within(row).getAllByRole('cell')[0].textContent?.trim());

const rowAccess = (getByTestId: (id: string) => HTMLElement) =>
	within(getByTestId('type-projects-dialog'))
		.queryAllByRole('row')
		.slice(1)
		.map((row) => within(row).getAllByRole('cell')[1].textContent?.trim());

describe('TypeProjectsDialog', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('allow', { Marketing: 'allow', 'Finance Automation': 'deny', Sales: 'allow' }),
		);
		mocks.fetchProjectPolicies.mockResolvedValue({
			projects: [
				mockProjectPolicy({ projectId: 'marketing', name: 'Marketing', hasPolicy: true }),
				mockProjectPolicy({ projectId: 'sales', name: 'Sales', hasPolicy: false }),
			],
		});
	});

	it('names the type, and lists the restricting projects first', async () => {
		const { getByRole, findByTestId, getByTestId } = await setup();

		expect(getByRole('heading', { name: 'Anthropic node access by project' })).toBeVisible();
		expect(await findByTestId('type-projects-summary')).toHaveTextContent(
			'Restricted in 1 of 3 projects. Allowed in the other 2.',
		);
		expect(rowNames(getByTestId)).toEqual(['Finance Automation', 'Marketing', 'Sales']);
		expect(getByTestId('type-projects-row-finance-automation')).toHaveTextContent('Restricted');
		expect(getByTestId('type-projects-row-marketing')).toHaveTextContent('Allowed');
		expect(getByTestId('type-projects-personal')).toHaveTextContent(
			"Personal projects aren't listed. They follow the instance policy, so Anthropic is allowed there.",
		);
		expect(mocks.fetchTypeProjectAccess).toHaveBeenCalledWith(expect.anything(), 'node', ANTHROPIC);
	});

	it('says that no project allows a type open to project opt-in yet', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('delegate', { 'Finance Automation': 'deny', Marketing: 'deny', Sales: 'deny' }),
		);
		const { findByTestId, getByTestId } = await setup();

		expect(await findByTestId('type-projects-summary')).toHaveTextContent(
			'Restricted in all 3 projects. No project allows it yet.',
		);
		expect(getByTestId('type-projects-personal')).toHaveTextContent(
			'Anthropic is restricted there.',
		);
		expect(rowAccess(getByTestId)).toEqual([
			'Restricted by default',
			'Restricted by default',
			'Restricted by default',
		]);
	});

	it('says which projects opt in to a type open to project opt-in', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('delegate', {
				'Finance Automation': 'deny',
				Marketing: 'allow',
				Sales: 'deny',
			}),
		);
		const { findByTestId, getByTestId } = await setup();

		expect(await findByTestId('type-projects-summary')).toHaveTextContent(
			'Restricted in 2 of 3 projects. Allowed in the other one.',
		);
		expect(rowNames(getByTestId)).toEqual(['Finance Automation', 'Sales', 'Marketing']);
		expect(rowAccess(getByTestId)).toEqual([
			'Restricted by default',
			'Restricted by default',
			'Allowed',
		]);
	});

	it('shows a project that denies a type open to project opt-in as restricted, not restricted by default', async () => {
		const response = projectAccess('delegate', {
			'Finance Automation': 'deny',
			Marketing: 'allow',
			Sales: 'deny',
		});
		// Finance Automation has its own rule that denies the type.
		response.projects[0].source = 'project';
		mocks.fetchTypeProjectAccess.mockResolvedValue(response);
		const { findByTestId, getByTestId } = await setup();

		await findByTestId('type-projects-summary');
		expect(rowNames(getByTestId)).toEqual(['Finance Automation', 'Sales', 'Marketing']);
		expect(rowAccess(getByTestId)).toEqual(['Restricted', 'Restricted by default', 'Allowed']);
	});

	it('says that the instance restricts the type in every project', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('deny', { 'Finance Automation': 'deny', Marketing: 'deny', Sales: 'deny' }),
		);
		const { findByTestId } = await setup();

		expect(await findByTestId('type-projects-summary')).toHaveTextContent(
			'Restricted in all 3 projects by the instance policy.',
		);
	});

	it('shows the restricted or the allowed projects only', async () => {
		const { findByRole, getByRole, getByTestId } = await setup();

		const restricted = await findByRole('radio', { name: 'Restricted (1)' });
		// The count shows after the name, without the brackets of the label.
		expect(restricted).toHaveTextContent('Restricted 1');
		await userEvent.click(restricted);
		expect(rowNames(getByTestId)).toEqual(['Finance Automation']);

		await userEvent.click(getByRole('radio', { name: 'Allowed (2)' }));
		expect(rowNames(getByTestId)).toEqual(['Marketing', 'Sales']);

		await userEvent.click(getByRole('radio', { name: 'All (3)' }));
		expect(rowNames(getByTestId)).toHaveLength(3);
	});

	it('says when a segment has no project', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('allow', { 'Finance Automation': 'allow', Marketing: 'allow', Sales: 'allow' }),
		);
		const { findByRole, getByTestId } = await setup();

		await userEvent.click(await findByRole('radio', { name: 'Restricted (0)' }));

		expect(getByTestId('type-projects-empty')).toHaveTextContent(
			"Anthropic isn't restricted in any project.",
		);
	});

	it('says that every project restricts the type when the Allowed segment is empty', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('allow', { 'Finance Automation': 'deny', Marketing: 'deny', Sales: 'deny' }),
		);
		const { findByRole, getByTestId } = await setup();

		await userEvent.click(await findByRole('radio', { name: 'Allowed (0)' }));

		expect(getByTestId('type-projects-empty')).toHaveTextContent(
			'Every project restricts Anthropic.',
		);
	});

	it('says that no project allows the type yet when projects decide it and none opts in', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('delegate', { 'Finance Automation': 'deny', Marketing: 'deny', Sales: 'deny' }),
		);
		const { findByRole, getByTestId } = await setup();

		await userEvent.click(await findByRole('radio', { name: 'Allowed (0)' }));

		expect(getByTestId('type-projects-empty')).toHaveTextContent(
			'No project allows Anthropic yet.',
		);
	});

	it.each([
		['Restricted (4)', 'Team 8'],
		['Allowed (4)', 'Team 1'],
	])('searches inside the %s segment only', async (segmentName, otherSegmentProject) => {
		const names = Array.from({ length: 8 }, (_, index) => `Team ${index + 1}`);
		// Team 1 to Team 4 restrict the type, Team 5 to Team 8 allow it.
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess(
				'allow',
				Object.fromEntries(names.map((name, index) => [name, index < 4 ? 'deny' : 'allow'])),
			),
		);
		const { findByRole, getByPlaceholderText, getByTestId } = await setup(names);

		await userEvent.click(await findByRole('radio', { name: segmentName }));
		// The project exists, but in the other segment.
		await userEvent.type(getByPlaceholderText('Search projects'), otherSegmentProject);

		expect(rowNames(getByTestId)).toEqual([]);
		expect(getByTestId('type-projects-empty')).toHaveTextContent(
			`No project matches "${otherSegmentProject}".`,
		);
	});

	it.each(['Restricted (0)', 'Allowed (0)'])(
		'says that there is no team project in the %s segment',
		async (segmentName) => {
			mocks.fetchTypeProjectAccess.mockResolvedValue(projectAccess('allow', {}));
			const { findByRole, getByTestId } = await setup([]);

			await userEvent.click(await findByRole('radio', { name: segmentName }));

			expect(getByTestId('type-projects-empty')).toHaveTextContent(
				'There are no team projects yet.',
			);
		},
	);

	it('offers a search only from 8 projects, and finds a project by its name', async () => {
		const names = Array.from({ length: 8 }, (_, index) => `Team ${index + 1}`);
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('allow', Object.fromEntries(names.map((name) => [name, 'allow']))),
		);
		const { findByPlaceholderText, getByTestId } = await setup(names);

		const search = await findByPlaceholderText('Search projects');
		await userEvent.type(search, 'team 8');
		expect(rowNames(getByTestId)).toEqual(['Team 8']);

		await userEvent.clear(search);
		await userEvent.type(search, 'billing');
		expect(getByTestId('type-projects-empty')).toHaveTextContent('No project matches "billing".');
	});

	it('has no search below 8 projects', async () => {
		const { findByTestId, queryByPlaceholderText } = await setup();

		await findByTestId('type-projects-summary');
		expect(queryByPlaceholderText('Search projects')).not.toBeInTheDocument();
	});

	it('links each project to its project policy page', async () => {
		const { findByText } = await setup();

		const link = (await findByText('Marketing')).closest('a');
		expect(link).toHaveAttribute('data-route', PROJECT_POLICY_VIEW);
		expect(link).toHaveAttribute('data-project', 'marketing');
	});

	it('reports the opening of a project that has a policy', async () => {
		const { findByText } = await setup();

		await userEvent.click(await findByText('Marketing'));

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_PROJECT_TYPE_AVAILABILITY_POLICY,
			{ project_id: 'marketing', source: 'type_projects' },
		);
	});

	// The event counts project policies that exist. A project without one only follows the instance.
	it('does not report the opening of a project without a policy', async () => {
		const { findByText } = await setup();

		await userEvent.click(await findByText('Sales'));

		expect(track).not.toHaveBeenCalled();
	});

	it('leaves out a project that the page has not read yet', async () => {
		mocks.fetchTypeProjectAccess.mockResolvedValue(
			projectAccess('allow', { 'Finance Automation': 'deny', 'New Team': 'allow' }),
		);
		const { findByTestId, getByTestId } = await setup();

		await findByTestId('type-projects-summary');
		expect(rowNames(getByTestId)).toEqual(['Finance Automation']);
	});

	it('reads again when the admin retries a failed read', async () => {
		mocks.fetchTypeProjectAccess.mockRejectedValueOnce(new Error('offline'));
		const { findByTestId, getByTestId, queryByTestId } = await setup();

		expect(await findByTestId('type-projects-load-failed')).toHaveTextContent(
			'Could not read the access of each project.',
		);
		await userEvent.click(getByTestId('type-projects-retry'));

		await waitFor(() => expect(queryByTestId('type-projects-load-failed')).not.toBeInTheDocument());
		expect(rowNames(getByTestId)).toHaveLength(3);
		expect(mocks.fetchTypeProjectAccess).toHaveBeenCalledTimes(2);
	});

	it('shows the loading state, and no retry button, while a retry reads', async () => {
		mocks.fetchTypeProjectAccess.mockRejectedValueOnce(new Error('offline'));
		const { findByTestId, getByTestId, queryByTestId } = await setup();
		const retry = await findByTestId('type-projects-retry');
		const slow = createDeferredPromise<TypeProjectAccessResponse>();
		mocks.fetchTypeProjectAccess.mockReturnValueOnce(slow.promise);

		await userEvent.click(retry);

		expect(getByTestId('type-projects-loading')).toBeVisible();
		expect(queryByTestId('type-projects-load-failed')).not.toBeInTheDocument();
		expect(queryByTestId('type-projects-retry')).not.toBeInTheDocument();
		slow.resolve(
			projectAccess('allow', { Marketing: 'allow', 'Finance Automation': 'deny', Sales: 'allow' }),
		);
		expect(await findByTestId('type-projects-summary')).toBeVisible();
		expect(mocks.fetchTypeProjectAccess).toHaveBeenCalledTimes(2);
	});

	it('still shows the error and the retry button when the retry fails too', async () => {
		mocks.fetchTypeProjectAccess.mockRejectedValue(new Error('offline'));
		const { findByTestId, getByTestId, queryByTestId } = await setup();

		await userEvent.click(await findByTestId('type-projects-retry'));

		await waitFor(() => expect(mocks.fetchTypeProjectAccess).toHaveBeenCalledTimes(2));
		expect(getByTestId('type-projects-load-failed')).toHaveTextContent(
			'Could not read the access of each project.',
		);
		expect(getByTestId('type-projects-retry')).toBeVisible();
		expect(queryByTestId('type-projects-summary')).not.toBeInTheDocument();
	});

	it('closes with Done', async () => {
		const { getByTestId, emitted } = await setup();

		await userEvent.click(getByTestId('type-projects-done'));

		expect(emitted('update:open')).toEqual([[false]]);
	});
});
