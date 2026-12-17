import { createComponentRenderer, mockedStore, type MockedStore } from '@n8n/frontend-test-utils';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor, type RenderResult } from '@testing-library/vue';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useRolesStore } from '@n8n/stores/roles.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import ProjectRoleView from './ProjectRoleView.vue';

const customMcpServersEnabled = vi.fn<() => boolean>();
// The shell provides the flag in `capabilities.manifest.ts`. The tests provide a stub.
beforeEach(() => {
	capabilityRegistry.provide(capabilities.customMcpServersEnabled, customMcpServersEnabled);
});
afterEach(() => {
	capabilityRegistry.clear();
});

// Mock composables
const mockShowError = vi.fn();
const mockShowMessage = vi.fn();
const mockPush = vi.fn();
const mockReplace = vi.fn();
const mockBack = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({
		showError: mockShowError,
		showMessage: mockShowMessage,
	}),
}));

vi.mock('vue-router', async () => {
	const actual = await vi.importActual('vue-router');
	return {
		...actual,
		useRouter: () => ({
			push: mockPush,
			replace: mockReplace,
			back: mockBack,
		}),
		useRoute: () => ({
			name: VIEWS.PROJECT_ROLE_SETTINGS,
			params: {},
			query: {},
		}),
	};
});

// Stub tooltips so each render does not mount ~65 Reka UI tooltip trees that these tests never assert.
const renderComponent = createComponentRenderer(ProjectRoleView, {
	global: {
		stubs: {
			N8nTooltip: { template: '<span><slot /></span>' },
		},
	},
});

const defaultScopes = [
	'project:read',
	'project:list',
	'folder:read',
	'folder:list',
	'workflow:read',
	'workflow:list',
	'credential:read',
	'credential:list',
];

// Mock role data
const mockExistingRole = {
	displayName: 'Test Role',
	slug: 'test-role',
	description: 'A test role for testing',
	scopes: ['workflow:read', 'workflow:create', 'credential:read'],
	licensed: true,
	systemRole: false,
	roleType: 'project' as const,
};

const mockSystemRoles = [
	{
		displayName: 'Project Admin',
		slug: 'project:admin',
		description: 'Admin role',
		scopes: ['project:read', 'project:update', 'project:delete'],
		licensed: true,
		systemRole: true,
		roleType: 'project' as const,
	},
	{
		displayName: 'Project Editor',
		slug: 'project:editor',
		description: 'Editor role',
		scopes: ['workflow:read', 'workflow:create', 'workflow:update'],
		licensed: true,
		systemRole: true,
		roleType: 'project' as const,
	},
	{
		displayName: 'Project Viewer',
		slug: 'project:viewer',
		description: 'Viewer role',
		scopes: [...defaultScopes],
		licensed: true,
		systemRole: true,
		roleType: 'project' as const,
	},
];

let rolesStore: MockedStore<typeof useRolesStore>;
let settingsStore: MockedStore<typeof useSettingsStore>;

// Test utilities
const getFormElements = (container: Element) => ({
	nameInput: container.querySelector('input[maxlength="100"]') as HTMLInputElement,
	descriptionInput: container.querySelector('textarea[maxlength="500"]') as HTMLTextAreaElement,
});

const waitForFormPopulation = async (container: Element, expectedName: string) =>
	await waitFor(() => {
		const { nameInput } = getFormElements(container);
		expect(nameInput?.value).toBe(expectedName);
	});

const fillForm = async (container: Element, name: string, description = '') => {
	const { nameInput, descriptionInput } = getFormElements(container);
	if (nameInput) {
		await fireEvent.update(nameInput, name);
	}
	if (description && descriptionInput) {
		await fireEvent.update(descriptionInput, description);
	}
};

const waitForEditButtonsToBe = async (
	getByRole: RenderResult['getByRole'],
	state: 'enabled' | 'disabled',
) =>
	await waitFor(() => {
		const discardButton = getByRole('button', { name: 'Discard changes' });
		const saveButton = getByRole('button', { name: 'Save' });

		if (state === 'disabled') {
			expect(saveButton).toBeDisabled();
			expect(discardButton).toBeDisabled();
		} else {
			expect(saveButton).not.toBeDisabled();
			expect(discardButton).not.toBeDisabled();
		}
	});

const setupEditingRoleComponent = async () => {
	rolesStore.fetchRoleBySlug.mockResolvedValueOnce(mockExistingRole);
	rolesStore.roles.project = [mockExistingRole];
	const component = renderComponent({ props: { roleSlug: 'test-role' } });
	// Wait until the role fetch settles (`Save` appears only once `isLoading` is false)
	// so subsequent form edits do not race with `useAsyncState` overwriting `form`.
	await waitFor(() => expect(component.getByRole('button', { name: 'Save' })).toBeInTheDocument());
	return component;
};

describe('ProjectRoleView', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		createTestingPinia();
		rolesStore = mockedStore(useRolesStore);
		settingsStore = mockedStore(useSettingsStore);

		rolesStore.fetchRoles.mockResolvedValue();

		// Mock store properties
		rolesStore.processedProjectRoles = mockSystemRoles;
	});

	describe('New Role Creation', () => {
		it('should render new role form when no roleSlug prop provided', () => {
			const { getByText, getByPlaceholderText, getByRole } = renderComponent();

			expect(getByText('New Role')).toBeInTheDocument();
			expect(getByRole('button', { name: 'Create' })).toBeInTheDocument();
			expect(getByText('Role name')).toBeInTheDocument();
			expect(getByText('Description')).toBeInTheDocument();
			expect(getByPlaceholderText('Optional')).toBeInTheDocument();
		});

		it('should render back button that navigates to project roles list', async () => {
			const { getByText } = renderComponent();
			const backButton = getByText('Back to project roles');

			await userEvent.click(backButton);

			expect(mockPush).toHaveBeenCalledWith({ name: VIEWS.PROJECT_ROLES_SETTINGS });
		});

		it('should render permissions section with scope types', () => {
			const { getByText } = renderComponent();

			expect(getByText('Preset')).toBeInTheDocument();
			expect(getByText('Admin')).toBeInTheDocument();
			expect(getByText('Editor')).toBeInTheDocument();
			expect(getByText('Viewer')).toBeInTheDocument();
		});

		it('should create new role when form is submitted', async () => {
			const mockCreatedRole = { ...mockExistingRole, slug: 'new-role-slug' };
			rolesStore.createRole.mockResolvedValueOnce(mockCreatedRole);

			const { container, getByRole } = renderComponent();

			await fillForm(container, 'New Test Role', 'A new test role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => {
				expect(rolesStore.createRole).toHaveBeenCalledWith({
					displayName: 'New Test Role',
					description: 'A new test role',
					scopes: defaultScopes,
					roleType: 'project',
				});
			});

			expect(mockReplace).toHaveBeenCalledWith({
				name: VIEWS.PROJECT_ROLE_SETTINGS,
				params: { roleSlug: 'new-role-slug' },
			});
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'success',
				message: 'Role created successfully',
			});
		});

		it('should handle creation error', async () => {
			const error = new Error('Creation failed');
			rolesStore.createRole.mockRejectedValueOnce(error);

			const { container, getByRole } = renderComponent();

			await fillForm(container, 'Test Role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => {
				expect(mockShowError).toHaveBeenCalledWith(error, "Couldn't create role");
			});
		});

		it('should show a validation error and not call the API when name is empty', async () => {
			const { getByRole } = renderComponent();

			await userEvent.click(getByRole('button', { name: 'Create' }));

			expect(rolesStore.createRole).not.toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'error',
				title: "Couldn't create role",
				message: 'Enter a name of at least 2 characters',
			});
		});

		it('should show a validation error and not call the API when name is shorter than 2 characters', async () => {
			const { container, getByRole } = renderComponent();

			await fillForm(container, 'A');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			expect(rolesStore.createRole).not.toHaveBeenCalled();
			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'error',
				title: "Couldn't create role",
				message: 'Enter a name of at least 2 characters',
			});
		});

		it('renders scope checkboxes immediately and preserves edits made right after mount', async () => {
			const { container, getByTestId } = renderComponent();

			expect(getByTestId('scope-checkbox-workflow:read')).toBeInTheDocument();

			await fillForm(container, 'Immediate Name', 'Immediate description');
			await Promise.resolve();

			const { nameInput, descriptionInput } = getFormElements(container);
			expect(nameInput.value).toBe('Immediate Name');
			expect(descriptionInput.value).toBe('Immediate description');
		});
	});

	describe('Existing Role Editing', () => {
		it('should fetch and display existing role when roleSlug is provided', async () => {
			const { getByText, getByDisplayValue, getByRole } = await setupEditingRoleComponent();

			expect(rolesStore.fetchRoleBySlug).toHaveBeenCalledWith({ slug: 'test-role' });

			await waitFor(() => {
				expect(
					getByText(
						(_, el) => el?.tagName === 'H1' && (el.textContent ?? '').includes('Role "Test Role"'),
					),
				).toBeInTheDocument();
				expect(getByRole('button', { name: 'Save' })).toBeInTheDocument();
				expect(getByDisplayValue('Test Role')).toBeInTheDocument();
				expect(getByDisplayValue('A test role for testing')).toBeInTheDocument();
			});
		});

		it('should handle fetch role error', async () => {
			const error = new Error('Fetch failed');
			rolesStore.fetchRoleBySlug.mockRejectedValueOnce(error);

			renderComponent({ props: { roleSlug: 'test-role' } });

			await waitFor(() => {
				expect(mockShowError).toHaveBeenCalledWith(error, 'Error fetching role');
			});
		});

		it('should update existing role when form is submitted', async () => {
			const updatedRole = { ...mockExistingRole, displayName: 'Updated Role' };
			rolesStore.updateRole.mockResolvedValueOnce(updatedRole);

			const { container, getByRole } = await setupEditingRoleComponent();

			await waitForFormPopulation(container, 'Test Role');

			await fillForm(container, 'Updated Role');
			await userEvent.click(getByRole('button', { name: 'Save' }));

			await waitFor(() => {
				expect(rolesStore.updateRole).toHaveBeenCalledWith('test-role', {
					displayName: 'Updated Role',
					description: 'A test role for testing',
					scopes: ['workflow:read', 'workflow:create', 'credential:read'],
				});
			});

			expect(mockShowMessage).toHaveBeenCalledWith({
				type: 'success',
				message: 'Role updated successfully',
			});
		});

		it('should handle update error', async () => {
			const error = new Error('Update failed');
			rolesStore.updateRole.mockRejectedValueOnce(error);

			const { getByRole, container } = await setupEditingRoleComponent();

			await waitForFormPopulation(container, 'Test Role');

			await fillForm(container, 'Updated Role');
			await userEvent.click(getByRole('button', { name: 'Save' }));

			await waitFor(() => {
				expect(mockShowError).toHaveBeenCalledWith(error, 'Error updating role');
			});
		});
	});

	describe('Permissions Management', () => {
		it('should render all scope types with checkboxes', async () => {
			const { getByText, getByTestId } = renderComponent();

			// Check scope type headers
			expect(getByText('Project')).toBeInTheDocument();
			expect(getByText('Folders')).toBeInTheDocument();
			expect(getByText('Workflows')).toBeInTheDocument();
			expect(getByText('Credentials')).toBeInTheDocument();
			expect(getByText('Source control')).toBeInTheDocument();

			await waitFor(() => expect(getByTestId('scope-checkbox-project:read')).toBeInTheDocument());

			// Check some specific scope checkboxes
			expect(getByTestId('scope-checkbox-project:read')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-workflow:create')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-credential:read')).toBeInTheDocument();
		});

		it('should toggle scope when checkbox is clicked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() => expect(getByTestId('scope-checkbox-project:update')).toBeInTheDocument());

			// Find the checkbox by its label text
			const checkbox = getByTestId('scope-checkbox-project:update');

			// Initially unchecked
			expect(checkbox).not.toBeChecked();

			// Click to check
			await userEvent.click(checkbox);
			expect(checkbox).toBeChecked();

			// Click to uncheck
			await userEvent.click(checkbox);
			expect(checkbox).not.toBeChecked();
		});
	});

	describe('Form Validation', () => {
		it('should have maxlength restrictions', () => {
			const { container } = renderComponent();

			const { nameInput, descriptionInput } = getFormElements(container);
			expect(nameInput).toHaveAttribute('maxlength', '100');
			expect(descriptionInput).toHaveAttribute('maxlength', '500');
		});

		it('should show validation asterisk for required field', () => {
			const { getByText } = renderComponent();

			// Check if required asterisk is displayed for role name
			expect(getByText('*')).toBeInTheDocument();
		});
	});

	describe('Action Buttons', () => {
		describe('Editing Mode (initialState exists)', () => {
			it('should render discard changes and save buttons when editing existing role', async () => {
				const { getByRole } = await setupEditingRoleComponent();

				await waitFor(() => {
					expect(getByRole('button', { name: 'Discard changes' })).toBeInTheDocument();
					expect(getByRole('button', { name: 'Save' })).toBeInTheDocument();
				});
			});

			it('should disable discard changes and save buttons when no unsaved changes', async () => {
				const { getByRole } = await setupEditingRoleComponent();
				await waitForEditButtonsToBe(getByRole, 'disabled');
			});

			it('should enable discard changes and save buttons when there are unsaved changes', async () => {
				const { container, getByRole } = await setupEditingRoleComponent();
				await waitForFormPopulation(container, 'Test Role');

				await fillForm(container, 'Modified Role');
				await waitForEditButtonsToBe(getByRole, 'enabled');
			});

			it('should reset form to initial state when discard changes is clicked', async () => {
				const { container, getByRole } = await setupEditingRoleComponent();
				await waitForFormPopulation(container, 'Test Role');

				await fillForm(container, 'Modified Role');
				await userEvent.click(getByRole('button', { name: 'Discard changes' }));

				const { nameInput } = getFormElements(container);
				await waitFor(() => {
					expect(nameInput?.value).toBe('Test Role');
				});
			});

			it('should call handleSubmit when save button is clicked', async () => {
				const updatedRole = { ...mockExistingRole, displayName: 'Updated Role' };
				rolesStore.updateRole.mockResolvedValueOnce(updatedRole);

				const { container, getByRole } = await setupEditingRoleComponent();
				await waitForFormPopulation(container, 'Test Role');

				await fillForm(container, 'Updated Role');
				await userEvent.click(getByRole('button', { name: 'Save' }));

				await waitFor(() => {
					expect(rolesStore.updateRole).toHaveBeenCalledWith('test-role', {
						displayName: 'Updated Role',
						description: 'A test role for testing',
						scopes: ['workflow:read', 'workflow:create', 'credential:read'],
					});
				});
			});
		});

		describe('Creation Mode (no initialState)', () => {
			it('should render only create button when creating new role', () => {
				const { getByRole, queryByRole } = renderComponent();

				expect(getByRole('button', { name: 'Create' })).toBeInTheDocument();
				expect(queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
				expect(queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
			});

			it('should call handleSubmit when create button is clicked', async () => {
				const mockCreatedRole = { ...mockExistingRole, slug: 'new-role-slug' };
				rolesStore.createRole.mockResolvedValueOnce(mockCreatedRole);

				const { container, getByRole } = renderComponent();

				await fillForm(container, 'New Test Role');
				await userEvent.click(getByRole('button', { name: 'Create' }));

				await waitFor(() => {
					expect(rolesStore.createRole).toHaveBeenCalledWith({
						displayName: 'New Test Role',
						description: '',
						scopes: defaultScopes,
						roleType: 'project',
					});
				});
			});
		});
	});

	describe('Form states', () => {
		it('should disable buttons when form matches initial state', async () => {
			const { getByRole } = await setupEditingRoleComponent();
			await waitForEditButtonsToBe(getByRole, 'disabled');
		});

		it('should enable buttons when displayName is changed', async () => {
			const { container, getByRole } = await setupEditingRoleComponent();
			await waitForFormPopulation(container, 'Test Role');

			await fillForm(container, 'Changed Name');
			await waitForEditButtonsToBe(getByRole, 'enabled');
		});

		it('should enable buttons when description is changed', async () => {
			const { container, getByRole } = await setupEditingRoleComponent();
			await waitFor(() => {
				const { descriptionInput } = getFormElements(container);
				expect(descriptionInput?.value).toBe('A test role for testing');
			});

			await fillForm(container, 'Test Role', 'Changed description');
			await waitForEditButtonsToBe(getByRole, 'enabled');
		});

		it('should enable buttons when scopes are changed', async () => {
			const { getByRole, getByTestId } = await setupEditingRoleComponent();
			await waitFor(() => {
				const discardButton = getByRole('button', { name: 'Discard changes' });
				expect(discardButton).toBeDisabled();
			});

			const scopeCheckbox = getByTestId('scope-checkbox-project:update');

			await userEvent.click(scopeCheckbox);
			await waitForEditButtonsToBe(getByRole, 'enabled');
		});
	});

	describe('execution scope coupling', () => {
		it('renders execution:read as a disabled checkbox that follows workflow:read', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() => expect(getByTestId('scope-checkbox-execution:read')).toBeInTheDocument());

			const readCheckbox = getByTestId('scope-checkbox-workflow:read');
			const executionReadCheckbox = getByTestId('scope-checkbox-execution:read');
			expect(executionReadCheckbox).toBeDisabled();

			// The viewer preset in this test lacks execution:read: toggling workflow:read
			// off and on couples it.
			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();
			expect(executionReadCheckbox).not.toBeChecked();

			await userEvent.click(readCheckbox);
			expect(readCheckbox).toBeChecked();
			expect(executionReadCheckbox).toBeChecked();
		});

		it('unchecks execution:read and execution:delete when workflow:read is unchecked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-execution:delete')).toBeInTheDocument(),
			);

			const readCheckbox = getByTestId('scope-checkbox-workflow:read');
			const executionReadCheckbox = getByTestId('scope-checkbox-execution:read');
			const executionDeleteCheckbox = getByTestId('scope-checkbox-execution:delete');

			await userEvent.click(readCheckbox);
			await userEvent.click(readCheckbox);
			await userEvent.click(executionDeleteCheckbox);
			expect(executionReadCheckbox).toBeChecked();
			expect(executionDeleteCheckbox).toBeChecked();

			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();
			expect(executionReadCheckbox).not.toBeChecked();
			expect(executionDeleteCheckbox).not.toBeChecked();
		});

		it('auto-checks workflow:read and execution:read when execution:delete is checked without workflow:read', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-execution:delete')).toBeInTheDocument(),
			);

			const readCheckbox = getByTestId('scope-checkbox-workflow:read');
			const executionReadCheckbox = getByTestId('scope-checkbox-execution:read');
			const executionDeleteCheckbox = getByTestId('scope-checkbox-execution:delete');

			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();

			await userEvent.click(executionDeleteCheckbox);
			expect(executionDeleteCheckbox).toBeChecked();
			expect(readCheckbox).toBeChecked();
			expect(executionReadCheckbox).toBeChecked();
		});
	});

	describe('workflow:execute scope dependency', () => {
		it('should render workflow:execute checkbox in the UI', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:execute')).toBeInTheDocument(),
			);
		});

		it('should auto-check workflow:read when workflow:execute is checked and workflow:read is unchecked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:execute')).toBeInTheDocument(),
			);

			const executeCheckbox = getByTestId('scope-checkbox-workflow:execute');
			const readCheckbox = getByTestId('scope-checkbox-workflow:read');

			// workflow:read starts checked (it's in defaultScopes), uncheck it first
			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();
			expect(executeCheckbox).not.toBeChecked();

			// Now check workflow:execute — should auto-check workflow:read
			await userEvent.click(executeCheckbox);
			expect(executeCheckbox).toBeChecked();
			expect(readCheckbox).toBeChecked();
		});

		it('should not double-add workflow:read when workflow:execute is checked and workflow:read is already checked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:execute')).toBeInTheDocument(),
			);

			const executeCheckbox = getByTestId('scope-checkbox-workflow:execute');
			const readCheckbox = getByTestId('scope-checkbox-workflow:read');

			// workflow:read is already checked (it's in defaultScopes)
			expect(readCheckbox).toBeChecked();

			await userEvent.click(executeCheckbox);
			expect(executeCheckbox).toBeChecked();
			// workflow:read should still be checked, not toggled off
			expect(readCheckbox).toBeChecked();
		});

		it('should auto-uncheck workflow:execute when workflow:read is unchecked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:execute')).toBeInTheDocument(),
			);

			const executeCheckbox = getByTestId('scope-checkbox-workflow:execute');
			const readCheckbox = getByTestId('scope-checkbox-workflow:read');

			// First enable workflow:execute
			await userEvent.click(executeCheckbox);
			expect(executeCheckbox).toBeChecked();
			expect(readCheckbox).toBeChecked();

			// Uncheck workflow:read — should auto-uncheck workflow:execute
			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();
			expect(executeCheckbox).not.toBeChecked();
		});

		it('should not affect workflow:execute when workflow:read is unchecked and workflow:execute was not checked', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:execute')).toBeInTheDocument(),
			);

			const executeCheckbox = getByTestId('scope-checkbox-workflow:execute');
			const readCheckbox = getByTestId('scope-checkbox-workflow:read');

			// workflow:execute is not checked; uncheck workflow:read
			expect(executeCheckbox).not.toBeChecked();
			await userEvent.click(readCheckbox);
			expect(readCheckbox).not.toBeChecked();
			expect(executeCheckbox).not.toBeChecked();
		});

		it('should NOT auto-toggle workflow:execute when workflow:update is toggled', async () => {
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-workflow:update')).toBeInTheDocument(),
			);

			const updateCheckbox = getByTestId('scope-checkbox-workflow:update');
			const executeCheckbox = getByTestId('scope-checkbox-workflow:execute');

			expect(executeCheckbox).not.toBeChecked();

			await userEvent.click(updateCheckbox);
			expect(updateCheckbox).toBeChecked();
			// workflow:execute must remain unchanged
			expect(executeCheckbox).not.toBeChecked();

			await userEvent.click(updateCheckbox);
			expect(updateCheckbox).not.toBeChecked();
			expect(executeCheckbox).not.toBeChecked();
		});
	});

	describe('promotions:approveReviews scope dependency', () => {
		beforeEach(() => {
			capabilityRegistry.provide(capabilities.environmentsSettings, {
				isPromotionsEnabled: () => true,
			} as never);
		});

		it('checks promotions:readReviews when promotions:approveReviews is checked', async () => {
			const { getByTestId } = renderComponent();
			await waitFor(() =>
				expect(getByTestId('scope-checkbox-promotions:approveReviews')).toBeInTheDocument(),
			);
			const approve = getByTestId('scope-checkbox-promotions:approveReviews');
			const read = getByTestId('scope-checkbox-promotions:readReviews');
			expect(read).not.toBeChecked();

			await userEvent.click(approve);

			expect(approve).toBeChecked();
			expect(read).toBeChecked();
		});

		it('keeps promotions:approveReviews when promotions:readReviews is unchecked', async () => {
			const { getByTestId } = renderComponent();
			await waitFor(() =>
				expect(getByTestId('scope-checkbox-promotions:approveReviews')).toBeInTheDocument(),
			);
			const approve = getByTestId('scope-checkbox-promotions:approveReviews');
			const read = getByTestId('scope-checkbox-promotions:readReviews');
			await userEvent.click(approve);

			await userEvent.click(read);

			expect(read).not.toBeChecked();
			expect(approve).toBeChecked();
		});
	});

	describe('App scopes', () => {
		it('hides App scopes when the module is inactive', async () => {
			const { getByTestId, queryByTestId } = renderComponent();
			await waitFor(() => expect(getByTestId('scope-checkbox-workflow:read')).toBeInTheDocument());

			expect(queryByTestId('scope-checkbox-app:read')).not.toBeInTheDocument();
			expect(queryByTestId('scope-checkbox-app:create')).not.toBeInTheDocument();
		});

		it('shows App scopes when the module is active', async () => {
			settingsStore.isAppsEnabled = true;
			const { getByTestId } = renderComponent();

			await waitFor(() => expect(getByTestId('scope-checkbox-app:read')).toBeInTheDocument());
			expect(getByTestId('scope-checkbox-app:create')).toBeInTheDocument();
		});
	});

	describe('MCP server scopes', () => {
		it.each([
			['the module is inactive', false, true],
			['the flag is off', true, false],
		])('hides MCP server scopes when %s', async (_case, moduleActive, flag) => {
			vi.mocked(settingsStore.isModuleActive).mockImplementation(
				(name: string) => name === 'mcp-servers' && moduleActive,
			);
			customMcpServersEnabled.mockReturnValue(flag);
			const { getByTestId, queryByTestId } = renderComponent();
			await waitFor(() => expect(getByTestId('scope-checkbox-workflow:read')).toBeInTheDocument());

			expect(queryByTestId('scope-checkbox-mcpServer:connect')).not.toBeInTheDocument();
		});

		it('shows MCP server scopes when the module is active and the flag is on', async () => {
			vi.mocked(settingsStore.isModuleActive).mockImplementation(
				(name: string) => name === 'mcp-servers',
			);
			customMcpServersEnabled.mockReturnValue(true);
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-mcpServer:connect')).toBeInTheDocument(),
			);
			expect(getByTestId('scope-checkbox-mcpServer:create')).toBeInTheDocument();
		});

		it.each([
			['off', false, defaultScopes],
			['on', true, [...defaultScopes, 'mcpServer:read', 'mcpServer:list', 'mcpServer:connect']],
		])(
			'starts a new role from the viewer scopes, with the hidden MCP server scopes left out (flag %s)',
			async (_case, flag, expectedScopes) => {
				vi.mocked(settingsStore.isModuleActive).mockImplementation(
					(name: string) => name === 'mcp-servers',
				);
				customMcpServersEnabled.mockReturnValue(flag);
				rolesStore.processedProjectRoles = mockSystemRoles.map((role) =>
					role.slug === 'project:viewer'
						? {
								...role,
								scopes: [...defaultScopes, 'mcpServer:read', 'mcpServer:list', 'mcpServer:connect'],
							}
						: role,
				);
				rolesStore.createRole.mockResolvedValueOnce({ ...mockExistingRole, slug: 'new-role' });
				const { container, getByRole } = renderComponent();

				await fillForm(container, 'New Test Role', 'A new test role');
				await userEvent.click(getByRole('button', { name: 'Create' }));

				await waitFor(() =>
					expect(rolesStore.createRole).toHaveBeenCalledWith(
						expect.objectContaining({ scopes: expectedScopes }),
					),
				);
			},
		);

		it('keeps List checked when View is checked after it', async () => {
			vi.mocked(settingsStore.isModuleActive).mockImplementation(
				(name: string) => name === 'mcp-servers',
			);
			customMcpServersEnabled.mockReturnValue(true);
			const { getByTestId } = renderComponent();
			await waitFor(() => expect(getByTestId('scope-checkbox-mcpServer:list')).toBeInTheDocument());
			const list = getByTestId('scope-checkbox-mcpServer:list');
			const read = getByTestId('scope-checkbox-mcpServer:read');

			await userEvent.click(list);
			await userEvent.click(read);
			expect(read).toBeChecked();
			expect(list).toBeChecked();

			await userEvent.click(read);
			expect(read).not.toBeChecked();
			expect(list).not.toBeChecked();
		});
	});

	describe('Skill scopes', () => {
		it('hides the Skills scopes while the agents module is inactive', () => {
			const { queryByText } = renderComponent();

			expect(queryByText('Skills')).not.toBeInTheDocument();
		});

		it('shows the Skills scopes while the agents module is active', () => {
			vi.mocked(settingsStore.isModuleActive).mockImplementation((name) => name === 'agents');
			const { getByText } = renderComponent();

			expect(getByText('Skills')).toBeInTheDocument();
		});

		it.each([
			['inactive', false, defaultScopes],
			['active', true, [...defaultScopes, 'projectSkill:read', 'projectSkill:list']],
		])(
			'starts a new role without the hidden Skills scopes (agents module %s)',
			async (_case, agentsActive, expectedScopes) => {
				vi.mocked(settingsStore.isModuleActive).mockImplementation(
					(name: string) => name === 'agents' && agentsActive,
				);
				rolesStore.processedProjectRoles = mockSystemRoles.map((role) =>
					role.slug === 'project:viewer'
						? { ...role, scopes: [...defaultScopes, 'projectSkill:read', 'projectSkill:list'] }
						: role,
				);
				rolesStore.createRole.mockResolvedValueOnce({ ...mockExistingRole, slug: 'new-role' });
				const { container, getByRole } = renderComponent();

				await fillForm(container, 'New Test Role', 'A new test role');
				await userEvent.click(getByRole('button', { name: 'Create' }));

				await waitFor(() =>
					expect(rolesStore.createRole).toHaveBeenCalledWith(
						expect.objectContaining({ scopes: expectedScopes }),
					),
				);
			},
		);
	});

	describe('External Secrets Scopes', () => {
		it('should not render externalSecretsProvider scope type when roleBasedAccess is off', () => {
			const { queryByText } = renderComponent();

			expect(queryByText('Secret stores')).not.toBeInTheDocument();
			expect(queryByText('Secrets')).not.toBeInTheDocument();
		});

		it('should render externalSecretsProvider scope type when roleBasedAccess is on', () => {
			settingsStore.moduleSettings = {
				'external-secrets': {
					roleBasedAccess: true,
					forProjects: true,
					multipleConnections: true,
				},
			};
			const { getByText } = renderComponent();

			expect(getByText('Secrets vaults')).toBeInTheDocument();
			expect(getByText('Secrets')).toBeInTheDocument();
		});

		it('should show secrets checkboxes when roleBasedAccess is on', async () => {
			settingsStore.moduleSettings = {
				'external-secrets': {
					roleBasedAccess: true,
					forProjects: true,
					multipleConnections: true,
				},
			};
			const { getByTestId } = renderComponent();

			await waitFor(() =>
				expect(getByTestId('scope-checkbox-externalSecretsProvider:read')).toBeInTheDocument(),
			);
			expect(getByTestId('scope-checkbox-externalSecretsProvider:create')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-externalSecretsProvider:update')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-externalSecretsProvider:delete')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-externalSecretsProvider:sync')).toBeInTheDocument();
			expect(getByTestId('scope-checkbox-externalSecret:list')).toBeInTheDocument();
		});
	});

	describe('Edge Cases', () => {
		it('should handle empty description', async () => {
			rolesStore.createRole.mockResolvedValue({ ...mockExistingRole, slug: 'new-slug' });

			const { container, getByRole } = renderComponent();

			await fillForm(container, 'Test Role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => {
				expect(rolesStore.createRole).toHaveBeenCalledWith({
					displayName: 'Test Role',
					description: '',
					scopes: defaultScopes,
					roleType: 'project',
				});
			});
		});

		it('should update roles array after successful creation', async () => {
			const mockCreatedRole = { ...mockExistingRole, slug: 'new-role' };
			rolesStore.createRole.mockResolvedValueOnce(mockCreatedRole);

			const { container, getByRole } = renderComponent();

			await fillForm(container, 'New Role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => {
				expect(rolesStore.createRole).toHaveBeenCalled();
				expect(mockReplace).toHaveBeenCalledWith({
					name: VIEWS.PROJECT_ROLE_SETTINGS,
					params: { roleSlug: 'new-role' },
				});
			});
		});
	});

	describe('Non-assignable scope stripping (seed/template)', () => {
		// Scopes that are valid but never assignable to a project role (e.g. cross-type
		// global scopes). The editor must not forward them into a custom role, because the
		// backend whitelist rejects them.
		const NON_ASSIGNABLE_SCOPES = ['user:create', 'role:manage'];

		beforeEach(() => {
			rolesStore.processedProjectRoles = mockSystemRoles.map((role) =>
				role.slug === 'project:viewer' || role.slug === 'project:editor'
					? { ...role, scopes: [...role.scopes, ...NON_ASSIGNABLE_SCOPES] }
					: role,
			);
		});

		it('does not forward non-assignable scopes seeded from the default template on create', async () => {
			rolesStore.createRole.mockResolvedValueOnce({ ...mockExistingRole, slug: 'new-role-slug' });

			const { container, getByRole } = renderComponent();
			await fillForm(container, 'Seeded Role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => expect(rolesStore.createRole).toHaveBeenCalled());
			const sentScopes = rolesStore.createRole.mock.calls[0][0].scopes;
			for (const scope of NON_ASSIGNABLE_SCOPES) {
				expect(sentScopes).not.toContain(scope);
			}
			// keeps the visible scope and its auto-added list companion
			expect(sentScopes).toEqual(expect.arrayContaining(['workflow:read', 'workflow:list']));
		});

		it.each([
			['off', false, defaultScopes],
			['on', true, [...defaultScopes, 'promotions:promote', 'promotions:apply']],
		])(
			'applies a preset without the hidden promotions scopes (promotions %s)',
			async (_case, enabled, expectedScopes) => {
				capabilityRegistry.provide(capabilities.environmentsSettings, {
					isPromotionsEnabled: () => enabled,
				} as never);
				rolesStore.processedProjectRoles = mockSystemRoles.map((role) =>
					role.slug === 'project:editor'
						? { ...role, scopes: [...defaultScopes, 'promotions:promote', 'promotions:apply'] }
						: role,
				);
				rolesStore.createRole.mockResolvedValueOnce({ ...mockExistingRole, slug: 'new-role-slug' });
				const { container, getByRole } = renderComponent();

				await userEvent.click(getByRole('button', { name: 'Editor' }));
				await fillForm(container, 'Templated Role');
				await userEvent.click(getByRole('button', { name: 'Create' }));

				await waitFor(() =>
					expect(rolesStore.createRole).toHaveBeenCalledWith(
						expect.objectContaining({ scopes: expect.arrayContaining(expectedScopes) }),
					),
				);
				const sent = rolesStore.createRole.mock.calls[0][0].scopes;
				expect(sent.includes('promotions:promote')).toBe(enabled);
			},
		);

		it('does not forward non-assignable scopes when applying an existing role as a preset', async () => {
			rolesStore.createRole.mockResolvedValueOnce({ ...mockExistingRole, slug: 'new-role-slug' });

			const { container, getByRole } = renderComponent();
			await userEvent.click(getByRole('button', { name: 'Editor' }));
			await fillForm(container, 'Templated Role');
			await userEvent.click(getByRole('button', { name: 'Create' }));

			await waitFor(() => expect(rolesStore.createRole).toHaveBeenCalled());
			const sentScopes = rolesStore.createRole.mock.calls[0][0].scopes;
			for (const scope of NON_ASSIGNABLE_SCOPES) {
				expect(sentScopes).not.toContain(scope);
			}
		});
	});
});
