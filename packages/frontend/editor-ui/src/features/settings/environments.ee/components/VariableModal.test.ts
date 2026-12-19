import { useUsersStore } from '@n8n/stores/users.store';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { defineComponent } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import VariableModal from './VariableModal.vue';
import { createTestingPinia } from '@pinia/testing';
import { VARIABLE_MODAL_KEY } from '../environments.constants';
import { STORES } from '@n8n/stores';
import userEvent from '@testing-library/user-event';
import { useUIStore } from '@/app/stores/ui.store';
import useEnvironmentsStore from '../environments.store';
import type { EnvironmentVariable } from '../environments.types';
import type { Project } from '@/features/collaboration/projects/projects.types';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: vi.fn(),
	}),
	useRoute: () => ({
		params: {},
		query: {},
	}),
	RouterLink: vi.fn(),
}));

// N8nDialog closes on backdrop click and Escape unless the caller prevents the event.
// This stub reports that close so the test can check VariableModal still honors it.
const DialogStub = defineComponent({
	inheritAttrs: false,
	props: {
		header: { type: String, default: '' },
	},
	emits: ['update:open'],
	template: `
		<div role="dialog" v-bind="$attrs" @keydown.esc="$emit('update:open', false)">
			<h2 v-if="header">{{ header }}</h2>
			<slot />
		</div>
	`,
});

const dialogPartStub = { template: '<div><slot /></div>' };

const mockVariables: EnvironmentVariable[] = [
	{
		id: '1',
		key: 'EXISTING_GLOBAL_VAR',
		value: 'global value',
	},
	{
		id: '2',
		key: 'EXISTING_PROJECT_VAR',
		value: 'project value',
		project: {
			id: 'project-1',
			name: 'Project 1',
		},
	},
];

const initialState = {
	[STORES.UI]: {
		modalStateById: {
			[VARIABLE_MODAL_KEY]: {
				open: true,
			},
		},
		modalStack: [VARIABLE_MODAL_KEY],
	},
	[STORES.PROJECTS]: {
		currentProject: null,
		personalProject: {
			id: 'project-2',
			name: 'Personal Project',
			type: 'personal',
			scopes: ['projectVariable:create'],
		},
		myProjects: [
			{
				id: 'project-1',
				name: 'Test Project',
				type: 'team',
				scopes: ['projectVariable:create'],
			},
			{
				id: 'project-2',
				name: 'Personal Project',
				type: 'personal',
				scopes: ['projectVariable:create'],
			},
			{
				id: 'project-3',
				name: 'No Access Project',
				type: 'team',
				scopes: [],
			},
		],
	},
};

const global = {
	stubs: {
		Dialog: DialogStub,
		DialogHeader: dialogPartStub,
		DialogTitle: dialogPartStub,
		DialogFooter: dialogPartStub,
		DialogDescription: dialogPartStub,
	},
};

const renderModal = createComponentRenderer(VariableModal);
let pinia: ReturnType<typeof createTestingPinia>;
let environmentsStore: MockedStore<typeof useEnvironmentsStore>;
let projectsStore: MockedStore<typeof useProjectsStore>;
let uiStore: MockedStore<typeof useUIStore>;

describe('VariableModal', () => {
	beforeEach(() => {
		pinia = createTestingPinia({ initialState });
		environmentsStore = mockedStore(useEnvironmentsStore);
		projectsStore = mockedStore(useProjectsStore);
		uiStore = mockedStore(useUIStore);

		environmentsStore.variables = mockVariables;
		environmentsStore.getVariablesInScope.mockImplementation((id) =>
			mockVariables.filter((variable) => (variable.project?.id ?? null) === (id || null)),
		);
		environmentsStore.createVariable = vi.fn().mockResolvedValue({
			id: '3',
			key: 'NEW_VAR',
			value: 'new value',
		});
		environmentsStore.updateVariable = vi.fn().mockResolvedValue({
			id: '1',
			key: 'UPDATED_VAR',
			value: 'updated value',
		});
	});

	it('keeps a fixed global key and blocks a second save while saving', async () => {
		const pending = createDeferredPromise<EnvironmentVariable>();
		const onCreate = vi.fn(() => pending.promise);
		mockedStore(useUsersStore).currentUser = { globalScopes: ['variable:create'] } as ReturnType<
			typeof useUsersStore
		>['currentUser'];
		projectsStore.currentProject = { id: 'project-1' } as Project;
		const { getByTestId, queryByTestId } = renderModal({
			props: {
				mode: 'new',
				projectId: null,
				initialValues: { key: 'FIXED_KEY', value: '' },
				fixedKey: true,
				onCreate,
			},
			global,
			pinia,
		});
		const key = getByTestId('variable-modal-key-input').querySelector('input')!;
		const value = getByTestId('variable-modal-value-input').querySelector('textarea')!;
		expect(key).toHaveValue('FIXED_KEY');
		expect(key).toBeDisabled();
		expect(value).toHaveValue('');
		expect(queryByTestId('variable-modal-scope-select')).not.toBeInTheDocument();
		await userEvent.click(value);
		await userEvent.tab();
		const save = getByTestId('variable-modal-save-button');
		await userEvent.click(save);
		await waitFor(() =>
			expect(onCreate).toHaveBeenCalledWith({ key: 'FIXED_KEY', value: '', projectId: null }),
		);
		await userEvent.type(value, '{Enter}');
		await userEvent.click(getByTestId('variable-modal-cancel-button'));
		expect(onCreate).toHaveBeenCalledTimes(1);
		expect(uiStore.closeModal).not.toHaveBeenCalled();
		pending.resolve({ id: 'saved', key: 'FIXED_KEY', value: '' });
		await waitFor(() => expect(uiStore.closeModal).toHaveBeenCalledWith(VARIABLE_MODAL_KEY));
	});

	describe('mode: new', () => {
		it('should render modal with elements', () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			expect(getByTestId('variable-modal-key-input')).toBeInTheDocument();
			expect(getByTestId('variable-modal-value-input')).toBeInTheDocument();
			const modal = getByTestId('variableModal-modal');
			expect(within(modal).getByTestId('variable-modal-save-button')).toBeInTheDocument();
			expect(within(modal).getByTestId('variable-modal-cancel-button')).toBeInTheDocument();
		});

		it('should create a new global variable', async () => {
			mockedStore(useUsersStore).currentUser = {
				globalScopes: ['variable:create'],
			} as ReturnType<typeof useUsersStore>['currentUser'];
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const valueInputContainer = getByTestId('variable-modal-value-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			const valueInput = valueInputContainer.querySelector('textarea');

			if (!keyInput || !valueInput) {
				throw new Error('Input elements not found');
			}

			await userEvent.type(keyInput, 'NEW_VAR');
			await userEvent.type(valueInput, 'new value');

			expect(saveButton).toBeEnabled();

			await userEvent.click(saveButton);

			expect(environmentsStore.createVariable).toHaveBeenCalledWith({
				key: 'NEW_VAR',
				value: 'new value',
			});
			expect(uiStore.closeModal).toHaveBeenCalledWith(VARIABLE_MODAL_KEY);
		});

		it('should create a global variable with empty projectId when pre-scoped to global', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
					projectId: '',
				},
				global,
				pinia,
			});

			const keyInput = getByTestId('variable-modal-key-input').querySelector('input');
			const valueInput = getByTestId('variable-modal-value-input').querySelector('textarea');

			if (!keyInput || !valueInput) {
				throw new Error('Input elements not found');
			}

			await userEvent.type(keyInput, 'NEW_VAR');
			await userEvent.type(valueInput, 'new value');
			await userEvent.click(getByTestId('variable-modal-save-button'));

			// Must send an empty string, never null (backend DTO rejects null)
			expect(environmentsStore.createVariable).toHaveBeenCalledWith({
				key: 'NEW_VAR',
				value: 'new value',
				projectId: '',
			});
		});

		it('should disable save button when key is invalid', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Try invalid characters (spaces, special chars)
			await userEvent.type(keyInput, 'INVALID KEY!');

			// Trigger validation by attempting to save
			await userEvent.click(saveButton);

			expect(saveButton).toBeDisabled();
		});

		it('should show error when global variable exists globally', async () => {
			mockedStore(useUsersStore).currentUser = {
				globalScopes: ['variable:create'],
			} as ReturnType<typeof useUsersStore>['currentUser'];
			const { getByTestId, queryByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Use an existing global variable key
			await userEvent.type(keyInput, 'EXISTING_GLOBAL_VAR');

			expect(queryByTestId('variable-modal-key-exists-error')).toBeInTheDocument();
			expect(saveButton).toBeDisabled();
		});

		it('should show error when key exists in same project', async () => {
			projectsStore.currentProject = { id: 'project-1' } as Project;
			const { getByTestId, queryByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Use an existing key
			await userEvent.type(keyInput, 'EXISTING_PROJECT_VAR');

			expect(queryByTestId('variable-modal-key-exists-error')).toBeInTheDocument();
			expect(saveButton).toBeDisabled();
		});

		it('should show error when key starts with number', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Enter key that starts with number
			await userEvent.type(keyInput, '1startswithnumber');
			await userEvent.click(saveButton); // simulate blur on input

			expect(saveButton).toBeDisabled();
			expect(keyInputContainer).toHaveTextContent('The key cannot start with a number');
		});

		it('should show warning overriding global variable in project context', async () => {
			projectsStore.currentProject = { id: 'project-1' } as Project;
			const { getByTestId, queryByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Use an existing global variable key
			await userEvent.type(keyInput, 'EXISTING_GLOBAL_VAR');

			expect(queryByTestId('variable-modal-key-exists-error')).not.toBeInTheDocument();
			expect(queryByTestId('variable-modal-global-exists-warning')).toBeInTheDocument();
			expect(saveButton).toBeEnabled();
		});

		it('should close modal on cancel', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const cancelButton = getByTestId('variable-modal-cancel-button');
			await userEvent.click(cancelButton);

			expect(uiStore.closeModal).toHaveBeenCalledWith(VARIABLE_MODAL_KEY);
		});

		it('should not show scope field when in project context', () => {
			projectsStore.currentProject = { id: 'project-1' } as Project;

			const { queryByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			expect(queryByTestId('variable-modal-scope-select')).not.toBeInTheDocument();
		});

		it('should show scope field when not in project context', () => {
			projectsStore.currentProject = null;

			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			expect(getByTestId('variable-modal-scope-select')).toBeInTheDocument();
		});

		it('starts in the personal project for a user who cannot create global variables', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInput = getByTestId('variable-modal-key-input').querySelector('input');
			if (!keyInput) throw new Error('Input not found');
			await userEvent.type(keyInput, 'MY_VAR');
			await userEvent.click(getByTestId('variable-modal-save-button'));

			expect(environmentsStore.createVariable).toHaveBeenCalledWith(
				expect.objectContaining({ key: 'MY_VAR', projectId: 'project-2' }),
			);
		});

		it('ignores the overview filter when choosing where to save', async () => {
			// The overview filter sets `?projectId=global`, which `currentProjectId` picks up.
			projectsStore.currentProjectId = 'global';
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			expect(getByTestId('variable-modal-scope-select')).toBeInTheDocument();
			const keyInput = getByTestId('variable-modal-key-input').querySelector('input');
			if (!keyInput) throw new Error('Input not found');
			await userEvent.type(keyInput, 'MY_VAR');
			await userEvent.click(getByTestId('variable-modal-save-button'));

			expect(environmentsStore.createVariable).toHaveBeenCalledWith(
				expect.objectContaining({ key: 'MY_VAR', projectId: 'project-2' }),
			);
		});

		it('disables scope options where the user cannot create variables', () => {
			projectsStore.currentProject = null;

			renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const items = Array.from(document.querySelectorAll('li.el-select-dropdown__item'));
			const find = (label: string) => items.find((li) => li.textContent?.includes(label));

			// has projectVariable:create → enabled
			expect(find('Test Project')?.className).not.toContain('is-disabled');
			// no create scope → disabled
			expect(find('No Access Project')?.className).toContain('is-disabled');
		});

		it('should hide scope field when scope is pre-selected via projectId prop', () => {
			projectsStore.currentProject = null;

			const { queryByTestId } = renderModal({
				props: {
					mode: 'new',
					projectId: 'project-1',
				},
				global,
				pinia,
			});

			expect(queryByTestId('variable-modal-scope-select')).not.toBeInTheDocument();
		});

		it('should list Global, Personal and team projects from myProjects in the scope dropdown', () => {
			projectsStore.currentProject = null;

			const { getByText } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			expect(getByText('Global')).toBeInTheDocument();
			expect(getByText('Personal')).toBeInTheDocument();
			expect(getByText('Test Project')).toBeInTheDocument();
		});

		it('should hide scope field when global scope is pre-selected via projectId prop', () => {
			projectsStore.currentProject = null;

			const { queryByTestId } = renderModal({
				props: {
					mode: 'new',
					projectId: '', // empty string = global, pre-selected from the menu
				},
				global,
				pinia,
			});

			expect(queryByTestId('variable-modal-scope-select')).not.toBeInTheDocument();
		});
	});

	describe('close behaviour', () => {
		it.each(['new', 'edit'] as const)(
			'closes the store modal when the dialog closes in %s mode',
			async (mode) => {
				const { getByTestId } = renderModal({
					props: {
						mode,
						variable: { id: '1', key: 'EXISTING_VAR', value: 'existing value' },
					},
					global,
					pinia,
				});

				await fireEvent.keyDown(getByTestId(`${VARIABLE_MODAL_KEY}-modal`), { key: 'Escape' });

				expect(uiStore.closeModal).toHaveBeenCalledWith(VARIABLE_MODAL_KEY);
			},
		);
	});

	describe('mode: edit', () => {
		const existingVariable: EnvironmentVariable = {
			id: '1',
			key: 'EXISTING_VAR',
			value: 'existing value',
		};

		it('should pre-fill form with existing variable data', () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: existingVariable,
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const valueInputContainer = getByTestId('variable-modal-value-input');

			const keyInput = keyInputContainer.querySelector('input') as HTMLInputElement;
			const valueInput = valueInputContainer.querySelector('textarea') as HTMLTextAreaElement;

			expect(keyInput.value).toBe('EXISTING_VAR');
			expect(valueInput.value).toBe('existing value');
		});

		it('should update an existing variable', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: existingVariable,
				},
				global,
				pinia,
			});

			const valueInputContainer = getByTestId('variable-modal-value-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const valueInput = valueInputContainer.querySelector('textarea');
			if (!valueInput) throw new Error('Input not found');

			// Clear and update the value
			await userEvent.clear(valueInput);
			await userEvent.type(valueInput, 'updated value');

			await userEvent.click(saveButton);

			expect(environmentsStore.updateVariable).toHaveBeenCalledWith({
				id: '1',
				key: 'EXISTING_VAR',
				value: 'updated value',
			});
			expect(uiStore.closeModal).toHaveBeenCalledWith(VARIABLE_MODAL_KEY);
		});

		it('should allow keeping the same key when editing', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: existingVariable,
				},
				global,
				pinia,
			});

			const saveButton = getByTestId('variable-modal-save-button');
			const valueInputContainer = getByTestId('variable-modal-value-input');

			const valueInput = valueInputContainer.querySelector('textarea');
			if (!valueInput) throw new Error('Input not found');

			// Just change the value, not the key
			await userEvent.click(valueInput);
			await userEvent.clear(valueInput);
			await userEvent.type(valueInput, 'new value', { delay: 10 });

			// Should not show duplicate error for own key
			expect(saveButton).toBeEnabled();
		});

		it('should show an error when changing key to one that exists in same project', async () => {
			projectsStore.currentProject = { id: 'project-1' } as Project;
			const { getByTestId, queryByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: { ...existingVariable, project: { id: 'project-1', name: 'Project 1' } },
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Change to an existing key
			await userEvent.clear(keyInput);
			await userEvent.type(keyInput, 'EXISTING_PROJECT_VAR');

			expect(queryByTestId('variable-modal-key-exists-error')).toBeInTheDocument();
			expect(saveButton).toBeDisabled();
		});

		it('should show a warning when changing key to one that exists globally in project context', async () => {
			projectsStore.currentProject = { id: 'project-1' } as Project;
			const { getByTestId, queryByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: { ...existingVariable, project: { id: 'project-1', name: 'Project 1' } },
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			if (!keyInput) throw new Error('Input not found');

			// Change to an existing global variable key
			await userEvent.clear(keyInput);
			await userEvent.type(keyInput, 'EXISTING_GLOBAL_VAR');

			expect(queryByTestId('variable-modal-key-exists-error')).not.toBeInTheDocument();
			expect(queryByTestId('variable-modal-global-exists-warning')).toBeInTheDocument();
			expect(saveButton).toBeEnabled();
		});

		it('should hide scope field when editing', () => {
			const { queryByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: existingVariable,
				},
				global,
				pinia,
			});

			expect(queryByTestId('variable-modal-scope-select')).not.toBeInTheDocument();
		});
	});

	describe('validation', () => {
		it('should allow valid alphanumeric keys with underscores', async () => {
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const valueInputContainer = getByTestId('variable-modal-value-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			const valueInput = valueInputContainer.querySelector('textarea');

			if (!keyInput || !valueInput) throw new Error('Inputs not found');

			await userEvent.type(keyInput, 'Valid_Key_123');
			await userEvent.type(valueInput, 'some value');

			expect(saveButton).toBeEnabled();
		});
	});

	describe('error handling', () => {
		it('should not close modal when create fails', async () => {
			environmentsStore.createVariable = vi.fn().mockRejectedValue(new Error('Network error'));

			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
				},
				global,
				pinia,
			});

			const keyInputContainer = getByTestId('variable-modal-key-input');
			const valueInputContainer = getByTestId('variable-modal-value-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const keyInput = keyInputContainer.querySelector('input');
			const valueInput = valueInputContainer.querySelector('textarea');

			if (!keyInput || !valueInput) throw new Error('Inputs not found');

			await userEvent.type(keyInput, 'NEW_VAR');
			await userEvent.type(valueInput, 'value', { delay: 10 });
			await userEvent.click(saveButton);

			// Give time for the async operation to complete
			await vi.waitFor(() => {
				expect(environmentsStore.createVariable).toHaveBeenCalled();
			});

			// Modal should still be open
			expect(uiStore.closeModal).not.toHaveBeenCalled();
		});

		it('should not close modal when update fails', async () => {
			environmentsStore.updateVariable = vi.fn().mockRejectedValue(new Error('Network error'));

			const existingVariable: EnvironmentVariable = {
				id: '1',
				key: 'EXISTING_VAR',
				value: 'existing value',
			};

			const { getByTestId } = renderModal({
				props: {
					mode: 'edit',
					variable: existingVariable,
				},
				global,
				pinia,
			});

			const valueInputContainer = getByTestId('variable-modal-value-input');
			const saveButton = getByTestId('variable-modal-save-button');

			const valueInput = valueInputContainer.querySelector('textarea');
			if (!valueInput) throw new Error('Input not found');

			await userEvent.clear(valueInput);
			await userEvent.type(valueInput, 'new value', { delay: 10 });
			await userEvent.click(saveButton);

			// Give time for the async operation to complete
			await vi.waitFor(() => {
				expect(environmentsStore.updateVariable).toHaveBeenCalled();
			});

			// Modal should still be open
			expect(uiStore.closeModal).not.toHaveBeenCalled();
		});
	});

	describe('protected instance', () => {
		const existingVariable: EnvironmentVariable = {
			id: '1',
			key: 'EXISTING_VAR',
			value: 'existing value',
		};

		beforeEach(() => {
			mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
		});

		it.each([
			['without a create handler', false],
			['with a create handler', true],
		])('should block saving a new variable %s', async (_name, withHandler) => {
			// Grant create permission so only the protected-instance guard can block the save.
			mockedStore(useUsersStore).currentUser = {
				globalScopes: ['variable:create'],
			} as ReturnType<typeof useUsersStore>['currentUser'];
			const onCreate = vi.fn();
			const { getByTestId } = renderModal({
				props: { mode: 'new', ...(withHandler ? { onCreate } : {}) },
				global,
				pinia,
			});

			const keyInput = getByTestId('variable-modal-key-input').querySelector('input')!;
			const valueInput = getByTestId('variable-modal-value-input').querySelector('textarea')!;
			await userEvent.type(keyInput, 'NEW_VAR');
			await userEvent.type(valueInput, 'new value');

			expect(getByTestId('variable-modal-save-button')).toBeDisabled();

			// Enter submits the form even when the save button is disabled.
			await userEvent.type(keyInput, '{Enter}');

			expect(onCreate).not.toHaveBeenCalled();
			expect(environmentsStore.createVariable).not.toHaveBeenCalled();
		});

		it('should save a new variable when the caller allows it on a protected instance', async () => {
			mockedStore(useUsersStore).currentUser = {
				globalScopes: ['variable:create'],
			} as ReturnType<typeof useUsersStore>['currentUser'];
			const onCreate = vi.fn().mockResolvedValue({ id: '3', key: 'FIXED_KEY', value: '' });
			const { getByTestId } = renderModal({
				props: {
					mode: 'new',
					projectId: null,
					initialValues: { key: 'FIXED_KEY', value: '' },
					fixedKey: true,
					onCreate,
					allowOnProtectedInstance: true,
				},
				global,
				pinia,
			});

			await userEvent.click(getByTestId('variable-modal-value-input').querySelector('textarea')!);
			await userEvent.tab();
			await userEvent.click(getByTestId('variable-modal-save-button'));

			await waitFor(() =>
				expect(onCreate).toHaveBeenCalledWith({ key: 'FIXED_KEY', value: '', projectId: null }),
			);
		});

		it('should lock the key and allow editing the value', async () => {
			const { getByTestId } = renderModal({
				props: { mode: 'edit', variable: existingVariable },
				global,
				pinia,
			});

			const keyInput = getByTestId('variable-modal-key-input').querySelector('input')!;
			const valueInput = getByTestId('variable-modal-value-input').querySelector('textarea')!;
			expect(keyInput).toBeDisabled();
			expect(valueInput).toBeEnabled();

			await userEvent.clear(valueInput);
			await userEvent.type(valueInput, 'updated value');
			await userEvent.click(getByTestId('variable-modal-save-button'));

			expect(environmentsStore.updateVariable).toHaveBeenCalledWith({
				id: '1',
				key: 'EXISTING_VAR',
				value: 'updated value',
			});
		});
	});
});
