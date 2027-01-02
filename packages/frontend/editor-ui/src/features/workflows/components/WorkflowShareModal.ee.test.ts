import { reactive, shallowRef } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import type { FrontendSettings } from '@n8n/api-types';
import {
	createProjectListItem,
	createProjectSharingData,
	createTestProject,
} from '@/features/collaboration/projects/__tests__/utils';
import { ProjectTypes } from '@/features/collaboration/projects/projects.types';
import type { MockedStore } from '@/__tests__/utils';
import { mockedStore, getDropdownItems } from '@/__tests__/utils';
import { createComponentRenderer } from '@/__tests__/render';
import WorkflowShareModal from './WorkflowShareModal.ee.vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useWorkflowsEEStore } from '@/app/stores/workflows.ee.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type {
	ProjectListItem,
	ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import { DEFAULT_PROJECT_SEARCH_PAGE_SIZE } from '@/features/collaboration/projects/projects.utils';
import { createTestWorkflow } from '@/__tests__/mocks';
import { MODAL_CONFIRM, WORKFLOW_SHARE_MODAL_KEY } from '@/app/constants';
import { STORES } from '@n8n/stores';
import { useUIStore } from '@/app/stores/ui.store';

const mockWorkflowDocumentState = reactive({
	homeProject: null as ProjectSharingData | null,
	scopes: [] as string[],
	sharedWithProjects: [] as ProjectSharingData[],
	name: '',
	workflowTriggerNodes: [] as unknown[],
	allNodes: [] as unknown[],
	setSharedWithProjects: vi.fn(),
});
vi.mock('@/app/stores/workflowDocument.store', () => ({
	useWorkflowDocumentStore: () => mockWorkflowDocumentState,
	injectWorkflowDocumentStore: () => shallowRef(mockWorkflowDocumentState),
	createWorkflowDocumentId: (id: string) => `${id}@latest`,
}));

const mockRouteQuery = reactive<Record<string, string>>({});
const { modalBusEmitMock, showErrorMock, confirmMock } = vi.hoisted(() => ({
	modalBusEmitMock: vi.fn(),
	showErrorMock: vi.fn(),
	confirmMock: vi.fn().mockResolvedValue(true),
}));
vi.mock('vue-router', async (importOriginal) => {
	return {
		...(await importOriginal()),
		useRoute: () => ({
			query: mockRouteQuery,
		}),
	};
});
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: vi.fn(),
		showError: showErrorMock,
	}),
}));
vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({
		confirm: confirmMock,
	}),
}));
const saveAsNewWorkflowMock = vi.fn().mockResolvedValue('abc123');
vi.mock('@/app/composables/useWorkflowSaving', () => ({
	useWorkflowSaving: () => ({
		saveAsNewWorkflow: saveAsNewWorkflowMock,
	}),
}));
const mockGetResourcePermissions = vi.fn(() => ({
	workflow: { share: true },
}));
vi.mock('@n8n/permissions', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/permissions')>()),
	getResourcePermissions: () => mockGetResourcePermissions(),
}));
vi.mock('@n8n/utils/event-bus', () => ({
	createEventBus: () => ({
		emit: modalBusEmitMock,
	}),
}));

const renderComponent = createComponentRenderer(WorkflowShareModal, {
	pinia: createTestingPinia({
		initialState: {
			[STORES.UI]: {
				modalStateById: {
					[WORKFLOW_SHARE_MODAL_KEY]: { open: true },
				},
			},
		},
	}),
	global: {
		stubs: {
			Dialog: {
				emits: ['update:open'],
				template:
					'<div role="dialog"><slot /><button data-test-id="attempt-close" @click="$emit(\'update:open\', false)">Close modal</button></div>',
			},
		},
	},
});

let settingsStore: MockedStore<typeof useSettingsStore>;
let workflowsStore: MockedStore<typeof useWorkflowsStore>;
let workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
let workflowsEEStore: MockedStore<typeof useWorkflowsEEStore>;
let projectsStore: MockedStore<typeof useProjectsStore>;
describe('WorkflowShareModal.ee.vue', () => {
	beforeEach(() => {
		settingsStore = mockedStore(useSettingsStore);
		workflowsStore = mockedStore(useWorkflowsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		workflowsEEStore = mockedStore(useWorkflowsEEStore);
		projectsStore = mockedStore(useProjectsStore);

		// Reset route query
		Object.keys(mockRouteQuery).forEach((key) => delete mockRouteQuery[key]);
		mockWorkflowDocumentState.homeProject = null;
		mockWorkflowDocumentState.sharedWithProjects = [];
		mockWorkflowDocumentState.scopes = [];
		mockWorkflowDocumentState.name = '';

		// Set up default store state
		workflowsStore.isWorkflowSaved = {};
		workflowsListStore.fetchWorkflow.mockReset();
		settingsStore.settings.enterprise = { sharing: true } as FrontendSettings['enterprise'];
		workflowsEEStore.getWorkflowOwnerName = vi.fn(() => 'Owner Name');
		projectsStore.personalProjects = [createProjectListItem()];
		projectsStore.searchShareableProjects.mockResolvedValue({
			count: projectsStore.personalProjects.length,
			data: projectsStore.personalProjects,
		});
		saveAsNewWorkflowMock.mockClear();
		modalBusEmitMock.mockClear();
		showErrorMock.mockClear();
		confirmMock.mockReset().mockResolvedValue(true);
		mockGetResourcePermissions.mockReturnValue({ workflow: { share: true } });
		vi.mocked(useUIStore().closeModal).mockClear();
	});

	it('should share new, unsaved workflow after saving it first', async () => {
		// Set route query to indicate new workflow
		mockRouteQuery.new = 'true';

		const homeProject: ProjectSharingData = {
			id: 'personal-project-id',
			name: 'Personal Project',
			type: ProjectTypes.Personal,
			icon: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};

		workflowsStore.workflowId = '';
		mockWorkflowDocumentState.homeProject = homeProject;

		const saveWorkflowSharedWithSpy = vi.spyOn(workflowsEEStore, 'saveWorkflowSharedWith');

		const props = {
			data: { id: '' },
		};
		const { getByTestId, getByRole, getByText } = renderComponent({ props });

		expect(getByRole('button', { name: 'Save changes' })).toBeDisabled();

		const projectSelect = getByTestId('project-sharing-select');
		const projectSelectDropdownItems = await getDropdownItems(projectSelect);
		await userEvent.click(projectSelectDropdownItems[0]);

		expect(getByText('Will get access')).toBeVisible();
		expect(getByRole('button', { name: 'Save changes' })).toBeEnabled();

		await userEvent.click(getByRole('button', { name: 'Save changes' }));
		await waitFor(() => {
			expect(saveAsNewWorkflowMock).toHaveBeenCalled();
			expect(saveWorkflowSharedWithSpy).toHaveBeenCalledWith({
				workflowId: 'abc123',
				sharedWithProjects: [projectsStore.personalProjects[0]],
			});
		});
	});

	it('does not close the sharing modal when saving a new workflow fails', async () => {
		// IAM-1480: A competing canvas save can make the first workflow create fail.
		mockRouteQuery.new = 'true';
		workflowsStore.workflowId = '';
		mockWorkflowDocumentState.homeProject = {
			id: 'personal-project-id',
			name: 'Personal Project',
			type: ProjectTypes.Personal,
			icon: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};
		saveAsNewWorkflowMock.mockRejectedValueOnce(new Error('Workflow create failed (400)'));

		const saveWorkflowSharedWithSpy = vi.spyOn(workflowsEEStore, 'saveWorkflowSharedWith');
		const { getByTestId, getByRole } = renderComponent({ props: { data: { id: '' } } });
		const projectSelectDropdownItems = await getDropdownItems(
			getByTestId('project-sharing-select'),
		);
		await userEvent.click(projectSelectDropdownItems[0]);
		await userEvent.click(getByRole('button', { name: 'Save changes' }));

		await waitFor(() => expect(showErrorMock).toHaveBeenCalledOnce());
		expect(saveAsNewWorkflowMock).toHaveBeenCalledOnce();
		expect(saveWorkflowSharedWithSpy).not.toHaveBeenCalled();
		expect(useUIStore().closeModal).not.toHaveBeenCalledWith(WORKFLOW_SHARE_MODAL_KEY);
	});

	it('saves sharing changes after initial loading when closing the modal', async () => {
		const workflowId = 'workflow-1';
		const fetch = Promise.withResolvers<ReturnType<typeof createTestWorkflow>>();
		confirmMock.mockResolvedValueOnce(MODAL_CONFIRM);
		workflowsStore.isWorkflowSaved = { [workflowId]: true };
		workflowsListStore.fetchWorkflow.mockReturnValue(fetch.promise);
		mockWorkflowDocumentState.homeProject = {
			id: 'personal-project-id',
			name: 'Personal Project',
			type: ProjectTypes.Personal,
			icon: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};

		const { getByTestId, getByText } = renderComponent({ props: { data: { id: workflowId } } });
		const projectSelectDropdownItems = await getDropdownItems(
			getByTestId('project-sharing-select'),
		);
		await userEvent.click(projectSelectDropdownItems[0]);
		expect(getByText('Will get access')).toBeVisible();
		await userEvent.click(getByTestId('attempt-close'));

		await waitFor(() => expect(confirmMock).toHaveBeenCalledOnce());
		expect(workflowsEEStore.saveWorkflowSharedWith).not.toHaveBeenCalled();
		fetch.resolve(createTestWorkflow({ id: workflowId }));

		await waitFor(() => {
			expect(workflowsEEStore.saveWorkflowSharedWith).toHaveBeenCalledWith({
				workflowId,
				sharedWithProjects: [projectsStore.personalProjects[0]],
			});
			expect(useUIStore().closeModal).toHaveBeenCalledWith(WORKFLOW_SHARE_MODAL_KEY);
		});
	});

	// Covers the quarantined e2e journey
	// "Workflow Sharing > should share workflow with another user via UI".
	it('should offer a peer personal project when team projects fill the first page of sharing candidates', async () => {
		const homeProject: ProjectSharingData = {
			id: 'personal-project-id',
			name: 'Personal Project',
			type: ProjectTypes.Personal,
			icon: null,
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		};

		workflowsStore.workflowId = '';
		mockWorkflowDocumentState.homeProject = homeProject;

		// `GET /rest/projects/sharing-candidates` sorts team projects before personal
		// ones and returns one page of DEFAULT_PROJECT_SEARCH_PAGE_SIZE. It filters by
		// `type` only when the caller asks for it.
		const teamProjects = Array.from({ length: DEFAULT_PROJECT_SEARCH_PAGE_SIZE }, () =>
			createProjectListItem(ProjectTypes.Team),
		);
		const memberProject: ProjectListItem = {
			...createProjectListItem(ProjectTypes.Personal),
			name: 'Test Member <member@test.com>',
		};

		projectsStore.searchShareableProjects.mockImplementation(
			async (params: { take?: number; type?: 'personal' | 'team' }) => {
				const candidates = [...teamProjects, memberProject].filter(
					(project) => !params.type || project.type === params.type,
				);
				return { count: candidates.length, data: candidates.slice(0, params.take) };
			},
		);

		const { getByTestId, getByText } = renderComponent({ props: { data: { id: '' } } });

		await getDropdownItems(getByTestId('project-sharing-select'));

		await waitFor(() => {
			expect(projectsStore.searchShareableProjects).toHaveBeenCalledWith(
				expect.objectContaining({ take: DEFAULT_PROJECT_SEARCH_PAGE_SIZE }),
			);
		});

		// The modal drops non-personal projects after the page is fetched, so a page
		// full of team projects hides every user the owner can share with.
		await waitFor(() => {
			expect(getByText('member@test.com')).toBeInTheDocument();
		});
	});

	describe('unsaved changes', () => {
		const homeProject = createProjectSharingData({ name: 'Olivia Owner <olivia@test.com>' });
		const hans = createProjectSharingData({ name: 'Hans Ost <hans@test.com>' });
		const lena = createProjectListItem({ name: 'Lena Lind <lena@test.com>' });

		beforeEach(() => {
			mockWorkflowDocumentState.homeProject = homeProject;
			mockWorkflowDocumentState.sharedWithProjects = [hans];
			mockWorkflowDocumentState.name = 'Lead enrichment';
			workflowsEEStore.saveWorkflowSharedWith.mockClear();
			projectsStore.searchShareableProjects.mockResolvedValue({ count: 1, data: [lena] });
		});

		// IAM-2223: a wrapper between the footer and its buttons put Save on its own line.
		it('keeps the footer buttons as direct children of the footer', async () => {
			const { getByTestId } = renderComponent({ props: { data: { id: 'workflow-1' } } });
			const save = getByTestId('workflow-sharing-modal-save-button');

			expect(save.parentElement).toHaveAttribute('data-slot', 'dialog-footer');
			const childCount = save.parentElement?.children.length;

			await userEvent.click((await getDropdownItems(getByTestId('project-sharing-select')))[0]);

			expect(save).toBeEnabled();
			expect(save.parentElement?.children).toHaveLength(childCount ?? 0);
		});

		it('keeps a removed person in the list with Undo until the user saves', async () => {
			const { getByRole, getByText, getByTestId, queryByText } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});
			const save = getByTestId('workflow-sharing-modal-save-button');

			await userEvent.click(
				getByRole('button', { name: 'Remove access for Hans Ost (hans@test.com)' }),
			);

			expect(getByText('Will lose access')).toBeVisible();
			expect(queryByText('Can edit')).not.toBeInTheDocument();
			await waitFor(() => expect(save).toBeEnabled());
			const undo = getByRole('button', { name: 'Undo removing Hans Ost (hans@test.com)' });
			await waitFor(() => expect(undo).toHaveFocus());

			await userEvent.click(undo);

			expect(queryByText('Will lose access')).not.toBeInTheDocument();
			expect(save).toBeDisabled();
		});

		it('saves without the removed person', async () => {
			const { getByRole, getByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});
			workflowsStore.isWorkflowSaved = { 'workflow-1': true };

			await userEvent.click(
				getByRole('button', { name: 'Remove access for Hans Ost (hans@test.com)' }),
			);
			await waitFor(() => expect(getByTestId('workflow-sharing-modal-save-button')).toBeEnabled());
			await userEvent.click(getByTestId('workflow-sharing-modal-save-button'));

			await waitFor(() =>
				expect(workflowsEEStore.saveWorkflowSharedWith).toHaveBeenCalledWith({
					workflowId: 'workflow-1',
					sharedWithProjects: [],
				}),
			);
			expect(confirmMock).not.toHaveBeenCalled();
		});

		it('blocks changes while a save runs, so the dialog matches the server', async () => {
			const request = Promise.withResolvers<void>();
			workflowsStore.isWorkflowSaved = { 'workflow-1': true };
			workflowsEEStore.saveWorkflowSharedWith.mockReturnValueOnce(request.promise);
			mockWorkflowDocumentState.setSharedWithProjects.mockClear();
			const { getByRole, getByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});

			await userEvent.click(
				getByRole('button', { name: 'Remove access for Hans Ost (hans@test.com)' }),
			);
			await waitFor(() => expect(getByTestId('workflow-sharing-modal-save-button')).toBeEnabled());
			await userEvent.click(getByTestId('workflow-sharing-modal-save-button'));

			expect(getByTestId('workflow-sharing-undo')).toBeDisabled();
			expect(getByTestId('workflow-sharing-modal-cancel-button')).toBeDisabled();
			expect(within(getByTestId('project-sharing-select')).getByRole('combobox')).toBeDisabled();

			request.resolve();
			await waitFor(() =>
				expect(mockWorkflowDocumentState.setSharedWithProjects).toHaveBeenCalledWith([]),
			);
		});

		it('keeps the email next to the unsaved state', async () => {
			const { getByTestId, getAllByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});

			await userEvent.click((await getDropdownItems(getByTestId('project-sharing-select')))[0]);

			expect(getAllByTestId('workflow-sharing-user')[1]).toHaveTextContent(
				/Lena Lind\s*lena@test\.com\s*Will get access/,
			);
		});

		it('says "Can edit" only for people who have access now', async () => {
			const { getByTestId, getAllByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});

			await userEvent.click((await getDropdownItems(getByTestId('project-sharing-select')))[0]);

			const [saved, unsaved] = getAllByTestId('workflow-sharing-user');
			expect(saved).toHaveTextContent('Can edit');
			expect(unsaved).not.toHaveTextContent('Can edit');
		});

		it('moves focus to the next row when an unsaved person leaves the list', async () => {
			const { getByTestId, getByRole, getAllByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});
			await userEvent.click((await getDropdownItems(getByTestId('project-sharing-select')))[0]);

			await userEvent.click(
				getByRole('button', { name: 'Remove access for Lena Lind (lena@test.com)' }),
			);

			await waitFor(() => expect(getAllByTestId('workflow-sharing-user')).toHaveLength(1));
			expect(
				getByRole('button', { name: 'Remove access for Hans Ost (hans@test.com)' }),
			).toHaveFocus();
		});

		it('discards the changes on Cancel without a second question', async () => {
			const { getByRole, getByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});

			await userEvent.click((await getDropdownItems(getByTestId('project-sharing-select')))[0]);
			await userEvent.click(getByRole('button', { name: 'Cancel' }));

			expect(confirmMock).not.toHaveBeenCalled();
			expect(workflowsEEStore.saveWorkflowSharedWith).not.toHaveBeenCalled();
			expect(useUIStore().closeModal).toHaveBeenCalledWith(WORKFLOW_SHARE_MODAL_KEY);
		});

		it.each([
			{
				smtpSetup: true,
				text: 'People you add can edit this workflow. They get an email when you save.',
			},
			{ smtpSetup: false, text: 'People you add can edit this workflow.' },
		])('mentions the email only when n8n can send one ($smtpSetup)', ({ smtpSetup, text }) => {
			settingsStore.isSmtpSetup = smtpSetup;
			const { getByText } = renderComponent({ props: { data: { id: 'workflow-1' } } });

			expect(getByText(text)).toBeVisible();
		});

		it('shows the list without controls when the user cannot change sharing', () => {
			mockGetResourcePermissions.mockReturnValue({ workflow: { share: false } });
			const { getByText, getByRole, queryByTestId } = renderComponent({
				props: { data: { id: 'workflow-1' } },
			});

			expect(getByText('Hans Ost')).toBeVisible();
			expect(getByRole('button', { name: 'Close' })).toBeVisible();
			expect(queryByTestId('workflow-sharing-remove')).not.toBeInTheDocument();
			expect(queryByTestId('workflow-sharing-modal-save-button')).not.toBeInTheDocument();
		});
	});

	describe('personal space restriction message', () => {
		it('should show disabled select with tooltip when in personal space and lacking share permission', async () => {
			// Mock no share permission
			mockGetResourcePermissions.mockReturnValue({
				workflow: { share: false },
			});

			// Set personal project
			projectsStore.personalProject = createTestProject({
				id: 'personal-project-id',
				type: ProjectTypes.Personal,
			});

			const homeProject: ProjectSharingData = {
				id: 'personal-project-id',
				name: 'Personal Project',
				type: ProjectTypes.Personal,
				icon: null,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			};

			workflowsStore.workflowId = 'workflow-1';
			mockWorkflowDocumentState.homeProject = homeProject;

			const props = {
				data: { id: 'workflow-1' },
			};
			const { getByTestId, queryByText } = renderComponent({ props });

			await waitFor(() => {
				// Should show disabled select with tooltip instead of info tip
				expect(getByTestId('project-sharing-select')).toBeInTheDocument();
				// Should not show the old restriction info tip
				expect(
					queryByText("You don't have permission to share personal workflows"),
				).not.toBeInTheDocument();
			});
		});

		it('should show sharee message when not in personal space and lacking share permission', async () => {
			// Mock no share permission
			mockGetResourcePermissions.mockReturnValue({
				workflow: { share: false },
			});

			// Set current project as team project (not personal)
			projectsStore.currentProject = createTestProject({
				id: 'team-project-id',
				type: ProjectTypes.Team,
			});

			workflowsStore.workflowId = 'workflow-1';

			const props = {
				data: { id: 'workflow-1' },
			};
			const { getByText } = renderComponent({ props });

			await waitFor(() => {
				expect(
					getByText(/only .* or users with workflow sharing permission can change/i),
				).toBeInTheDocument();
			});
		});
	});
});
