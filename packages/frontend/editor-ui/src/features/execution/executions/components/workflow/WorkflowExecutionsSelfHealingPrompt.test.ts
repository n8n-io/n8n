import type { WorkflowSelfHealingStatus } from '@n8n/api-types';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';

import { createComponentRenderer } from '@/__tests__/render';
import { waitAllPromises } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import {
	ProjectTypes,
	type ProjectListItem,
} from '@/features/collaboration/projects/projects.types';
import { getWorkflowSelfHealingStatuses } from '@/features/shared/selfHealing/selfHealing.api';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import { clearSelfHealingStatusCache } from '@/features/shared/selfHealing/useSelfHealingStatus';
import type { IWorkflowDb } from '@/Interface';

import WorkflowExecutionsSelfHealingPrompt from './WorkflowExecutionsSelfHealingPrompt.vue';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => ({ params: {}, query: {} }),
	useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

const getWorkflowStatusesMock = vi.mocked(getWorkflowSelfHealingStatuses);

const workflow = {
	id: 'wf-1',
	name: 'Invoice sync',
	homeProject: { id: 'proj-team', type: ProjectTypes.Team, name: 'Engineering', icon: null },
} as IWorkflowDb;

const renderComponent = createComponentRenderer(WorkflowExecutionsSelfHealingPrompt, {
	props: { workflow },
	global: {
		stubs: {
			RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' },
		},
	},
});

const renderWithStatus = async (status?: WorkflowSelfHealingStatus) => {
	getWorkflowStatusesMock.mockResolvedValue(status ? { 'wf-1': status } : {});
	const result = renderComponent();
	await waitAllPromises();
	return result;
};

describe('WorkflowExecutionsSelfHealingPrompt', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		localStorage.clear();
		clearSelfHealingStatusCache();
		setSelfHealingAvailability();
		useUsersStore().currentUserId = 'user-1';
		useProjectsStore().myProjects = [
			{ id: 'proj-team', type: ProjectTypes.Team, scopes: ['project:update'] } as ProjectListItem,
		];
	});

	it('links to a new configuration for a workflow that self-healing does not cover', async () => {
		const { getByTestId } = await renderWithStatus();

		expect(getWorkflowStatusesMock).toHaveBeenCalledWith(expect.anything(), ['wf-1']);
		const link = getByTestId('executions-self-healing-prompt-link');
		expect(JSON.parse(link.getAttribute('data-to') ?? '')).toEqual({
			name: 'self-healing-configuration',
			params: { projectId: 'proj-team', configurationId: 'new' },
			query: { scope: 'selected', workflowIds: ['wf-1'] },
		});

		await userEvent.click(link);
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
			{
				source: 'execution_preview_sidebar',
				action: 'create_configuration',
				project_id: 'proj-team',
				workflow_id: 'wf-1',
			},
		);
	});

	it('links to the paused configuration that already selects the workflow', async () => {
		const { getByTestId } = await renderWithStatus({
			covered: false,
			configurationId: 7,
			openFixCount: 0,
			latestOpenFix: null,
		});

		const link = getByTestId('executions-self-healing-prompt-link');
		expect(JSON.parse(link.getAttribute('data-to') ?? '')).toEqual({
			name: 'self-healing-configuration',
			params: { projectId: 'proj-team', configurationId: '7' },
		});

		await userEvent.click(link);
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
			{
				source: 'execution_preview_sidebar',
				action: 'edit_configuration',
				project_id: 'proj-team',
				workflow_id: 'wf-1',
				configuration_id: 7,
			},
		);
	});

	it.each([
		[
			'self-healing covers the workflow',
			() => {},
			{ covered: true, configurationId: 7, openFixCount: 0, latestOpenFix: null },
			1,
		],
		[
			'the workflow has an open fix',
			() => {},
			{
				covered: false,
				configurationId: 7,
				openFixCount: 1,
				latestOpenFix: { resultId: 'res-1', projectId: 'proj-team', workflowId: 'wf-1' },
			},
			1,
		],
		['self-healing is off', () => setSelfHealingAvailability({ setting: false }), undefined, 0],
		[
			'the user cannot configure self-healing in the project',
			() => {
				useProjectsStore().myProjects = [
					{ id: 'proj-team', type: ProjectTypes.Team, scopes: ['project:read'] } as ProjectListItem,
				];
			},
			undefined,
			0,
		],
	])('is hidden when %s', async (_, setup, status, statusRequests) => {
		setup();
		const { queryByTestId } = await renderWithStatus(status);

		expect(queryByTestId('executions-self-healing-prompt')).not.toBeInTheDocument();
		expect(getWorkflowStatusesMock).toHaveBeenCalledTimes(statusRequests);
	});

	it('is hidden and requests no status for an archived workflow', async () => {
		getWorkflowStatusesMock.mockResolvedValue({});
		const { queryByTestId } = renderComponent({
			props: { workflow: { ...workflow, isArchived: true } },
		});
		await waitAllPromises();

		expect(queryByTestId('executions-self-healing-prompt')).not.toBeInTheDocument();
		expect(getWorkflowStatusesMock).not.toHaveBeenCalled();
	});

	it('stays hidden after the user dismisses it', async () => {
		const { getByTestId, queryByTestId, unmount } = await renderWithStatus();

		await userEvent.click(getByTestId('executions-self-healing-prompt-dismiss'));
		expect(queryByTestId('executions-self-healing-prompt')).not.toBeInTheDocument();

		unmount();
		const again = await renderWithStatus();
		expect(again.queryByTestId('executions-self-healing-prompt')).not.toBeInTheDocument();
		// Only the first render requested the status.
		expect(getWorkflowStatusesMock).toHaveBeenCalledTimes(1);
	});
});
