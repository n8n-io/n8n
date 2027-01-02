import { defineComponent, nextTick, reactive } from 'vue';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import {
	clickDropdownItem,
	getDropdownItems,
	mockedStore,
	type MockedStore,
	useEmitters,
	waitAllPromises,
	type Emitter,
} from '@/__tests__/utils';
import ProjectSettings from './ProjectSettings.vue';
import { useProjectsStore } from '../projects.store';
import {
	EnterpriseEditionFeature,
	MODAL_CANCEL,
	MODAL_CLOSE,
	MODAL_CONFIRM,
} from '@/app/constants';
import { VIEWS } from '@n8n/frontend-constants/views';
import type { Project } from '../projects.types';
import { ProjectTypes } from '../projects.types';
import type { ProjectSettingsPageId } from '../composables/useProjectSettingsPages';
import { createProjectListItem } from '../__tests__/utils';
import { createUser } from '@/__tests__/data/users';
import { useUsersStore } from '@n8n/stores/users.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import type { FrontendSettings } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

const mockTrack = vi.fn();
const mockShowMessage = vi.fn();
const mockShowError = vi.fn();
const mockRouterPush = vi.fn();
// Shared by every useRoute() call, so a test picks the settings page before rendering
// and can switch pages on a mounted component.
const mockRoute = reactive({
	params: {} as Record<string, string>,
	query: {} as Record<string, string>,
});
type RouteLeaveGuard = (to: unknown, from: unknown, next: (arg?: unknown) => void) => unknown;
let routeLeaveGuard: RouteLeaveGuard | undefined;
const { emitters, addEmitter } = useEmitters<
	'projectMembersTable' | 'n8nUserSelect' | 'n8nIconPicker'
>();

const restApi = vi.hoisted(() => ({ getServiceAccounts: vi.fn() }));
vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	...restApi,
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({
		track: mockTrack,
	}),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showMessage: mockShowMessage,
		showError: mockShowError,
	}),
}));

const mockConfirm = vi.fn();
vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: mockConfirm }),
}));

vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');
	return {
		...actual,
		useRouter: vi.fn(() => ({
			currentRoute: {
				value: {
					params: {},
				},
			},
			push: mockRouterPush,
		})),
		useRoute: () => mockRoute,
		onBeforeRouteLeave: (guard: RouteLeaveGuard) => {
			routeLeaveGuard = guard;
		},
	};
});

// Stub child components to simplify event-driven testing
vi.mock('../components/ProjectMembersTable.vue', () => ({
	default: defineComponent({
		name: 'ProjectMembersTableStub',
		props: {
			data: { type: Object, required: true },
			currentUserId: { type: String, required: false },
			projectRoles: { type: Array, required: true },
			actions: { type: Array, required: false },
			canEditRole: { type: Boolean, required: false },
			tableOptions: { type: Object, required: false },
		},
		emits: ['update:options', 'update:role', 'action', 'show-upgrade-dialog'],
		setup(_, { emit }) {
			addEmitter('projectMembersTable', emit as unknown as Emitter);
			return {};
		},
		template:
			'<div data-test-id="project-members-table" :data-can-edit-role="canEditRole" :data-actions-count="actions?.length">' +
			'<div data-test-id="members-count">{{ data.items.length }}</div>' +
			'<div data-test-id="members-total">{{ data.count }}</div>' +
			'<div data-test-id="members-ids">{{ data.items.map((item) => item.id).join(",") }}</div>' +
			'<div data-test-id="members-page">{{ tableOptions?.page }}</div>' +
			'<div data-test-id="members-labels">{{ data.items.map((item) => `${item.firstName}: ${item.email}`).join(",") }}</div>' +
			'</div>',
	}),
}));

vi.mock('@n8n/design-system', async (importOriginal) => {
	const original = await importOriginal<object>();
	return {
		...original,
		N8nInput: defineComponent({
			name: 'N8nInputStub',
			props: { modelValue: { type: String, required: false } },
			emits: ['update:model-value', 'blur'],
			template:
				'<div data-test-id="n8n-input-stub"><input :value="modelValue" @input="$emit(\'update:model-value\', $event.target.value)" @blur="$emit(\'blur\')" /></div>',
		}),
		N8nUserSelect: defineComponent({
			name: 'N8nUserSelectStub',
			props: {
				users: { type: Array, required: true },
				currentUserId: { type: String, required: false },
				placeholder: { type: String, required: false },
				disabled: { type: Boolean, required: false },
				remoteMethod: { type: Function, required: false },
				loading: { type: Boolean, required: false },
			},
			emits: ['update:model-value'],
			setup(_, { emit }) {
				addEmitter('n8nUserSelect', emit as unknown as Emitter);
				return {};
			},
			template:
				'<div data-test-id="project-members-select" :data-disabled="disabled" :data-loading="loading" :data-user-ids="users.map((u) => u.id).join(\',\')" :data-user-labels="users.map((u) => `${u.fullName ?? u.firstName}: ${u.email}`).join(\',\')" :data-disabled-user-ids="users.filter((u) => u.disabled).map((u) => u.id).join(\',\')">' +
				'<input data-test-id="project-members-select-query" @input="remoteMethod?.($event.target.value)" />' +
				'</div>',
		}),
		N8nIconPicker: defineComponent({
			name: 'N8nIconPickerStub',
			props: { modelValue: { type: Object, required: false } },
			emits: ['update:model-value'],
			setup(_, { emit }) {
				addEmitter('n8nIconPicker', emit as unknown as Emitter);
				return {};
			},
			template: '<div data-test-id="icon-picker"></div>',
		}),
	};
});

const renderComponent = createComponentRenderer(ProjectSettings);

const getInput = (element: Element): HTMLInputElement => {
	const input = element.querySelector('input');
	if (!input) throw new Error('Input element not found');
	return input;
};

const getTextarea = (element: Element): HTMLTextAreaElement => {
	const textarea = element.querySelector('textarea');
	if (!textarea) throw new Error('Textarea element not found');
	return textarea;
};

const openPage = (section: ProjectSettingsPageId) => {
	mockRoute.params.section = section;
};

/** The save bar renders its controls only while the form has unsaved changes. */
const getSaveBar = (container: HTMLElement = document.body) =>
	within(within(container).getByTestId('project-settings-save-bar'));

// A hidden save bar may render no element at all, so this query must not require it.
const querySaveButton = (container: HTMLElement = document.body) => {
	const bar = within(container).queryByTestId('project-settings-save-bar');
	return bar ? within(bar).queryByTestId('settings-save-bar-save') : null;
};

const getSaveButton = (container?: HTMLElement) =>
	getSaveBar(container).getByTestId('settings-save-bar-save');

const getDiscardButton = (container?: HTMLElement) =>
	getSaveBar(container).getByTestId('settings-save-bar-discard');

const projects = [
	ProjectTypes.Personal,
	ProjectTypes.Personal,
	ProjectTypes.Team,
	ProjectTypes.Team,
].map(createProjectListItem);

let projectsStore: MockedStore<typeof useProjectsStore>;
let usersStore: MockedStore<typeof useUsersStore>;
let settingsStore: MockedStore<typeof useSettingsStore>;
let rolesStore: MockedStore<typeof useRolesStore>;

describe('ProjectSettings', () => {
	beforeEach(() => {
		mockTrack.mockClear();
		mockShowMessage.mockClear();
		mockShowError.mockClear();
		mockRouterPush.mockClear();
		routeLeaveGuard = undefined;
		mockRoute.params = {};
		mockRoute.query = {};
		mockConfirm.mockReset();

		mockShowMessage.mockReturnValue({ id: 'test', close: vi.fn() });
		createTestingPinia();

		projectsStore = mockedStore(useProjectsStore);
		projectsStore.searchProjects.mockResolvedValue({ count: projects.length, data: projects });
		projectsStore.fetchProjectPoolSettings.mockResolvedValue(undefined);
		projectsStore.globalProjectPermissions = { list: true };
		usersStore = mockedStore(useUsersStore);
		settingsStore = mockedStore(useSettingsStore);
		rolesStore = mockedStore(useRolesStore);

		settingsStore.settings = {
			enterprise: {
				projects: {
					team: { limit: -1 },
				},
			},
			folders: { enabled: false },
		} as FrontendSettings;

		rolesStore.processedProjectRoles = [
			{
				slug: 'project:admin',
				displayName: 'Admin',
				description: null,
				systemRole: false,
				roleType: 'project' as const,
				scopes: [],
				licensed: true,
			},
			{
				slug: 'project:editor',
				displayName: 'Editor',
				description: null,
				systemRole: false,
				roleType: 'project' as const,
				scopes: [],
				licensed: true,
			},
			{
				slug: 'project:viewer',
				displayName: 'Viewer',
				description: null,
				systemRole: false,
				roleType: 'project' as const,
				scopes: [],
				licensed: true,
			},
		];

		const mockProject: Project = {
			id: '123',
			name: 'Test Project',
			description: '',
			type: 'team',
			icon: { type: 'icon', value: 'layers' },
			createdAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			relations: [
				{
					id: '1',
					firstName: 'John',
					lastName: 'Doe',
					email: 'john@example.com',
					role: 'project:admin',
				},
			],
			scopes: ['project:read', 'project:update', 'project:manageMembers'],
			rolesManaged: false,
		};

		projectsStore.currentProject = mockProject;
		projectsStore.currentProjectId = mockProject.id;
		projectsStore.availableProjects = projects;

		usersStore.allUsers = [
			createUser({ id: '1', firstName: 'John', lastName: 'Doe', email: 'john@example.com' }),
			createUser({ id: '2', firstName: 'Jane', lastName: 'Roe', email: 'jane@example.com' }),
			createUser({
				id: 'current-user',
				firstName: 'Current',
				lastName: 'User',
				email: 'current@example.com',
			}),
		];
		usersStore.usersById = Object.fromEntries(usersStore.allUsers.map((u) => [u.id, u]));

		usersStore.currentUser = {
			id: 'current-user',
			firstName: 'Current',
			lastName: 'User',
			email: 'current@example.com',
			isDefaultUser: false,
			isPending: false,
			isPendingUser: false,
			mfaEnabled: false,
			signInType: 'email',
		};
	});

	it('deletes project with transfer or wipe based on modal selection', async () => {
		projectsStore.deleteProject.mockResolvedValue();
		projectsStore.getResourceCounts.mockResolvedValue({
			credentials: 0,
			workflows: 1,
			dataTables: 0,
		});

		const r1 = renderComponent();
		const deleteButton = r1.getByTestId('project-settings-delete-button');

		// Case 1: Non-empty project, transfer to another project
		await userEvent.click(deleteButton);
		await nextTick();
		expect(r1.getByTestId('project-settings-delete-confirm-button')).toBeInTheDocument();

		const [transferRadio] = r1.getAllByRole('radio');
		await userEvent.click(transferRadio);
		await nextTick();

		const transferSelect = r1.getByTestId('project-sharing-select');
		const transferOptions = await getDropdownItems(transferSelect);
		await clickDropdownItem(transferOptions[0]);
		await nextTick();

		await userEvent.click(r1.getByTestId('project-settings-delete-confirm-button'));
		await nextTick();
		expect(projectsStore.deleteProject).toHaveBeenCalledWith('123', expect.any(String));
		expect(mockRouterPush).toHaveBeenCalledWith({ name: VIEWS.HOMEPAGE });

		// Case 2: Empty project, wiping directly (no transfer)
		projectsStore.deleteProject.mockClear();
		projectsStore.getResourceCounts.mockResolvedValue({
			credentials: 0,
			workflows: 0,
			dataTables: 0,
		});

		// unmount previous instance and re-render to reset dialog internal state
		r1.unmount();
		const r2 = renderComponent();
		const deleteButton2 = r2.getByTestId('project-settings-delete-button');
		await userEvent.click(deleteButton2);
		await nextTick();
		await userEvent.click(r2.getByTestId('project-settings-delete-confirm-button'));
		await nextTick();
		expect(projectsStore.deleteProject).toHaveBeenCalledWith('123', undefined);
	});

	it('explains the project delete in the danger zone', async () => {
		const { getByTestId, getByText } = renderComponent();
		await nextTick();

		expect(getByText('Danger zone')).toBeInTheDocument();
		expect(
			getByText(
				'When deleting a project, you can also choose to move all workflows and credentials to another project.',
			),
		).toBeInTheDocument();
		expect(getByTestId('project-settings-delete-button')).toBeInTheDocument();
	});

	it('renders core form elements and initializes state', async () => {
		const { getByTestId } = renderComponent();
		await nextTick();
		expect(getByTestId('project-settings-container')).toBeInTheDocument();
		// Without a section in the URL, the first page the user can open is shown
		expect(getByTestId('project-settings-page-header')).toHaveTextContent('General');
		const nameInput = getByTestId('project-settings-name-input');
		const descriptionInput = getByTestId('project-settings-description-input');
		expect(nameInput).toBeInTheDocument();
		expect(descriptionInput).toBeInTheDocument();
		// The save bar only appears once there are unsaved changes
		expect(querySaveButton()).not.toBeInTheDocument();
		const actualName = getInput(nameInput);
		const actualDesc = getTextarea(descriptionInput);
		expect(actualName.value).toBe('Test Project');
		expect(actualDesc.value).toBe('');
	});

	it('shows only the page named in the URL', async () => {
		openPage('members');
		const { getByTestId, queryByTestId } = renderComponent();
		await nextTick();

		expect(getByTestId('project-settings-page-header')).toHaveTextContent('Members');
		expect(getByTestId('project-members-table')).toBeInTheDocument();
		expect(queryByTestId('project-settings-name-input')).not.toBeInTheDocument();
		expect(queryByTestId('project-settings-delete-button')).not.toBeInTheDocument();

		openPage('general');
		await nextTick();

		expect(getByTestId('project-settings-page-header')).toHaveTextContent('General');
		expect(getByTestId('project-settings-name-input')).toBeInTheDocument();
		expect(queryByTestId('project-members-table')).not.toBeInTheDocument();
	});

	describe('Managed project roles', () => {
		beforeEach(() => {
			openPage('members');
		});

		it('disables member management and shows notice when roles are managed', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				rolesManaged: true,
			};

			const { getByTestId, queryByTestId } = renderComponent();
			await nextTick();

			expect(queryByTestId('project-roles-managed-notice')).toBeInTheDocument();
			expect(getByTestId('project-members-select')).toHaveAttribute('data-disabled', 'true');
			expect(getByTestId('project-members-table')).toHaveAttribute('data-can-edit-role', 'false');
			// remove action is suppressed -> empty actions array
			expect(getByTestId('project-members-table')).toHaveAttribute('data-actions-count', '0');
		});

		it('allows member management and hides notice when roles are not managed', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				rolesManaged: false,
			};

			const { getByTestId, queryByTestId } = renderComponent();
			await nextTick();

			expect(queryByTestId('project-roles-managed-notice')).not.toBeInTheDocument();
			expect(getByTestId('project-members-select')).toHaveAttribute('data-disabled', 'false');
			expect(getByTestId('project-members-table')).toHaveAttribute('data-can-edit-role', 'true');
			// remove action is available -> non-empty actions array
			expect(getByTestId('project-members-table')).toHaveAttribute('data-actions-count', '1');
		});

		it('blocks member management when the project role lacks project:manageMembers', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'project:update'],
				rolesManaged: false,
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('project-members-select')).toHaveAttribute('data-disabled', 'true');
			expect(getByTestId('project-members-table')).toHaveAttribute('data-can-edit-role', 'false');
			// removing a member needs the same scope -> no actions offered
			expect(getByTestId('project-members-table')).toHaveAttribute('data-actions-count', '0');
		});

		it('still shows member management when the role has project:manageMembers but not project:update', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'project:manageMembers'],
				rolesManaged: false,
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('project-members-select')).toHaveAttribute('data-disabled', 'false');
			expect(getByTestId('project-members-table')).toHaveAttribute('data-can-edit-role', 'true');
			expect(getByTestId('project-members-table')).toHaveAttribute('data-actions-count', '1');
		});

		it('exposes only member management to a project:manageMembers role, not project editing', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'project:manageMembers'],
				rolesManaged: false,
			};
			// The General page needs project:update, so asking for it falls back to Members
			openPage('general');

			const { getByTestId, queryByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('project-settings-page-header')).toHaveTextContent('Members');
			expect(getByTestId('project-members-table')).toBeInTheDocument();
			// Editing project details and deleting the project both need project:update
			expect(queryByTestId('project-settings-name-input')).not.toBeInTheDocument();
			expect(queryByTestId('project-settings-description-input')).not.toBeInTheDocument();
			expect(querySaveButton()).not.toBeInTheDocument();
			expect(queryByTestId('project-settings-delete-button')).not.toBeInTheDocument();
		});
	});

	describe('Form interactions', () => {
		it('marks dirty, cancels reset, and saves via Enter and button', async () => {
			const updateSpy = vi.spyOn(projectsStore, 'updateProject').mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();
			const nameInput = getByTestId('project-settings-name-input');
			const actualInput = getInput(nameInput);

			// Dirty then discard
			expect(querySaveButton()).not.toBeInTheDocument();
			await userEvent.type(actualInput, ' Extra');
			const discardBtn = getDiscardButton();
			expect(discardBtn).toBeEnabled();
			await userEvent.click(discardBtn);
			expect(actualInput.value).toBe('Test Project');
			// The save bar hides again when clean
			expect(querySaveButton()).not.toBeInTheDocument();

			// Save via Enter
			await userEvent.type(actualInput, ' - Updated');
			await userEvent.type(actualInput, '{enter}');
			await nextTick();
			expect(updateSpy).toHaveBeenCalledWith(
				'123',
				expect.objectContaining({ name: 'Test Project - Updated', description: '' }),
			);
			expect(mockShowMessage).toHaveBeenCalled();
			expect(mockTrack).toHaveBeenCalledWith(
				'User changed project name',
				expect.objectContaining({ project_id: '123', name: 'Test Project - Updated' }),
			);

			// Saving hides the save bar
			expect(querySaveButton()).not.toBeInTheDocument();

			// Save via the save bar
			await userEvent.type(actualInput, ' Again');
			const saveBtn = getSaveButton();
			expect(saveBtn).toBeEnabled();
			await userEvent.click(saveBtn);
			await nextTick();
			expect(updateSpy).toHaveBeenCalledTimes(2);
			expect(mockShowMessage).toHaveBeenCalledTimes(2);
			expect(querySaveButton()).not.toBeInTheDocument();
		});

		it('keeps unsaved edits when the store loads the same project again', async () => {
			const { getByTestId } = renderComponent();
			const actualInput = getInput(getByTestId('project-settings-name-input'));
			await userEvent.type(actualInput, ' Edited');

			// A section change updates the route, so the store fetches the project again.
			const savedProject = projectsStore.currentProject!;
			projectsStore.currentProject = { ...savedProject };
			await nextTick();
			expect(actualInput.value).toBe('Test Project Edited');

			// Another project still resets the form.
			projectsStore.currentProject = { ...savedProject, id: '456', name: 'Other Project' };
			await nextTick();
			expect(actualInput.value).toBe('Other Project');
		});
	});

	describe('Validation and error handling', () => {
		it('prevents invalid save and shows error on failed save', async () => {
			const error = new Error('Save failed');
			projectsStore.updateProject.mockRejectedValue(error);
			const { getByTestId } = renderComponent();
			const nameInput = getByTestId('project-settings-name-input');
			const actualInput = getInput(nameInput);

			await userEvent.type(actualInput, ' Updated');
			await userEvent.type(actualInput, '{enter}');
			await nextTick();
			expect(projectsStore.updateProject).toHaveBeenCalled();
			expect(mockShowError).toHaveBeenCalledWith(error, expect.any(String));
			expect(mockShowMessage).not.toHaveBeenCalled();

			// A failed save keeps the changes pending
			expect(getSaveButton()).toBeEnabled();

			projectsStore.updateProject.mockClear();
			await userEvent.clear(actualInput);
			const saveButton2 = getSaveButton();
			expect(saveButton2).toBeDisabled();
			await userEvent.click(saveButton2);
			expect(projectsStore.updateProject).not.toHaveBeenCalled();
		});
	});

	describe('Save state and validation', () => {
		it('maintains state after save and validation toggles', async () => {
			const updateSpy = vi.spyOn(projectsStore, 'updateProject').mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();
			const nameInput = getByTestId('project-settings-name-input');
			const actualInput = getInput(nameInput);

			await userEvent.clear(actualInput);
			const saveButton = getSaveButton();
			expect(saveButton).toBeDisabled();
			await userEvent.type(actualInput, 'Valid Project Name');
			expect(saveButton).toBeEnabled();
			expect(getDiscardButton()).toBeEnabled();
			await userEvent.click(saveButton);
			await nextTick();
			expect(updateSpy).toHaveBeenCalled();
			// The save bar hides when clean again
			expect(querySaveButton()).not.toBeInTheDocument();
		});
	});

	describe('Members table and role updates', () => {
		beforeEach(() => {
			openPage('members');
		});

		it('adds a member immediately and emits telemetry', async () => {
			const addSpy = vi.spyOn(projectsStore, 'addMember').mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();
			await nextTick();

			// Initially one member
			expect(getByTestId('members-count').textContent).toBe('1');

			// Add member via user select
			emitters.n8nUserSelect.emit('update:model-value', '2');
			await nextTick();
			expect(getByTestId('members-count').textContent).toBe('2');
			expect(addSpy).toHaveBeenCalledWith('123', expect.objectContaining({ userId: '2' }));
			expect(mockShowMessage).toHaveBeenCalled();
			expect(mockTrack).toHaveBeenCalledWith(
				'User added member to project',
				expect.objectContaining({ project_id: '123', target_user_id: '2' }),
			);
		});
		it('filters members by search term', async () => {
			// Set up project with 10+ members to make search visible
			const mockProjectWith10Members: Project = {
				...projectsStore.currentProject!,
				relations: [
					{
						id: '1',
						firstName: 'Alice',
						lastName: 'Smith',
						email: 'alice@example.com',
						role: 'project:editor',
					},
					{
						id: '2',
						firstName: 'Bob',
						lastName: 'Johnson',
						email: 'bob@example.com',
						role: 'project:editor',
					},
					{
						id: '3',
						firstName: 'Charlie',
						lastName: 'Williams',
						email: 'charlie@example.com',
						role: 'project:editor',
					},
					...Array.from({ length: 7 }, (_, i) => ({
						id: String(i + 4),
						firstName: `User${i + 4}`,
						lastName: 'Test',
						email: `user${i + 4}@example.com`,
						role: 'project:editor',
					})),
				],
			};
			// Also add these users to usersById so relationUsers computed can find them
			usersStore.allUsers = [
				createUser({ id: '1', firstName: 'Alice', lastName: 'Smith', email: 'alice@example.com' }),
				createUser({ id: '2', firstName: 'Bob', lastName: 'Johnson', email: 'bob@example.com' }),
				createUser({
					id: '3',
					firstName: 'Charlie',
					lastName: 'Williams',
					email: 'charlie@example.com',
				}),
				...Array.from({ length: 7 }, (_, i) =>
					createUser({
						id: String(i + 4),
						firstName: `User${i + 4}`,
						lastName: 'Test',
						email: `user${i + 4}@example.com`,
					}),
				),
			];
			usersStore.usersById = Object.fromEntries(usersStore.allUsers.map((u) => [u.id, u]));
			projectsStore.currentProject = mockProjectWith10Members;

			const wrapper = renderComponent();
			await nextTick();

			// Search input should be visible with 10+ members
			const searchContainer = wrapper.getByTestId('project-members-search');
			const searchInput = searchContainer.querySelector('input')!;

			// Initially should show all 10 members
			expect(wrapper.getByTestId('members-count').textContent).toBe('10');

			// Search for "Alice"
			await userEvent.type(searchInput, 'Alice');
			await nextTick();

			// Should now show only 1 member (Alice)
			expect(wrapper.getByTestId('members-count').textContent).toBe('1');

			// Clear search
			await userEvent.clear(searchInput);
			await nextTick();

			// Should show all 10 members again
			expect(wrapper.getByTestId('members-count').textContent).toBe('10');

			// Search by email domain
			await userEvent.type(searchInput, 'bob@');
			await nextTick();

			// Should show only Bob
			expect(wrapper.getByTestId('members-count').textContent).toBe('1');
		});

		it('matches each search term against any name or email field', async () => {
			const people = [
				{ id: '1', firstName: 'José', lastName: 'Smith', email: 'jose@example.com' },
				{ id: '2', firstName: 'Bob', lastName: 'Johnson', email: 'bob@example.com' },
				...Array.from({ length: 8 }, (_, i) => ({
					id: String(i + 3),
					firstName: `User${i + 3}`,
					lastName: 'Test',
					email: `user${i + 3}@example.com`,
				})),
			];
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				relations: people.map((person) => ({ ...person, role: 'project:editor' })),
			};
			usersStore.allUsers = people.map((person) => createUser(person));
			usersStore.usersById = Object.fromEntries(usersStore.allUsers.map((u) => [u.id, u]));

			const wrapper = renderComponent();
			await nextTick();
			const searchInput = getInput(wrapper.getByTestId('project-members-search'));
			const countFor = async (query: string) => {
				await userEvent.clear(searchInput);
				if (query) await userEvent.type(searchInput, query);
				await nextTick();
				return wrapper.getByTestId('members-count').textContent;
			};

			expect(await countFor('jose smith')).toBe('1');
			expect(await countFor('Smith José')).toBe('1');
			expect(await countFor(' smith ')).toBe('1');
			expect(await countFor('jose johnson')).toBe('0');
			expect(await countFor('test example.com')).toBe('8');
		});

		it('inline role change saves immediately with telemetry', async () => {
			const roleSpy = vi.spyOn(projectsStore, 'updateMemberRole').mockResolvedValue(undefined);
			renderComponent();
			await nextTick();

			emitters.projectMembersTable.emit('update:role', { userId: '1', role: 'project:editor' });
			await nextTick();
			expect(roleSpy).toHaveBeenCalledWith('123', '1', 'project:editor');
			expect(mockShowMessage).toHaveBeenCalled();
			expect(mockTrack).toHaveBeenCalledWith(
				'User changed member role on project',
				expect.objectContaining({ project_id: '123', target_user_id: '1', role: 'project:editor' }),
			);
		});

		it('rolls back role on save error', async () => {
			// First, inline update fails and rolls back
			vi.spyOn(projectsStore, 'updateMemberRole').mockRejectedValueOnce(new Error('fail'));
			const wrapper = renderComponent();
			await nextTick();
			emitters.projectMembersTable.emit('update:role', { userId: '1', role: 'project:viewer' });
			await nextTick();
			expect(mockShowError).toHaveBeenCalled();

			// Next form save, from the General page, persists only name/description and succeeds
			openPage('general');
			await nextTick();
			const nameInput = wrapper.getByTestId('project-settings-name-input');
			await userEvent.type(getInput(nameInput), ' touch');
			await userEvent.click(getSaveButton());
			await nextTick();
			const lastCall = projectsStore.updateProject.mock.calls.pop();
			const payload = lastCall?.[1];
			expect(payload).toEqual(
				expect.objectContaining({ name: expect.any(String), description: expect.any(String) }),
			);
			expect(payload).not.toHaveProperty('relations');
		});

		it('removes member immediately and shows success toast with telemetry', async () => {
			const removeSpy = vi.spyOn(projectsStore, 'removeMember').mockResolvedValue(undefined);
			const { getByTestId, queryByTestId } = renderComponent();
			await nextTick();
			expect(getByTestId('members-count').textContent).toBe('1');

			// Remove member via inline action
			emitters.projectMembersTable.emit('action', { action: 'remove', userId: '1' });
			await nextTick();

			// Members list container should now be hidden
			expect(queryByTestId('members-count')).toBeNull();
			expect(removeSpy).toHaveBeenCalledWith('123', '1');
			expect(mockShowMessage).toHaveBeenCalled();
			expect(mockTrack).toHaveBeenCalledWith(
				'User removed member from project',
				expect.objectContaining({ project_id: '123', target_user_id: '1' }),
			);

			// Removing a member saves immediately, so there is nothing left to save
			expect(querySaveButton()).not.toBeInTheDocument();
		});

		it('saves only name and description with Save button', async () => {
			openPage('general');
			const wrapper = renderComponent();
			await nextTick();

			// Edit name and description
			const nameInput = wrapper.getByTestId('project-settings-name-input');
			await userEvent.type(nameInput.querySelector('input')!, ' New');
			const descInput = wrapper.getByTestId('project-settings-description-input');
			await userEvent.type(descInput.querySelector('textarea')!, 'New description');

			// Save
			await userEvent.click(getSaveButton());
			await nextTick();

			expect(projectsStore.updateProject).toHaveBeenCalled();
			const lastCall = projectsStore.updateProject.mock.calls.pop();
			const [id, payload] = lastCall as unknown as [string, Record<string, unknown>];
			expect(id).toBe('123');
			expect(payload).toEqual(
				expect.objectContaining({ name: expect.any(String), description: expect.any(String) }),
			);
			expect(payload).not.toHaveProperty('relations');
			expect(payload).not.toHaveProperty('icon');
			expect(mockShowMessage).toHaveBeenCalled();
		});

		it('clears search when member count drops below threshold', async () => {
			const removeSpy = vi.spyOn(projectsStore, 'removeMember').mockResolvedValue(undefined);

			// Start with 10+ members
			const mockProjectWith10Members: Project = {
				...projectsStore.currentProject!,
				relations: Array.from({ length: 10 }, (_, i) => ({
					id: String(i + 1),
					firstName: `User${i + 1}`,
					lastName: 'Test',
					email: `user${i + 1}@example.com`,
					role: 'project:editor',
				})),
			};
			projectsStore.currentProject = mockProjectWith10Members;

			const wrapper = renderComponent();
			await nextTick();

			// Search input should be visible
			const searchContainer = wrapper.getByTestId('project-members-search');
			const searchInput = searchContainer.querySelector('input')!;

			// Type search term and verify it filters
			await userEvent.type(searchInput, 'User1');
			await nextTick();
			expect(searchInput.value).toBe('User1');

			// Remove member via inline action to drop below threshold
			emitters.projectMembersTable.emit('action', { action: 'remove', userId: '10' });
			await nextTick();

			// Search input should be hidden and search cleared
			expect(wrapper.queryByTestId('project-members-search')).toBeNull();
			// Members table should show all 9 members (not filtered by "User1")
			expect(wrapper.getByTestId('members-count').textContent).toBe('9');
			expect(removeSpy).toHaveBeenCalledWith('123', '10');
		});
	});

	describe('User search for member invitation', () => {
		beforeEach(() => {
			openPage('members');
		});

		it.each(['keyboard', 'mouse'])(
			'adds consecutive members after a %s selection without clicking the input again',
			async (selectionMethod) => {
				const { N8nUserSelect } =
					await vi.importActual<typeof import('@n8n/design-system')>('@n8n/design-system');
				const user = userEvent.setup();
				const bob = createUser({
					id: '3',
					firstName: 'Bob',
					lastName: 'Smith',
					email: 'bob@example.com',
				});
				usersStore.allUsers = [...usersStore.allUsers, bob];
				usersStore.usersById = { ...usersStore.usersById, [bob.id]: bob };
				projectsStore.addMember.mockResolvedValue(undefined);
				const { getByTestId, findByRole, queryByRole } = renderComponent({
					global: { stubs: { N8nUserSelectStub: N8nUserSelect } },
				});
				const input = within(getByTestId('project-members-select')).getByRole('combobox');

				await user.click(input);
				await user.keyboard('jane');
				await waitFor(() =>
					expect(usersStore.fetchUsers).toHaveBeenLastCalledWith({
						take: 50,
						filter: { fullText: 'jane' },
					}),
				);
				const janeOption = await findByRole('option', { name: /Jane Roe/ });
				if (selectionMethod === 'mouse') {
					await user.click(janeOption);
				} else {
					await user.hover(janeOption);
					await user.keyboard('{Enter}');
				}
				await waitFor(() => expect(getByTestId('members-count')).toHaveTextContent('2'));
				expect(projectsStore.addMember).toHaveBeenNthCalledWith(1, '123', {
					userId: '2',
					role: 'project:admin',
				});
				expect(input).toHaveValue('');
				expect(input).toHaveFocus();
				expect(queryByRole('option', { name: /Jane Roe/ })).not.toBeInTheDocument();

				await user.keyboard('bob');
				expect(input).toHaveValue('bob');
				await waitFor(() =>
					expect(usersStore.fetchUsers).toHaveBeenLastCalledWith({
						take: 50,
						filter: { fullText: 'bob' },
					}),
				);
				await user.click(await findByRole('option', { name: /Bob Smith/ }));
				await waitFor(() => expect(getByTestId('members-count')).toHaveTextContent('3'));
				expect(projectsStore.addMember).toHaveBeenNthCalledWith(2, '123', {
					userId: '3',
					role: 'project:admin',
				});
				expect(projectsStore.addMember).toHaveBeenCalledTimes(2);
				expect(mockShowError).not.toHaveBeenCalled();

				await user.click(document.body);
				await user.click(input);
				expect(await findByRole('listbox')).toBeVisible();
			},
		);

		it('preloads all users without projectId filter on mount when user has project:manageMembers scope', async () => {
			renderComponent();
			await nextTick();

			expect(usersStore.fetchUsers).toHaveBeenCalledWith({ take: 50, filter: {} });
		});

		it('preloads all users when the role has project:manageMembers but not project:update', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'project:manageMembers'],
			};

			renderComponent();
			await nextTick();

			expect(usersStore.fetchUsers).toHaveBeenCalledWith({ take: 50, filter: {} });
		});

		it('ignores the results of an older search that resolves after a newer one', async () => {
			const alice = createUser({ id: 'a', firstName: 'Alice', lastName: 'Old' });
			const bob = createUser({ id: 'b', firstName: 'Bob', lastName: 'New' });
			const resolvers: Array<() => void> = [];
			vi.mocked(usersStore.fetchUsers).mockImplementation(
				async () => await new Promise<void>((resolve) => resolvers.push(resolve)),
			);

			const { getByTestId } = renderComponent();
			await vi.waitFor(() => expect(resolvers).toHaveLength(1));
			usersStore.allUsers = [alice, bob];
			resolvers[0]();

			const queryInput = getInput(getByTestId('project-members-select'));
			const search = async (query: string, expectedCalls: number) => {
				queryInput.value = query;
				queryInput.dispatchEvent(new Event('input'));
				await vi.waitFor(() => expect(resolvers).toHaveLength(expectedCalls));
			};
			await search('alice', 2);
			await search('bob', 3);

			resolvers[2]();
			await vi.waitFor(() =>
				expect(getByTestId('project-members-select').dataset.userIds).toBe('b'),
			);
			resolvers[1]();
			await new Promise((resolve) => setTimeout(resolve, 0));

			expect(getByTestId('project-members-select').dataset.userIds).toBe('b');
		});

		it('keeps loading until the latest of two identical searches resolves', async () => {
			const resolvers: Array<() => void> = [];
			vi.mocked(usersStore.fetchUsers).mockImplementation(
				async () => await new Promise<void>((resolve) => resolvers.push(resolve)),
			);

			const { getByTestId } = renderComponent();
			await vi.waitFor(() => expect(resolvers).toHaveLength(1));
			resolvers[0]();

			const select = getByTestId('project-members-select');
			const queryInput = getInput(select);
			for (const expectedCalls of [2, 3]) {
				queryInput.value = 'bob';
				queryInput.dispatchEvent(new Event('input'));
				await vi.waitFor(() => expect(resolvers).toHaveLength(expectedCalls));
			}

			resolvers[1]();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(select.dataset.loading).toBe('true');

			resolvers[2]();
			await vi.waitFor(() => expect(select.dataset.loading).toBe('false'));
		});

		it('skips user preloading on mount when user cannot manage members', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read'],
			};

			renderComponent();
			await nextTick();

			expect(usersStore.fetchUsers).not.toHaveBeenCalled();
		});

		it('skips user preloading when the role has project:update but not project:manageMembers', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'project:update'],
			};

			renderComponent();
			await nextTick();

			expect(usersStore.fetchUsers).not.toHaveBeenCalled();
		});
	});

	describe('Icon updates', () => {
		it('updates project icon and shows success toast', async () => {
			const updateSpy = vi.spyOn(projectsStore, 'updateProject').mockResolvedValue(undefined);
			renderComponent();
			await nextTick();
			emitters.n8nIconPicker.emit('update:model-value', { type: 'icon', value: 'zap' });
			await nextTick();
			expect(updateSpy).toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
		});
	});

	describe('Unsaved changes', () => {
		// The icon saves on change, but name and description need "Save".
		// Leaving the page must not silently drop the typed name and description.
		const editNameDescriptionAndIcon = async (getByTestId: (id: string) => HTMLElement) => {
			projectsStore.updateProject.mockResolvedValue(undefined);
			await userEvent.type(getInput(getByTestId('project-settings-name-input')), ' Renamed');
			await userEvent.type(
				getTextarea(getByTestId('project-settings-description-input')),
				'Typed description',
			);
			emitters.n8nIconPicker.emit('update:model-value', { type: 'icon', value: 'zap' });
			await nextTick();

			// The icon is persisted on its own, the name and description are still pending
			expect(projectsStore.updateProject).toHaveBeenCalledTimes(1);
			expect(projectsStore.updateProject).toHaveBeenCalledWith('123', {
				icon: { type: 'icon', value: 'zap' },
			});
			expect(getSaveButton()).toBeEnabled();
		};

		const leave = async (response?: string) => {
			mockConfirm.mockResolvedValue(response);
			const next = vi.fn();
			await routeLeaveGuard?.({ name: VIEWS.HOMEPAGE }, { name: VIEWS.PROJECT_SETTINGS }, next);
			return next;
		};

		it('blocks navigation when the user closes the dialog', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();
			await editNameDescriptionAndIcon(getByTestId);

			const next = await leave(MODAL_CLOSE);

			expect(mockConfirm).toHaveBeenCalledTimes(1);
			expect(next).toHaveBeenCalledExactlyOnceWith(false);
		});

		it('discards the changes and leaves when the user does not save', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();
			await editNameDescriptionAndIcon(getByTestId);

			const next = await leave(MODAL_CANCEL);

			expect(next).toHaveBeenCalledExactlyOnceWith();
			expect(projectsStore.updateProject).toHaveBeenCalledTimes(1);
			expect(getInput(getByTestId('project-settings-name-input'))).toHaveValue('Test Project');
			expect(getTextarea(getByTestId('project-settings-description-input'))).toHaveValue('');
		});

		it('saves and then leaves when the user confirms', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();
			await editNameDescriptionAndIcon(getByTestId);

			const next = await leave(MODAL_CONFIRM);

			expect(projectsStore.updateProject).toHaveBeenCalledTimes(2);
			expect(projectsStore.updateProject).toHaveBeenLastCalledWith(
				'123',
				expect.objectContaining({
					name: 'Test Project Renamed',
					description: 'Typed description',
				}),
			);
			expect(next).toHaveBeenCalledExactlyOnceWith(true);
		});

		it('stays on the page when saving fails', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();
			await editNameDescriptionAndIcon(getByTestId);

			const error = new Error('Save failed');
			projectsStore.updateProject.mockRejectedValue(error);
			const next = await leave(MODAL_CONFIRM);

			expect(mockShowError).toHaveBeenCalledWith(error, expect.any(String));
			expect(next).toHaveBeenCalledExactlyOnceWith(false);
			expect(getSaveButton()).toBeEnabled();
		});

		it('does not ask when there are no unsaved changes', async () => {
			renderComponent();
			await nextTick();

			const next = await leave();

			expect(mockConfirm).not.toHaveBeenCalled();
			expect(next).toHaveBeenCalledExactlyOnceWith();
		});

		it('warns before the browser tab closes when name and description are not saved', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();
			await editNameDescriptionAndIcon(getByTestId);

			const event = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(event);

			expect(event.defaultPrevented).toBe(true);
		});
	});

	describe('Lifecycle', () => {
		it('reacts to project change and keeps inputs bound', async () => {
			const { getByTestId } = renderComponent();
			const nameInput = getByTestId('project-settings-name-input');
			const descInput = getByTestId('project-settings-description-input');
			const actualName = getInput(nameInput);
			const actualDesc = descInput.querySelector('textarea')!;
			expect(actualName.value).toBe('Test Project');
			expect(actualDesc.value).toBe('');
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				name: 'Updated Project',
				description: 'Updated description',
			};
			await nextTick();
			expect(nameInput).toBeInTheDocument();
			expect(descInput).toBeInTheDocument();
			expect(actualName.value).toBe('Updated Project');
			expect(actualDesc.value).toBe('Updated description');

			// The members page of the same project stays usable
			openPage('members');
			await nextTick();
			expect(getByTestId('project-members-select')).toBeInTheDocument();
		});
	});

	describe('Custom span attributes', () => {
		beforeEach(() => {
			settingsStore.isOtelCustomSpanAttributesEnabled = true;
			projectsStore.updateProject.mockResolvedValue(undefined);
			openPage('span-attributes');
		});

		it('should not render telemetry tags section when OTel is disabled', () => {
			settingsStore.isOtelCustomSpanAttributesEnabled = false;
			const { getByTestId, queryByTestId } = renderComponent();
			expect(queryByTestId('project-telemetry-tag-add')).not.toBeInTheDocument();
			// The page is unavailable, so the first page is shown instead
			expect(getByTestId('project-settings-page-header')).toHaveTextContent('General');
		});

		it('should render telemetry tags section when OTel is enabled', () => {
			const { getByTestId } = renderComponent();
			expect(getByTestId('project-settings-page-header')).toHaveTextContent(
				'Custom span attributes',
			);
			expect(getByTestId('project-telemetry-tag-add')).toBeInTheDocument();
		});

		it('should have no tags by default', async () => {
			const { queryAllByTestId } = renderComponent();
			expect(queryAllByTestId('project-telemetry-tag-key')).toHaveLength(0);
		});

		it('should add a new attribute row when clicking Add attribute', async () => {
			const { getByTestId, getAllByTestId } = renderComponent();
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();
			expect(getAllByTestId('project-telemetry-tag-key')).toHaveLength(1);
		});

		it('should remove a tag row when clicking Remove', async () => {
			const { getByTestId, queryAllByTestId } = renderComponent();
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();
			await userEvent.click(getByTestId('project-telemetry-tag-remove'));
			await nextTick();
			expect(queryAllByTestId('project-telemetry-tag-key')).toHaveLength(0);
		});

		it('should show empty key error after blur', async () => {
			const { getByTestId, queryByTestId } = renderComponent();
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();

			expect(queryByTestId('project-telemetry-tag-key-error')).not.toBeInTheDocument();

			const keyInput = getByTestId('project-telemetry-tag-key').querySelector('input')!;
			await userEvent.click(keyInput); // focus
			await userEvent.tab(); // moves focus away, triggering blur
			await nextTick();

			expect(getByTestId('project-telemetry-tag-key-error')).toBeInTheDocument();
			expect(getByTestId('project-telemetry-tag-key-error').textContent).toContain(
				'Key must not be empty',
			);
		});

		it('should hide key error after clicking Cancel', async () => {
			const { getByTestId, queryByTestId } = renderComponent();
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();

			const keyInput = getByTestId('project-telemetry-tag-key').querySelector('input')!;
			await userEvent.click(keyInput);
			await userEvent.tab();
			await nextTick();

			expect(getByTestId('project-telemetry-tag-key-error')).toBeInTheDocument();

			await userEvent.click(getDiscardButton());
			await nextTick();

			expect(queryByTestId('project-telemetry-tag-key-error')).not.toBeInTheDocument();
		});

		it('should show duplicate key error after blur', async () => {
			const { getByTestId, getAllByTestId } = renderComponent();

			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();

			const [firstKeyWrapper, secondKeyWrapper] = getAllByTestId('project-telemetry-tag-key');

			await userEvent.type(firstKeyWrapper.querySelector('input')!, 'env');
			await userEvent.tab();
			await userEvent.type(secondKeyWrapper.querySelector('input')!, 'env');
			await userEvent.tab();
			await nextTick();

			const errors = getAllByTestId('project-telemetry-tag-key-error');
			expect(errors[0].textContent).toContain('Duplicate keys are not allowed');
		});

		it('should disable Save button when a tag has an empty key', async () => {
			const { getByTestId } = renderComponent();
			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();

			expect(getSaveButton()).toBeDisabled();
		});

		it('should not include customTelemetryTags in payload when OTel is disabled', async () => {
			settingsStore.isOtelCustomSpanAttributesEnabled = false;
			openPage('general');
			const updateSpy = vi.spyOn(projectsStore, 'updateProject').mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();

			const nameInput = getByTestId('project-settings-name-input');
			await userEvent.type(getInput(nameInput), ' Updated');
			await userEvent.click(getSaveButton());
			await nextTick();

			expect(updateSpy).toHaveBeenCalledWith(
				'123',
				expect.not.objectContaining({ customTelemetryTags: expect.anything() }),
			);
		});

		it('should load existing tags from currentProject on mount and not show errors before blur', async () => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				customTelemetryTags: [{ key: 'env', value: 'prod' }],
			};
			const { getAllByTestId, queryAllByTestId } = renderComponent();
			await nextTick();

			expect(getAllByTestId('project-telemetry-tag-key')).toHaveLength(1);
			expect(queryAllByTestId('project-telemetry-tag-key-error')).toHaveLength(0);
		});

		it('should submit with customTelemetryTags when tags are valid', async () => {
			const updateSpy = vi.spyOn(projectsStore, 'updateProject').mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();

			await userEvent.click(getByTestId('project-telemetry-tag-add'));
			await nextTick();

			const keyInput = getByTestId('project-telemetry-tag-key').querySelector('input')!;
			const valueInput = getByTestId('project-telemetry-tag-value').querySelector('input')!;
			await userEvent.type(keyInput, 'env');
			await userEvent.type(valueInput, 'production');
			await nextTick();

			await userEvent.click(getSaveButton());
			await nextTick();

			expect(updateSpy).toHaveBeenCalledWith(
				'123',
				expect.objectContaining({
					customTelemetryTags: [{ key: 'env', value: 'production' }],
				}),
			);
		});
	});

	describe('Require approval', () => {
		const setWorkflowReviewsPolicy = (policy: { enabled: boolean; alwaysRequired?: boolean }) => {
			settingsStore.settings = {
				...settingsStore.settings,
				enterprise: {
					...settingsStore.settings.enterprise,
					[EnterpriseEditionFeature.WorkflowReviews]: true,
				},
				workflowReviews: policy,
			} as FrontendSettings;
		};

		beforeEach(() => {
			setWorkflowReviewsPolicy({ enabled: true, alwaysRequired: false });
			projectsStore.currentProjectWorkflowReviewSettings = {
				requiredByProject: false,
				requiredByInstance: false,
			};
			projectsStore.fetchProjectWorkflowReviewSettings.mockResolvedValue(undefined);
			projectsStore.updateProject.mockResolvedValue(undefined);
			projectsStore.updateCurrentProjectWorkflowReviewSettings.mockResolvedValue(undefined);
			openPage('reviews');
		});

		it('shows Require approval and saves a changed value', async () => {
			const { getByTestId, findByRole } = renderComponent();
			await nextTick();

			expect(getByTestId('project-settings-page-header')).toHaveTextContent('Reviews');
			const requireApproval = getByTestId('project-settings-require-approval-select');
			expect(requireApproval).toHaveTextContent('Set per workflow');
			expect(querySaveButton()).not.toBeInTheDocument();

			await userEvent.click(requireApproval);
			await userEvent.click(await findByRole('option', { name: 'Always required' }));
			await userEvent.click(getSaveButton());

			expect(projectsStore.updateCurrentProjectWorkflowReviewSettings).toHaveBeenCalledWith('123', {
				requiredByProject: true,
			});
		});

		it.each([
			['the project requires approval', { requiredByProject: true, requiredByInstance: false }],
			[
				'the instance requires approval for the project',
				{ requiredByProject: false, requiredByInstance: true },
			],
		])('sends no workflow review setting on a name-only save when %s', async (_case, settings) => {
			projectsStore.currentProjectWorkflowReviewSettings = settings;
			openPage('general');
			const { getByTestId } = renderComponent();
			await nextTick();

			await userEvent.type(getInput(getByTestId('project-settings-name-input')), ' Renamed');
			await userEvent.click(getSaveButton());

			expect(projectsStore.updateProject).toHaveBeenCalled();
			expect(projectsStore.updateCurrentProjectWorkflowReviewSettings).not.toHaveBeenCalled();
		});

		it('hides Require approval and saves no value when its load fails', async () => {
			projectsStore.currentProjectWorkflowReviewSettings = null;
			projectsStore.fetchProjectWorkflowReviewSettings.mockRejectedValue(new Error('network down'));
			const { getByTestId, queryByTestId } = renderComponent();
			await vi.waitFor(() =>
				expect(projectsStore.fetchProjectWorkflowReviewSettings).toHaveBeenCalledWith('123'),
			);
			await nextTick();

			expect(queryByTestId('project-settings-require-approval-select')).not.toBeInTheDocument();
			// Without its setting, the Reviews page is not listed, so the URL falls back to General.
			expect(getByTestId('project-settings-page-header')).toHaveTextContent('General');

			openPage('general');
			await nextTick();
			await userEvent.type(getInput(getByTestId('project-settings-name-input')), ' Renamed');
			await userEvent.click(getSaveButton());

			expect(projectsStore.updateProject).toHaveBeenCalled();
			expect(projectsStore.updateCurrentProjectWorkflowReviewSettings).not.toHaveBeenCalled();
		});

		it('shows the loaded Require approval value', async () => {
			projectsStore.currentProjectWorkflowReviewSettings = null;
			projectsStore.fetchProjectWorkflowReviewSettings.mockImplementation(async () => {
				projectsStore.currentProjectWorkflowReviewSettings = {
					requiredByProject: true,
					requiredByInstance: false,
				};
			});
			const { getByTestId } = renderComponent();

			await vi.waitFor(() =>
				expect(getByTestId('project-settings-require-approval-select')).toHaveTextContent(
					'Always required',
				),
			);
		});

		it.each([
			[
				'without project:update',
				() => {
					projectsStore.currentProject = {
						...projectsStore.currentProject!,
						scopes: ['project:read'],
					};
				},
			],
			['when workflow reviews are off', () => setWorkflowReviewsPolicy({ enabled: false })],
			[
				'in a personal space',
				() => {
					projectsStore.currentProject = {
						...projectsStore.currentProject!,
						type: ProjectTypes.Personal,
					};
				},
			],
		])('hides Require approval %s', async (_case, arrange) => {
			arrange();
			const { queryByTestId } = renderComponent();
			await nextTick();

			expect(queryByTestId('project-settings-require-approval-select')).not.toBeInTheDocument();
		});

		it.each([
			['always', () => setWorkflowReviewsPolicy({ enabled: true, alwaysRequired: true })],
			[
				'for this project',
				() => {
					projectsStore.currentProjectWorkflowReviewSettings = {
						requiredByProject: false,
						requiredByInstance: true,
					};
				},
			],
		])(
			'shows Require approval on and locked when the instance requires approval %s',
			async (_case, arrange) => {
				arrange();
				const { getByTestId, findAllByText } = renderComponent();
				await nextTick();

				const requireApproval = getByTestId('project-settings-require-approval-select');
				expect(requireApproval).toHaveTextContent('Always required');
				expect(requireApproval).toHaveAttribute('data-disabled');

				await userEvent.hover(requireApproval.parentElement!);
				expect(await findAllByText('This policy is set by your instance admin.')).not.toHaveLength(
					0,
				);
			},
		);
	});

	describe('Worker pools', () => {
		beforeEach(() => {
			settingsStore.settings = {
				...settingsStore.settings,
				workerPools: { enabled: true },
			} as FrontendSettings;
		});

		const deferPoolSettingsFetches = (count: number) => {
			const fetches = Array.from({ length: count }, () => createDeferredPromise());
			for (const fetch of fetches) {
				projectsStore.fetchProjectPoolSettings.mockImplementationOnce(async () => {
					await fetch.promise;
					projectsStore.currentProjectPoolSettings = {
						defaultPool: 'pool-a',
						availablePools: ['pool-a', 'pool-b'],
					};
				});
			}
			return fetches;
		};

		const waitForPoolFetches = async (count: number) =>
			await vi.waitFor(() =>
				expect(projectsStore.fetchProjectPoolSettings).toHaveBeenCalledTimes(count),
			);

		const getPoolSelect = (container: HTMLElement = document.body) =>
			within(container).getByTestId('project-settings-worker-pool-select');

		const switchToProject = async (projectId: string, fetchCount: number) => {
			projectsStore.currentProject = { ...projectsStore.currentProject!, id: projectId };
			projectsStore.currentProjectId = projectId;
			await waitForPoolFetches(fetchCount);
		};

		it('locks the pool selector until the pool settings load', async () => {
			const [fetch] = deferPoolSettingsFetches(1);
			openPage('worker-pool');
			renderComponent();
			await waitForPoolFetches(1);

			expect(getPoolSelect()).toHaveAttribute('data-disabled');

			fetch.resolve();

			await vi.waitFor(() => expect(getPoolSelect()).not.toHaveAttribute('data-disabled'));
			expect(getPoolSelect()).toHaveTextContent('pool-a');
		});

		it('keeps the pool selector locked when an older fetch for the same project settles', async () => {
			const fetches = deferPoolSettingsFetches(3);
			openPage('worker-pool');
			renderComponent();
			await waitForPoolFetches(1);
			await switchToProject('456', 2);
			await switchToProject('123', 3);

			fetches[0].resolve();
			await waitAllPromises();

			expect(getPoolSelect()).toHaveAttribute('data-disabled');

			fetches[2].resolve();

			await vi.waitFor(() => expect(getPoolSelect()).not.toHaveAttribute('data-disabled'));
		});

		it('keeps a pool selection when a fetch for the previous project settles', async () => {
			const fetches = deferPoolSettingsFetches(2);
			openPage('worker-pool');
			renderComponent();
			await waitForPoolFetches(1);
			await switchToProject('456', 2);

			fetches[1].resolve();
			await vi.waitFor(() => expect(getPoolSelect()).not.toHaveAttribute('data-disabled'));
			await userEvent.click(getPoolSelect());
			await userEvent.click(await screen.findByRole('option', { name: 'pool-b' }));
			await vi.waitFor(() => expect(getPoolSelect()).toHaveTextContent('pool-b'));

			fetches[0].resolve();
			await waitAllPromises();

			expect(getPoolSelect()).toHaveTextContent('pool-b');
		});

		it('unlocks the pool selector when the pool settings fetch fails', async () => {
			projectsStore.fetchProjectPoolSettings.mockRejectedValueOnce(new Error('network down'));
			openPage('worker-pool');
			renderComponent();
			await waitForPoolFetches(1);

			await vi.waitFor(() => expect(getPoolSelect()).not.toHaveAttribute('data-disabled'));
		});

		it('saves no pool while the pool settings load', async () => {
			// The store still holds the pool settings of the project opened before.
			projectsStore.currentProjectPoolSettings = {
				defaultPool: 'pool-a',
				availablePools: ['pool-a'],
			};
			const fetch = createDeferredPromise();
			projectsStore.fetchProjectPoolSettings.mockImplementationOnce(async () => {
				projectsStore.currentProjectPoolSettings = null;
				await fetch.promise;
			});
			const { getByTestId } = renderComponent();
			await waitForPoolFetches(1);

			await userEvent.type(getInput(getByTestId('project-settings-name-input')), ' Renamed');
			await userEvent.click(getSaveButton());

			await vi.waitFor(() =>
				expect(projectsStore.updateProject).toHaveBeenCalledWith(
					'123',
					expect.objectContaining({ name: 'Test Project Renamed' }),
				),
			);
			expect(projectsStore.updateCurrentProjectPoolSettings).not.toHaveBeenCalled();
		});
	});

	describe('External secrets permission (no project:update)', () => {
		beforeEach(() => {
			projectsStore.currentProject = {
				...projectsStore.currentProject!,
				scopes: ['project:read', 'externalSecretsProvider:read', 'externalSecretsProvider:list'],
			};
			settingsStore.moduleSettings = {
				'external-secrets': {
					multipleConnections: false,
					forProjects: true,
					roleBasedAccess: false,
				},
			};
			const rbacStore = mockedStore(useRBACStore);
			rbacStore.hasScope.mockReturnValue(false);
			projectsStore.getProjectSecretProviders.mockResolvedValue([]);
		});

		it('hides name, description, members, and danger zone sections', async () => {
			const { queryByTestId } = renderComponent();
			await nextTick();

			expect(queryByTestId('project-settings-name-input')).not.toBeInTheDocument();
			expect(queryByTestId('project-settings-description-input')).not.toBeInTheDocument();
			expect(queryByTestId('project-members-select')).not.toBeInTheDocument();
			expect(queryByTestId('project-settings-delete-button')).not.toBeInTheDocument();
		});

		it('keeps the save bar hidden', async () => {
			renderComponent();
			await nextTick();

			expect(querySaveButton()).not.toBeInTheDocument();
		});

		it('renders the external secrets section', async () => {
			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('project-settings-page-header')).toHaveTextContent(
				'External secret vaults',
			);
			expect(getByTestId('external-secrets-section')).toBeInTheDocument();
		});
	});
	describe('member order and pagination', () => {
		beforeEach(() => {
			openPage('members');
		});

		const member = (id: string, firstName: string | null, lastName: string | null) => ({
			id,
			firstName,
			lastName,
			email: `${id}@example.com`,
			role: 'project:editor',
		});
		const currentUserRelation = member('current-user', 'Current', 'User');
		const others = (count: number) =>
			Array.from({ length: count }, (_, i) =>
				member(`user-${String(i).padStart(2, '0')}`, `User${String(i).padStart(2, '0')}`, 'Test'),
			);

		const setProject = (relations: Project['relations'], creatorId: string | null) => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				relations,
				creatorId,
			};
		};

		it('lists the creator first, then the current user, then the rest by name', async () => {
			setProject(
				[
					member('zoe', 'Zoe', 'Zed'),
					currentUserRelation,
					member('pending', null, null),
					member('creator', 'Yuri', 'Creator'),
					member('adam', 'Adam', 'Able'),
				],
				'creator',
			);

			const { getByTestId } = renderComponent();
			await nextTick();

			// The pending user has no name, so their email sorts them.
			expect(getByTestId('members-ids').textContent).toBe('creator,current-user,adam,pending,zoe');
		});

		it('sorts names without regard to case or accents', async () => {
			setProject(
				[
					member('zoe', 'Zoe', 'Zed'),
					member('emile', 'émile', 'Dupont'),
					member('bea', 'bea', 'Brown'),
				],
				null,
			);

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-ids').textContent).toBe('bea,emile,zoe');
		});

		it('pins only the current user when the project has no creator', async () => {
			setProject(
				[member('zoe', 'Zoe', 'Zed'), member('adam', 'Adam', 'Able'), currentUserRelation],
				null,
			);

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-ids').textContent).toBe('current-user,adam,zoe');
		});

		it('shows 10 members for each page', async () => {
			setProject([currentUserRelation, ...others(11)], null);

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('10');
			expect(getByTestId('members-total').textContent).toBe('12');

			emitters.projectMembersTable.emit('update:options', {
				page: 1,
				itemsPerPage: 10,
				sortBy: [],
			});
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('2');
			expect(getByTestId('members-ids').textContent).toBe('user-09,user-10');
		});

		it('keeps the pinned order while searching and resets to the first page', async () => {
			setProject(
				[
					...others(10),
					member('creator', 'Zed', 'Creator'),
					currentUserRelation,
					member('bob', 'Bob', 'Smith'),
				],
				'creator',
			);

			const { getByTestId } = renderComponent();
			await nextTick();

			emitters.projectMembersTable.emit('update:options', {
				page: 1,
				itemsPerPage: 10,
				sortBy: [],
			});
			await nextTick();
			expect(getByTestId('members-page').textContent).toBe('1');

			// Bob is the only member without an "r" in the name or email.
			await userEvent.type(getInput(getByTestId('project-members-search')), 'r');

			await vi.waitFor(() => expect(getByTestId('members-page').textContent).toBe('0'));
			expect(getByTestId('members-total').textContent).toBe('12');
			expect(getByTestId('members-ids').textContent?.split(',').slice(0, 2)).toEqual([
				'creator',
				'current-user',
			]);
		});

		it('steps back one page when a removal empties the last page', async () => {
			vi.spyOn(projectsStore, 'removeMember').mockResolvedValue(undefined);
			setProject([currentUserRelation, ...others(10)], null);

			const { getByTestId } = renderComponent();
			await nextTick();

			emitters.projectMembersTable.emit('update:options', {
				page: 1,
				itemsPerPage: 10,
				sortBy: [],
			});
			await nextTick();
			expect(getByTestId('members-ids').textContent).toBe('user-09');

			emitters.projectMembersTable.emit('action', { action: 'remove', userId: 'user-09' });
			await nextTick();

			expect(getByTestId('members-page').textContent).toBe('0');
			expect(getByTestId('members-count').textContent).toBe('10');
		});
	});
	describe('members with access from a global role', () => {
		beforeEach(() => {
			openPage('members');
		});

		const ownerImplicitMember = {
			id: 'owner-1',
			email: 'olive@example.com',
			firstName: 'Olive',
			lastName: 'Owner',
			globalRole: { slug: 'global:owner', displayName: 'Owner' },
		};

		it('adds implicit members to the table alongside the real relations', async () => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				implicitMembers: [ownerImplicitMember],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('2');
		});

		it('shows one row for a user who is both a relation and an implicit member', async () => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				implicitMembers: [
					{
						id: '1',
						email: 'john@example.com',
						firstName: 'John',
						lastName: 'Doe',
						globalRole: { slug: 'global:admin', displayName: 'Admin' },
					},
				],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('1');
		});

		it('renders the table for a project whose only members are implicit', async () => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				relations: [],
				implicitMembers: [ownerImplicitMember],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('1');
		});

		it('leaves implicit members out of the add-member dropdown', async () => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				implicitMembers: [
					{
						id: '2',
						email: 'jane@example.com',
						firstName: 'Jane',
						lastName: 'Roe',
						globalRole: { slug: 'global:admin', displayName: 'Admin' },
					},
				],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			// Jane already has access, and the merged row offers no way to undo an add.
			expect(getByTestId('project-members-select').getAttribute('data-user-ids')).toBe(
				'current-user',
			);
		});

		it('ignores a remove action for a member who has no relation', async () => {
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				implicitMembers: [ownerImplicitMember],
			};
			const removeSpy = vi.spyOn(projectsStore, 'removeMember').mockResolvedValue(undefined);

			const { getByTestId } = renderComponent();
			await nextTick();

			emitters.projectMembersTable.emit('action', {
				action: 'remove',
				userId: ownerImplicitMember.id,
			});
			await nextTick();

			expect(removeSpy).not.toHaveBeenCalled();
			expect(getByTestId('members-count').textContent).toBe('2');
		});

		it('counts implicit members towards the search threshold and filters them', async () => {
			const relations = Array.from({ length: 9 }, (_, i) => ({
				id: `relation-${i}`,
				firstName: `Member${i}`,
				lastName: 'Relation',
				email: `member${i}@example.com`,
				role: 'project:editor',
			}));
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				relations,
				implicitMembers: [ownerImplicitMember],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('10');

			const search = getByTestId('project-members-search');
			await userEvent.type(getInput(search), 'Olive');
			await nextTick();

			expect(getByTestId('members-count').textContent).toBe('1');
		});
	});
	describe('service accounts', () => {
		const serviceAccount = {
			id: 'sa-1',
			name: 'Deploy bot',
			description: null,
			role: 'global:member',
			clientId: 'client-1',
			disabled: false,
			lastUsedAt: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			createdBy: null,
		};

		/** Turns on the flag and gives the current user the scope to list service accounts. */
		function allowServiceAccounts({ flag = true, scope = true } = {}) {
			settingsStore.isServiceAccountsEnabled = flag;
			const rbacStore = mockedStore(useRBACStore);
			rbacStore.hasScope.mockImplementation(
				(checked) => scope && checked === 'serviceAccount:list',
			);
		}

		beforeEach(() => {
			// The member picker and list are on the members page.
			openPage('members');
			restApi.getServiceAccounts.mockReset();
			restApi.getServiceAccounts.mockResolvedValue({ items: [serviceAccount], count: 1 });
		});

		it('lists people only, with the flag off', async () => {
			allowServiceAccounts({ flag: false });
			const { getByTestId } = renderComponent();
			await nextTick();

			expect(restApi.getServiceAccounts).not.toHaveBeenCalled();
			expect(getByTestId('project-members-select').getAttribute('data-user-ids')).toBe(
				'2,current-user',
			);
		});

		it('lists people only, without the scope to list service accounts', async () => {
			allowServiceAccounts({ scope: false });
			const { getByTestId } = renderComponent();
			await nextTick();

			expect(restApi.getServiceAccounts).not.toHaveBeenCalled();
			expect(getByTestId('project-members-select').getAttribute('data-user-ids')).not.toContain(
				'sa-1',
			);
		});

		it('lists service accounts in the picker, marked as service accounts', async () => {
			allowServiceAccounts();
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('project-members-select').getAttribute('data-user-labels')).toContain(
					'Deploy bot: Service account',
				),
			);
			expect(restApi.getServiceAccounts).toHaveBeenCalledWith(expect.anything(), {
				skip: 0,
				take: 50,
				search: undefined,
			});
		});

		it('still lists people when the service accounts cannot load', async () => {
			allowServiceAccounts();
			restApi.getServiceAccounts.mockRejectedValue(new Error('Not found'));
			const { getByTestId } = renderComponent();

			await waitFor(() => expect(restApi.getServiceAccounts).toHaveBeenCalled());
			await waitFor(() =>
				expect(getByTestId('project-members-select').getAttribute('data-user-ids')).toBe(
					'2,current-user',
				),
			);
			expect(mockShowError).not.toHaveBeenCalled();
		});

		it('shows the search error when the people cannot load', async () => {
			allowServiceAccounts();
			usersStore.fetchUsers.mockRejectedValue(new Error('Server error'));
			renderComponent();

			await waitFor(() =>
				expect(mockShowError).toHaveBeenCalledWith(expect.any(Error), expect.any(String)),
			);
		});

		it('marks a disabled service account as disabled in the picker', async () => {
			allowServiceAccounts();
			restApi.getServiceAccounts.mockResolvedValue({
				items: [
					serviceAccount,
					{ ...serviceAccount, id: 'sa-2', name: 'Legacy sync', disabled: true },
				],
				count: 2,
			});
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('project-members-select').getAttribute('data-user-ids')).toContain(
					'sa-2',
				),
			);
			expect(getByTestId('project-members-select').getAttribute('data-disabled-user-ids')).toBe(
				'sa-2',
			);
		});

		it('searches service accounts with the same query as people', async () => {
			allowServiceAccounts();
			const { getByTestId } = renderComponent();
			await waitFor(() => expect(restApi.getServiceAccounts).toHaveBeenCalledTimes(1));

			await userEvent.type(getByTestId('project-members-select-query'), 'deploy');

			await waitFor(() =>
				expect(restApi.getServiceAccounts).toHaveBeenLastCalledWith(expect.anything(), {
					skip: 0,
					take: 50,
					search: 'deploy',
				}),
			);
		});

		it('adds a service account with a role, and lists it as a service account', async () => {
			allowServiceAccounts();
			projectsStore.addMember.mockResolvedValue(undefined);
			const { getByTestId } = renderComponent();
			await waitFor(() =>
				expect(getByTestId('project-members-select').getAttribute('data-user-ids')).toContain(
					'sa-1',
				),
			);

			emitters.n8nUserSelect.emit('update:model-value', 'sa-1');

			await waitFor(() =>
				expect(projectsStore.addMember).toHaveBeenCalledWith('123', {
					userId: 'sa-1',
					role: 'project:admin',
				}),
			);
			expect(getByTestId('members-labels').textContent).toContain('Deploy bot: Service account');
			expect(getByTestId('project-members-select').getAttribute('data-user-ids')).not.toContain(
				'sa-1',
			);
		});

		it('marks a service account in the member list', async () => {
			allowServiceAccounts({ flag: false });
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				relations: [
					...(projectsStore.currentProject as Project).relations,
					{
						id: 'sa-1',
						firstName: 'Deploy bot',
						lastName: '',
						email: '',
						kind: 'service',
						role: 'project:viewer',
					},
				],
			};

			const { getByTestId } = renderComponent();
			await nextTick();

			expect(getByTestId('members-labels').textContent).toContain('Deploy bot: Service account');
			expect(getByTestId('members-labels').textContent).toContain('John: john@example.com');
		});

		it('changes the role of a service account and removes it', async () => {
			allowServiceAccounts();
			projectsStore.currentProject = {
				...(projectsStore.currentProject as Project),
				relations: [
					...(projectsStore.currentProject as Project).relations,
					{
						id: 'sa-1',
						firstName: 'Deploy bot',
						lastName: '',
						email: '',
						kind: 'service',
						role: 'project:viewer',
					},
				],
			};
			projectsStore.updateMemberRole.mockResolvedValue(undefined);
			projectsStore.removeMember.mockResolvedValue(undefined);
			mockConfirm.mockResolvedValue(MODAL_CONFIRM);
			const { getByTestId } = renderComponent();
			await nextTick();

			emitters.projectMembersTable.emit('update:role', { userId: 'sa-1', role: 'project:editor' });
			await waitFor(() =>
				expect(projectsStore.updateMemberRole).toHaveBeenCalledWith(
					'123',
					'sa-1',
					'project:editor',
				),
			);

			emitters.projectMembersTable.emit('action', { action: 'remove', userId: 'sa-1' });
			await waitFor(() => expect(projectsStore.removeMember).toHaveBeenCalledWith('123', 'sa-1'));
			await waitFor(() => expect(getByTestId('members-ids').textContent).toBe('1'));
		});
	});
});
