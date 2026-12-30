import type { WorkflowSelfHealingStatus } from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import {
	ProjectTypes,
	type ProjectListItem,
	type ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import { getWorkflowSelfHealingStatuses } from '@/features/shared/selfHealing/selfHealing.api';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';
import { clearSelfHealingStatusCache } from '@/features/shared/selfHealing/useSelfHealingStatus';
import WorkflowSettingsVue from '@/features/workflows/components/WorkflowSettings/WorkflowSettings.vue';
import {
	isWorkflowSettingsModalOpen,
	setupWorkflowSettingsTest,
	TEST_WORKFLOW_ID,
	workflowSettingsStubs,
	type WorkflowSettingsTestContext,
} from './utils';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: vi.fn(), showError: vi.fn() }),
}));

vi.mock('vue-router', async () => ({
	useRouter: vi.fn(),
	useRoute: () => reactive({ params: {}, query: {} }),
	RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' },
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

vi.mock('@/features/shared/selfHealing/selfHealing.api', () => ({
	getWorkflowSelfHealingStatuses: vi.fn(),
	getExecutionSelfHealingStatuses: vi.fn(),
}));

const getWorkflowStatusesMock = vi.mocked(getWorkflowSelfHealingStatuses);

const renderComponent = createComponentRenderer(WorkflowSettingsVue, {
	global: { stubs: workflowSettingsStubs },
});

function setProjectScopes(context: WorkflowSettingsTestContext, scopes: ProjectListItem['scopes']) {
	context.projectsStore.myProjects = [
		{ id: 'proj-team', type: ProjectTypes.Team, scopes } as ProjectListItem,
	];
}

describe('WorkflowSettings self-healing row', () => {
	let context: WorkflowSettingsTestContext;

	beforeEach(() => {
		vi.clearAllMocks();
		clearSelfHealingStatusCache();
		context = setupWorkflowSettingsTest();
		setSelfHealingAvailability();
		setProjectScopes(context, ['project:update']);
		context.workflowDocumentStore.setHomeProject({
			id: 'proj-team',
			type: ProjectTypes.Team,
			name: 'Engineering',
			icon: null,
		} as ProjectSharingData);
	});

	async function renderWithStatus(status?: WorkflowSelfHealingStatus) {
		getWorkflowStatusesMock.mockResolvedValue(status ? { [TEST_WORKFLOW_ID]: status } : {});
		const rendered = renderComponent({ pinia: context.pinia });
		await flushPromises();
		return rendered;
	}

	it('links to a new configuration with the workflow preselected when no configuration selects it', async () => {
		const { getByTestId } = await renderWithStatus();

		expect(getWorkflowStatusesMock).toHaveBeenCalledWith(expect.anything(), [TEST_WORKFLOW_ID]);
		const link = getByTestId('workflow-settings-self-healing-link');
		expect(link).toHaveTextContent('Add configuration');
		expect(JSON.parse(link.getAttribute('data-to') ?? '')).toEqual({
			name: 'self-healing-configuration',
			params: { projectId: 'proj-team', configurationId: 'new' },
			query: { scope: 'selected', workflowIds: [TEST_WORKFLOW_ID] },
		});

		await userEvent.click(link);

		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
			{
				source: 'workflow_settings',
				action: 'create_configuration',
				project_id: 'proj-team',
				workflow_id: TEST_WORKFLOW_ID,
			},
		);
		expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
	});

	it('links to the configuration that selects the workflow', async () => {
		const { getByTestId } = await renderWithStatus({
			covered: true,
			configurationId: 7,
			openFixCount: 0,
			latestOpenFix: null,
		});

		const link = getByTestId('workflow-settings-self-healing-link');
		expect(link).toHaveTextContent('Edit configuration');
		expect(JSON.parse(link.getAttribute('data-to') ?? '')).toEqual({
			name: 'self-healing-configuration',
			params: { projectId: 'proj-team', configurationId: '7' },
		});

		await userEvent.click(link);

		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
			{
				source: 'workflow_settings',
				action: 'edit_configuration',
				project_id: 'proj-team',
				workflow_id: TEST_WORKFLOW_ID,
				configuration_id: 7,
			},
		);
		expect(isWorkflowSettingsModalOpen(context.uiStore)).toBe(false);
	});

	it.each([
		['self-healing is off', () => setSelfHealingAvailability({ setting: false })],
		[
			'the user cannot configure self-healing in the project',
			() => setProjectScopes(context, ['project:read']),
		],
		[
			'the status request fails',
			() => getWorkflowStatusesMock.mockRejectedValue(new Error('Network down')),
		],
		['the workflow is archived', () => context.workflowDocumentStore.setIsArchived(true)],
	])('is hidden when %s', async (_, setup) => {
		getWorkflowStatusesMock.mockResolvedValue({});
		setup();
		const { queryByTestId } = renderComponent({ pinia: context.pinia });
		await flushPromises();

		expect(queryByTestId('workflow-settings-self-healing')).not.toBeInTheDocument();
	});
});
