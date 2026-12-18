import { shallowRef, toValue, type MaybeRefOrGetter } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestWorkflow } from '@/__tests__/mocks';
import { createProjectListItem } from '../__tests__/utils';
import { getDropdownItems, mockedStore } from '@/__tests__/utils';
import type { MockedStore } from '@/__tests__/utils';
import { PROJECT_MOVE_RESOURCE_MODAL } from '../projects.constants';
import ProjectMoveResourceModal from './ProjectMoveResourceModal.vue';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { STORES } from '@n8n/stores';
import { useProjectsStore } from '../projects.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useCredentialsStore } from '@/features/credentials/credentials.store';
import type { ComponentProps } from 'vue-component-type-helpers';
import { ResourceType } from '../projects.utils';
import { ProjectTypes } from '../projects.types';
import type { ProjectSharingData } from 'n8n-workflow';
import type {
	TransferPreview,
	TransferPreviewTarget,
} from '@n8n/frontend-module-type-availability-policies';
import type { ICredentialsResponse } from '@/features/credentials/credentials.types';

const isPrivateCredentialsEnabled = { value: false };
vi.mock('@/features/resolvers/composables/usePrivateCredentials', () => ({
	usePrivateCredentials: () => ({ isEnabled: isPrivateCredentialsEnabled }),
}));

const transferPreviewMock = vi.hoisted(() => ({
	preview: undefined as unknown,
	target: undefined as MaybeRefOrGetter<unknown>,
	destination: undefined as MaybeRefOrGetter<unknown>,
}));

vi.mock('@n8n/frontend-module-type-availability-policies', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('@n8n/frontend-module-type-availability-policies')>();
	return {
		...actual,
		useTransferPreview: (
			target: MaybeRefOrGetter<unknown>,
			destination: MaybeRefOrGetter<unknown>,
		) => {
			transferPreviewMock.target = target;
			transferPreviewMock.destination = destination;
			return { preview: transferPreviewMock.preview };
		},
	};
});

const renderComponent = createComponentRenderer(ProjectMoveResourceModal, {
	pinia: createTestingPinia({
		initialState: {
			[STORES.UI]: {
				modalStateById: {
					[PROJECT_MOVE_RESOURCE_MODAL]: { open: true },
				},
			},
		},
	}),
	global: {
		stubs: {
			Dialog: {
				props: { open: { type: Boolean, default: false } },
				template: '<div v-if="open" role="dialog"><slot /></div>',
			},
			DialogHeader: { template: '<div><slot /></div>' },
			DialogTitle: { template: '<h2><slot /></h2>' },
			DialogDescription: { template: '<p><slot /></p>' },
			DialogFooter: { template: '<div><slot /></div>' },
		},
	},
});

let telemetry: ReturnType<typeof useTelemetry>;
let projectsStore: MockedStore<typeof useProjectsStore>;
let workflowsListStore: MockedStore<typeof useWorkflowsListStore>;
let credentialsStore: MockedStore<typeof useCredentialsStore>;

describe('ProjectMoveResourceModal', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		transferPreviewMock.preview = shallowRef<TransferPreview | null>(null);
		isPrivateCredentialsEnabled.value = false;
		telemetry = useTelemetry();
		projectsStore = mockedStore(useProjectsStore);
		workflowsListStore = mockedStore(useWorkflowsListStore);
		credentialsStore = mockedStore(useCredentialsStore);

		// Default: no results
		projectsStore.searchProjects.mockResolvedValue({ count: 0, data: [] });
		projectsStore.globalProjectPermissions = { list: true };
	});

	it('should send telemetry when mounted', async () => {
		const telemetryTrackSpy = vi.spyOn(telemetry, 'track');

		const projects = [createProjectListItem()];
		projectsStore.searchProjects.mockResolvedValue({ count: projects.length, data: projects });
		workflowsListStore.fetchWorkflow.mockResolvedValueOnce(createTestWorkflow());

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				resource: createTestWorkflow({
					id: '1',
					name: 'My Workflow',
					homeProject: {
						id: '2',
						name: 'My Project',
					} as ProjectSharingData,
				}),
			},
		};
		renderComponent({ props });
		expect(telemetryTrackSpy).toHaveBeenCalledWith(
			'User clicked to move a workflow',
			expect.objectContaining({ workflow_id: '1' }),
		);
	});

	it('should show empty options text when no projects available', async () => {
		projectsStore.searchProjects.mockResolvedValue({ count: 0, data: [] });
		workflowsListStore.fetchWorkflow.mockResolvedValueOnce(createTestWorkflow());

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				resource: createTestWorkflow({
					id: '1',
					name: 'My Workflow',
					homeProject: {
						id: '2',
						name: 'My Project',
					} as ProjectSharingData,
				}),
			},
		};
		const { getByTestId } = renderComponent({ props });
		// The ProjectSharing select should be rendered
		expect(getByTestId('project-sharing-select')).toBeVisible();
	});

	it('should not hide project select if filter has no result', async () => {
		const projects = Array.from({ length: 5 }, createProjectListItem);
		projectsStore.searchProjects.mockResolvedValue({ count: projects.length, data: projects });

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'Workflow',
				resource: createTestWorkflow({
					id: '1',
					name: 'My Workflow',
					homeProject: {
						id: projects[0].id,
						name: projects[0].name,
					} as ProjectSharingData,
				}),
			},
		};

		const { getByTestId, getByRole } = renderComponent({ props });

		const projectSelect = getByTestId('project-sharing-select');
		const projectSelectInput: HTMLInputElement = getByRole('combobox');
		expect(projectSelectInput).toBeVisible();
		expect(projectSelect).toBeVisible();

		const projectSelectDropdownItems = await getDropdownItems(projectSelect);
		// Home project is excluded by ProjectSharing
		expect(projectSelectDropdownItems).toHaveLength(projects.length - 1);

		await userEvent.click(projectSelectInput);
		await userEvent.type(projectSelectInput, 'non-existing project');

		expect(projectSelect).toBeVisible();
	});

	it('should not load workflow if the resource is a credential', async () => {
		const telemetryTrackSpy = vi.spyOn(telemetry, 'track');
		const projects = [createProjectListItem()];
		projectsStore.searchProjects.mockResolvedValue({ count: projects.length, data: projects });

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Credential,
				resourceTypeLabel: 'credential',
				resource: createTestWorkflow({
					id: '1',
					name: 'My credential',
					homeProject: {
						id: '2',
						name: 'My Project',
					} as ProjectSharingData,
					sharedWithProjects: [
						{ id: '3', name: 'Shared A' },
						{ id: '4', name: 'Shared B' },
					] as ProjectSharingData[],
				}),
			},
		};

		const { getByText } = renderComponent({ props });
		expect(telemetryTrackSpy).toHaveBeenCalledWith(
			'User clicked to move a credential',
			expect.objectContaining({ credential_id: '1' }),
		);
		expect(workflowsListStore.fetchWorkflow).not.toHaveBeenCalled();
		expect(
			getByText('Existing sharing is removed (Currently shared with 2 projects)'),
		).toBeVisible();
	});

	it('should send credential IDs when workflow moved with used credentials and checkbox checked', async () => {
		const destinationProject = createProjectListItem();
		const currentProjectId = '123';
		const movedWorkflow = {
			...createTestWorkflow(),
			usedCredentials: [
				{
					id: '1',
					name: 'PG Credential',
					credentialType: 'postgres',
					currentUserCanUse: true,
				},
				{
					id: '2',
					name: 'Notion Credential',
					credentialType: 'notion',
					currentUserCanUse: true,
				},
			],
		};

		projectsStore.currentProjectId = currentProjectId;
		projectsStore.searchProjects.mockResolvedValue({
			count: 1,
			data: [destinationProject],
		});
		workflowsListStore.fetchWorkflow.mockResolvedValueOnce(movedWorkflow);
		credentialsStore.fetchAllCredentials.mockResolvedValueOnce([
			{
				id: '1',
				name: 'PG Credential',
				createdAt: '2021-01-01T00:00:00Z',
				updatedAt: '2021-01-01T00:00:00Z',
				type: 'postgres',
				scopes: ['credential:share'],
				isManaged: false,
			},
			{
				id: '2',
				name: 'Notion Credential',
				createdAt: '2021-01-01T00:00:00Z',
				updatedAt: '2021-01-01T00:00:00Z',
				type: 'notion',
				scopes: ['credential:share'],
				isManaged: false,
			},
			{
				id: '3',
				name: 'Another Credential',
				createdAt: '2021-01-01T00:00:00Z',
				updatedAt: '2021-01-01T00:00:00Z',
				type: 'another',
				scopes: ['credential:share'],
				isManaged: false,
			},
		]);

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				resource: movedWorkflow,
			},
		};
		const { getByTestId, getByText } = renderComponent({ props });
		expect(getByTestId('project-move-resource-modal-button')).toBeDisabled();
		expect(getByText('Existing sharing is removed')).toBeVisible();

		const projectSelect = getByTestId('project-sharing-select');
		expect(projectSelect).toBeVisible();

		const projectSelectDropdownItems = await getDropdownItems(projectSelect);
		await userEvent.click(projectSelectDropdownItems[0]);

		expect(getByTestId('project-move-resource-modal-button')).toBeEnabled();

		await userEvent.click(getByTestId('project-move-resource-modal-checkbox-all'));
		await userEvent.click(getByTestId('project-move-resource-modal-button'));

		expect(projectsStore.moveResourceToProject).toHaveBeenCalledWith(
			'workflow',
			movedWorkflow.id,
			destinationProject.id,
			undefined,
			['1', '2'],
		);
	});

	describe('resolvable credential warning', () => {
		const makeCredential = (isResolvable: boolean): ICredentialsResponse =>
			({
				id: '1',
				name: 'My private credential',
				type: 'oAuth2Api',
				createdAt: '2021-01-01T00:00:00Z',
				updatedAt: '2021-01-01T00:00:00Z',
				isManaged: false,
				isResolvable,
				homeProject: { id: '2', name: 'My Project' } as ProjectSharingData,
			}) as ICredentialsResponse;

		const props = (isResolvable: boolean): ComponentProps<typeof ProjectMoveResourceModal> => ({
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Credential,
				resourceTypeLabel: 'credential',
				resource: makeCredential(isResolvable),
			},
		});

		beforeEach(() => {
			isPrivateCredentialsEnabled.value = true;
			projectsStore.searchProjects.mockResolvedValue({ count: 1, data: [createProjectListItem()] });
		});

		it('warns when moving a resolvable credential', async () => {
			const { findByTestId } = renderComponent({ props: props(true) });

			expect(await findByTestId('project-move-resource-modal-resolvable-warning')).toBeVisible();
		});

		it('does not warn when moving a non-resolvable credential', async () => {
			const { queryByTestId } = renderComponent({ props: props(false) });
			await vi.waitFor(() => expect(projectsStore.searchProjects).toHaveBeenCalled());

			expect(queryByTestId('project-move-resource-modal-resolvable-warning')).toBeNull();
		});

		it('does not warn when private credentials are disabled', async () => {
			isPrivateCredentialsEnabled.value = false;

			const { queryByTestId } = renderComponent({ props: props(true) });
			await vi.waitFor(() => expect(projectsStore.searchProjects).toHaveBeenCalled());

			expect(queryByTestId('project-move-resource-modal-resolvable-warning')).toBeNull();
		});

		describe('destination filter', () => {
			const personalProject = createProjectListItem(ProjectTypes.Personal);
			const teamProject = {
				...createProjectListItem(ProjectTypes.Team),
				name: 'Team destination',
			};

			beforeEach(() => {
				projectsStore.searchProjects.mockResolvedValue({
					count: 2,
					data: [personalProject, teamProject],
				});
			});

			it('hides personal projects for a resolvable credential', async () => {
				const { getByTestId } = renderComponent({ props: props(true) });

				const dropdownItems = await getDropdownItems(getByTestId('project-sharing-select'));

				expect(dropdownItems).toHaveLength(1);
				expect(dropdownItems[0]).toHaveTextContent('Team destination');
			});

			it('hides personal projects even when private credentials are disabled', async () => {
				// the backend rejects the move on `isResolvable` alone, regardless of the module
				isPrivateCredentialsEnabled.value = false;

				const { getByTestId } = renderComponent({ props: props(true) });

				const dropdownItems = await getDropdownItems(getByTestId('project-sharing-select'));

				expect(dropdownItems).toHaveLength(1);
				expect(dropdownItems[0]).toHaveTextContent('Team destination');
			});

			it('keeps personal projects for a non-resolvable credential', async () => {
				const { getByTestId } = renderComponent({ props: props(false) });

				const dropdownItems = await getDropdownItems(getByTestId('project-sharing-select'));

				expect(dropdownItems).toHaveLength(2);
			});
		});
	});

	it('should prevent duplicate submissions when button clicked multiple times', async () => {
		const destinationProject = createProjectListItem();
		projectsStore.searchProjects.mockResolvedValue({
			count: 1,
			data: [destinationProject],
		});
		workflowsListStore.fetchWorkflow.mockResolvedValueOnce(createTestWorkflow());

		// Make moveResourceToProject take time to simulate slow operation
		let resolveMove: () => void;
		const movePromise = new Promise<undefined>((resolve) => {
			resolveMove = () => resolve(undefined);
		});
		projectsStore.moveResourceToProject.mockReturnValue(movePromise);

		const props: ComponentProps<typeof ProjectMoveResourceModal> = {
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType: ResourceType.Workflow,
				resourceTypeLabel: 'workflow',
				resource: createTestWorkflow({
					id: '1',
					name: 'My Workflow',
				}),
			},
		};

		const { getByTestId } = renderComponent({ props });

		// Select a project
		const projectSelect = getByTestId('project-sharing-select');
		const projectSelectDropdownItems = await getDropdownItems(projectSelect);
		await userEvent.click(projectSelectDropdownItems[0]);

		const moveButton = getByTestId('project-move-resource-modal-button');
		expect(moveButton).toBeEnabled();

		// Click the button multiple times rapidly
		await userEvent.click(moveButton);
		await userEvent.click(moveButton);
		await userEvent.click(moveButton);

		// Should only be called once due to loading state guard
		expect(projectsStore.moveResourceToProject).toHaveBeenCalledTimes(1);

		// Resolve the operation
		resolveMove!();
		await movePromise;
	});

	describe('transfer policy warning', () => {
		const destinationProject = createProjectListItem(ProjectTypes.Team);
		const restrictedPreview: TransferPreview = {
			restricted: [
				{
					kind: 'credential-type-unavailable',
					checkId: 'credential-type-availability',
					message: 'blocked',
					subject: 'slackApi',
					subjectType: 'credentialType',
					scope: 'instance',
				},
			],
			unpublishReasons: [],
			workflowsToUnpublish: [],
			checkFailed: false,
		};

		const setPreview = (preview: TransferPreview | null) => {
			(transferPreviewMock.preview as ReturnType<typeof shallowRef>).value = preview;
		};
		const currentTarget = () => toValue(transferPreviewMock.target) as TransferPreviewTarget | null;

		const propsFor = (
			resourceType: ResourceType.Workflow | ResourceType.Credential,
		): ComponentProps<typeof ProjectMoveResourceModal> => ({
			modalName: PROJECT_MOVE_RESOURCE_MODAL,
			data: {
				resourceType,
				resourceTypeLabel: resourceType,
				resource: createTestWorkflow({ id: 'resource-1', name: 'My resource' }),
			},
		});

		beforeEach(() => {
			projectsStore.searchProjects.mockResolvedValue({ count: 1, data: [destinationProject] });
			workflowsListStore.fetchWorkflow.mockResolvedValue(createTestWorkflow());
		});

		it.each([
			[ResourceType.Workflow, 'workflow'],
			[ResourceType.Credential, 'credential'],
		] as const)('should build a %s target from the resource id', (resourceType, expected) => {
			renderComponent({ props: propsFor(resourceType) });

			expect(currentTarget()).toEqual({ resourceType: expected, id: 'resource-1' });
		});

		it('should list only the removed sharing when there is no preview', async () => {
			const { getByTestId } = renderComponent({ props: propsFor(ResourceType.Credential) });
			await vi.waitFor(() => expect(projectsStore.searchProjects).toHaveBeenCalled());

			expect(getByTestId('transfer-policy-warning').querySelectorAll('li')).toHaveLength(1);
		});

		it('should render the warning naming the selected project for a credential preview', async () => {
			setPreview(restrictedPreview);
			const { getByTestId } = renderComponent({ props: propsFor(ResourceType.Credential) });

			const items = await getDropdownItems(getByTestId('project-sharing-select'));
			await userEvent.click(items[0]);

			await vi.waitFor(() => expect(getByTestId('transfer-policy-warning')).toBeVisible());
			expect(getByTestId('transfer-policy-warning')).toHaveTextContent(
				destinationProject.name as string,
			);
		});

		it('should pass the selected project id as the preview destination', async () => {
			const { getByTestId } = renderComponent({ props: propsFor(ResourceType.Workflow) });
			expect(toValue(transferPreviewMock.destination)).toBeUndefined();

			const items = await getDropdownItems(getByTestId('project-sharing-select'));
			await userEvent.click(items[0]);

			expect(toValue(transferPreviewMock.destination)).toBe(destinationProject.id);
		});
	});
});
