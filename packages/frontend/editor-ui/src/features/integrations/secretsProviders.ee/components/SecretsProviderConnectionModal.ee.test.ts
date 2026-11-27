import userEvent from '@testing-library/user-event';
import { getDropdownItems } from '@/__tests__/utils';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import SecretsProviderConnectionModal from './SecretsProviderConnectionModal.ee.vue';
import { MODAL_CONFIRM, SECRETS_PROVIDER_CONNECTION_MODAL_KEY } from '@/app/constants';
import { STORES } from '@n8n/stores';
import type {
	SecretProviderTypeResponse,
	ConnectionProjectSummary,
	SecretProviderConnection,
} from '@n8n/api-types';
import { vi } from 'vitest';
import { nextTick } from 'vue';
import { createProjectListItem } from '@/features/collaboration/projects/__tests__/utils';
import type { ProjectSharingData } from '@/features/collaboration/projects/projects.types';
import orderBy from 'lodash/orderBy';
import { flushPromises } from '@vue/test-utils';
import { useUIStore } from '@/app/stores/ui.store';

// Factory function for creating mock connection data
const createMockConnectionData = (overrides: Partial<SecretProviderConnection> = {}) => ({
	id: 'test-123',
	name: 'test-123',
	type: 'awsSecretsManager',
	settings: { region: 'us-east-1' },
	state: 'connected',
	isEnabled: true,
	projects: [],
	secretsCount: 0,
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	...overrides,
});

// Create the mock object that will be returned
const mockConnection = {
	connectionState: { value: 'initializing' },
	connectionError: { value: undefined },
	isLoading: { value: false },
	isTesting: { value: false },
	getConnection: vi.fn(),
	createConnection: vi.fn(),
	updateConnection: vi.fn(),
	testConnection: vi.fn(),
};

const mockConnectionModal = {
	canSave: { value: true },
	saveConnection: vi.fn(),
	connectionName: { value: '' },
	connectionNameBlurred: { value: false },
	selectedProviderType: { value: { displayName: 'AWS', type: 'aws' } },
	isEditMode: { value: false },
	hasUnsavedChanges: { value: false },
	isSaving: { value: false },
	didSave: { value: false },
	providerSecretsCount: { value: 0 },
	providerKey: { value: '' },
	connection: {
		isLoading: { value: false },
		connectionState: { value: 'initializing' },
		connectionError: { value: undefined },
	},
	providerTypeOptions: { value: [] },
	connectionSettings: { value: {} },
	expressionExample: { value: '' },
	connectionNameError: { value: '' },
	connectionProjects: { value: [] as ConnectionProjectSummary[] },
	isSharedGlobally: { value: false },
	canUpdate: { value: true },
	canDelete: { value: true },
	canShareGlobally: { value: true },
	isScopedMode: { value: false },
	isReadOnly: { value: false },
	projectIds: { value: [] as string[] },
	sharedWithProjects: { value: [] as ProjectSharingData[] },
	selectProviderType: vi.fn(),
	updateSettings: vi.fn(),
	loadConnection: vi.fn(),
	shouldDisplayProperty: vi.fn(() => true),
	setScopeState: vi.fn(),
};

const confirmMock = vi.hoisted(() => vi.fn());

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({
		confirm: confirmMock,
	}),
}));

vi.mock('../composables/useSecretsProviderConnection.ee', () => ({
	useSecretsProviderConnection: vi.fn(() => mockConnection),
}));

vi.mock('../composables/useConnectionModal.ee', () => ({
	useConnectionModal: vi.fn((options) => {
		const isEditMode = !!options?.providerKey?.value;
		return {
			...mockConnectionModal,
			isEditMode: { value: isEditMode },
			connectionName: { value: isEditMode ? 'test-123' : '' },
			providerKey: { value: isEditMode ? 'test-123' : '' },
			canUpdate: { value: isEditMode }, // Edit mode requires update permission
			canDelete: { value: true },
		};
	}),
}));

const DialogStub = {
	props: ['header', 'description', 'open'],
	emits: ['update:open'],
	template: `
		<div role="dialog" :data-open="String(open === true)">
			<h2 v-if="header">{{ header }}</h2>
			<p v-if="description">{{ description }}</p>
			<button type="button" data-test-id="stub-dialog-request-close" @click="$emit('update:open', false)"></button>
			<slot />
		</div>
	`,
};

const dialogPartStub = { template: '<div><slot /></div>' };

const mockProjects = orderBy(
	Array.from({ length: 3 }, () => createProjectListItem('team')),
	['type', (project) => project.name?.toLowerCase()],
	['desc', 'asc'],
);

const mockProject = mockProjects[0];

const mockProjectsStore = {
	projects: mockProjects,
	teamProjects: mockProjects,
	fetchProject: vi.fn(),
	getAvailableProjects: vi.fn(),
};

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: vi.fn(() => mockProjectsStore),
}));

const initialState = {
	[STORES.UI]: {
		modalStateById: {
			[SECRETS_PROVIDER_CONNECTION_MODAL_KEY]: {
				open: true,
			},
		},
		modalStack: [SECRETS_PROVIDER_CONNECTION_MODAL_KEY],
	},
	[STORES.SETTINGS]: {
		moduleSettings: {
			'external-secrets': {
				multipleConnections: true,
				forProjects: true,
				roleBasedAccess: false,
			},
		},
	},
};

const renderComponent = createComponentRenderer(SecretsProviderConnectionModal, {
	pinia: createTestingPinia({ initialState }),
	global: {
		stubs: {
			Dialog: DialogStub,
			DialogHeader: dialogPartStub,
			DialogTitle: dialogPartStub,
			DialogFooter: dialogPartStub,
			DialogDescription: dialogPartStub,
		},
	},
});

describe('SecretsProviderConnectionModal', () => {
	const mockProviderTypes: SecretProviderTypeResponse[] = [
		{
			type: 'awsSecretsManager' as const,
			displayName: 'AWS Secrets Manager',
			icon: 'aws',
			properties: [],
		},
		{
			type: 'azureKeyVault' as const,
			displayName: 'Azure Key Vault',
			icon: 'azure',
			properties: [],
		},
	];

	beforeEach(() => {
		vi.clearAllMocks();
		mockConnection.connectionState.value = 'initializing';
		mockConnection.isLoading.value = false;
		mockConnection.isTesting.value = false;
		mockConnectionModal.connectionProjects.value = [];
		mockConnectionModal.isSharedGlobally.value = false;
		mockConnectionModal.isScopedMode.value = false;
		mockConnectionModal.isReadOnly.value = false;
		mockConnectionModal.hasUnsavedChanges.value = false;
	});

	it('should load connection data', async () => {
		renderComponent({
			props: {
				modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
				data: {
					providerKey: 'test-123',
					providerTypes: mockProviderTypes,
				},
			},
		});

		await nextTick();

		expect(mockConnectionModal.loadConnection).toHaveBeenCalled();
	});

	describe('create mode', () => {
		it('should show provider type selector', () => {
			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerTypes: mockProviderTypes,
					},
				},
			});

			const providerTypeSelect = container.querySelector(
				'[data-test-id="provider-type-select"] input',
			);
			expect(providerTypeSelect).toBeInTheDocument();
			expect(providerTypeSelect).not.toHaveAttribute('disabled');
		});

		it('should show connection name input', () => {
			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerTypes: mockProviderTypes,
					},
				},
			});

			const nameInput = container.querySelector('[data-test-id="provider-name"]');
			expect(nameInput).toBeInTheDocument();
			expect(nameInput).not.toHaveAttribute('disabled');
		});

		it('should show save button', () => {
			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerTypes: mockProviderTypes,
					},
				},
			});

			const saveButton = container.querySelector(
				'[data-test-id="secrets-provider-connection-save-button"]',
			);

			expect(saveButton).toBeInTheDocument();
		});
	});

	describe('segmented control property', () => {
		const onePasswordType: SecretProviderTypeResponse = {
			type: 'onePassword' as const,
			displayName: '1Password',
			icon: 'one-password',
			properties: [
				{
					displayName: 'Connect To',
					name: 'connectionType',
					type: 'options',
					default: 'connectServer',
					typeOptions: { segmentedControl: true },
					options: [
						{ name: 'Connect Server', value: 'connectServer' },
						{ name: 'Environment', value: 'environment' },
					],
				},
			],
		};
		const originalProviderType = mockConnectionModal.selectedProviderType.value;

		afterEach(() => {
			mockConnectionModal.selectedProviderType.value = originalProviderType;
		});

		it('should render the options as a segmented control and update the setting', async () => {
			mockConnectionModal.selectedProviderType.value =
				onePasswordType as typeof originalProviderType;

			const { getByRole } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: { providerTypes: [onePasswordType] },
				},
			});

			expect(getByRole('radio', { name: 'Connect Server' })).toBeChecked();

			await userEvent.click(getByRole('radio', { name: 'Environment' }));

			expect(mockConnectionModal.updateSettings).toHaveBeenCalledWith(
				'connectionType',
				'environment',
			);
		});
	});

	describe('edit mode', () => {
		it('should render modal in edit mode', async () => {
			mockConnection.getConnection.mockResolvedValue(createMockConnectionData());

			const { container, getByDisplayValue } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			expect(getByDisplayValue('test-123')).toBeInTheDocument();
			const nameInput = container.querySelector('[data-test-id="provider-name"]');
			expect(nameInput).toHaveAttribute('disabled');
		});

		it('should show provider type selector in edit mode', async () => {
			mockConnection.getConnection.mockResolvedValue(createMockConnectionData());

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const providerTypeSelect = container.querySelector(
				'[data-test-id="provider-type-select"] input',
			);
			expect(providerTypeSelect).toBeInTheDocument();
			expect(providerTypeSelect).toHaveAttribute('disabled');
		});
	});

	describe('save action', () => {
		it('should call saveConnection', async () => {
			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerTypes: mockProviderTypes,
					},
				},
			});

			const saveButton = container.querySelector(
				'[data-test-id="secrets-provider-connection-save-button"] button',
			) as HTMLElement;
			if (saveButton) {
				saveButton.click();
				await nextTick();
			}

			expect(mockConnectionModal.saveConnection).toHaveBeenCalled();
		});

		it('should scroll to the connection alert after saving', async () => {
			// Regression for LIGO-689: save feedback is rendered above the settings form.
			mockConnectionModal.connection.connectionState.value = 'error';
			mockConnectionModal.saveConnection.mockResolvedValueOnce(undefined);

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerTypes: mockProviderTypes,
					},
				},
			});

			const contentArea = container.querySelector('[class*="contentArea"]');
			expect(contentArea).toBeInstanceOf(HTMLElement);
			if (!(contentArea instanceof HTMLElement)) return;

			contentArea.scrollTop = 400;
			const saveButton = container.querySelector(
				'[data-test-id="secrets-provider-connection-save-button"] button',
			);
			expect(saveButton).toBeInstanceOf(HTMLElement);
			if (!(saveButton instanceof HTMLElement)) return;

			await userEvent.click(saveButton);
			await flushPromises();

			expect(contentArea.scrollTop).toBe(0);
		});
	});

	describe('connection state display', () => {
		it('should show success message when connection is connected', async () => {
			mockConnectionModal.connection.connectionState.value = 'connected';

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const successCallout = container.querySelector('[data-test-id="connection-success-callout"]');
			expect(successCallout).toBeInTheDocument();
		});

		it('should show error message when connection has error', async () => {
			mockConnectionModal.connection.connectionState.value = 'error';

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const errorBanner = container.querySelector('[data-test-id="connection-error-banner"]');
			expect(errorBanner).toBeInTheDocument();
		});
	});

	describe('project sharing', () => {
		beforeEach(() => {
			mockConnectionModal.isEditMode.value = true;
		});

		it('should not show sharing tab navigation when user has no global update permission', async () => {
			mockConnectionModal.canShareGlobally.value = false;

			const { queryByTestId } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						activeTab: 'sharing',
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			expect(queryByTestId('sharing-tab')).not.toBeInTheDocument();
		});

		it('should not fetch projects from store when projects are already in store', async () => {
			mockConnectionModal.connectionProjects.value = mockProjects.map((p) => ({
				id: p.id,
				name: p.name ?? '',
			}));
			mockProjectsStore.projects = mockProjects;

			renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			expect(mockProjectsStore.fetchProject).not.toHaveBeenCalled();
		});

		it('should display shared projects from composable', async () => {
			const projectId = 'project-999';
			mockConnectionModal.connectionProjects.value = [{ id: projectId, name: 'Test Project' }];
			mockConnectionModal.projectIds.value = [projectId];
			mockConnectionModal.sharedWithProjects.value = [
				{
					id: projectId,
					name: 'Test Project',
					type: 'team',
					createdAt: new Date().toISOString(),
					updatedAt: new Date().toISOString(),
					icon: null,
				},
			];
			mockConnectionModal.isEditMode.value = true;

			renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						activeTab: 'sharing',
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			expect(mockConnectionModal.sharedWithProjects.value).toHaveLength(1);
			expect(mockConnectionModal.sharedWithProjects.value[0].id).toBe(projectId);
		});

		it('should update scope state when sharing with project', async () => {
			mockConnectionModal.connectionProjects.value = [];
			mockConnectionModal.projectIds.value = [];
			mockConnectionModal.isSharedGlobally.value = false;
			mockConnectionModal.canUpdate.value = true;
			mockConnectionModal.canShareGlobally.value = true;
			mockConnectionModal.isEditMode.value = true;
			mockProjectsStore.projects = mockProjects;

			const { queryByTestId } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						activeTab: 'sharing',
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const projectSelect = queryByTestId('secrets-provider-scope-select');

			expect(projectSelect).toBeInTheDocument();

			await userEvent.click(projectSelect as HTMLElement);
			const projectSelectDropdownItems = await getDropdownItems(projectSelect as HTMLElement);

			expect(projectSelectDropdownItems.length).toBeGreaterThan(1);
			// The first item is "Global", so select the second item (team project)
			const teamProject = projectSelectDropdownItems[1];

			await userEvent.click(teamProject as HTMLElement);

			// Verify setScopeState was called with the selected project ID
			expect(mockConnectionModal.setScopeState).toHaveBeenCalledWith([mockProject.id], false);
		});

		it('should disable scope select when isScopedMode is true', async () => {
			mockConnectionModal.canUpdate.value = true;
			mockConnectionModal.isScopedMode.value = true;
			mockConnectionModal.canShareGlobally.value = true;
			mockConnectionModal.isEditMode.value = true;
			mockProjectsStore.projects = mockProjects;

			const { queryByTestId } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						activeTab: 'sharing',
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const scopeSelect = queryByTestId('secrets-provider-scope-select');
			expect(scopeSelect).toBeInTheDocument();

			const selectInput = scopeSelect?.querySelector('input');
			expect(selectInput).toHaveAttribute('disabled');
		});

		it('should call setScopeState when sharing globally', async () => {
			// Ensure clean state for global sharing
			mockConnectionModal.connectionProjects.value = [];
			mockConnectionModal.projectIds.value = [];
			mockConnectionModal.isSharedGlobally.value = false;
			mockConnectionModal.canUpdate.value = true;
			mockConnectionModal.canShareGlobally.value = true;
			mockProjectsStore.projects = mockProjects;

			const { queryByTestId } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						activeTab: 'sharing',
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const projectSelect = queryByTestId('secrets-provider-scope-select');

			expect(projectSelect).toBeInTheDocument();

			await userEvent.click(projectSelect as HTMLElement);
			const projectSelectDropdownItems = await getDropdownItems(projectSelect as HTMLElement);

			expect(projectSelectDropdownItems.length).toBeGreaterThan(0);
			// The first item should be the "Global" option
			const globalOption = projectSelectDropdownItems[0];

			await userEvent.click(globalOption as HTMLElement);

			// Verify setScopeState was called with empty array and true for global sharing
			expect(mockConnectionModal.setScopeState).toHaveBeenCalledWith([], true);
		});
	});

	describe('read-only mode for global connections', () => {
		it('should hide the save button when isReadOnly is true', async () => {
			mockConnectionModal.isReadOnly.value = true;

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const saveButton = container.querySelector(
				'[data-test-id="secrets-provider-connection-save-button"]',
			);
			expect(saveButton).not.toBeInTheDocument();
		});

		it('should hide the delete button when isReadOnly is true', async () => {
			mockConnectionModal.isReadOnly.value = true;

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const deleteButton = container.querySelector(
				'[data-test-id="secrets-provider-delete-button"]',
			);
			expect(deleteButton).not.toBeInTheDocument();
		});

		it('should show read-only notice when isReadOnly is true', async () => {
			mockConnectionModal.isReadOnly.value = true;

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const notice = container.querySelector('[data-test-id="secrets-provider-read-only-notice"]');
			expect(notice).toBeInTheDocument();
		});
	});

	describe('read-only mode for insufficient role', () => {
		it('should show read-only notice when connection is not global but user lacks update permission', async () => {
			mockConnectionModal.isReadOnly.value = true;
			mockConnectionModal.isSharedGlobally.value = false;

			const { container } = renderComponent({
				props: {
					modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
					data: {
						providerKey: 'test-123',
						providerTypes: mockProviderTypes,
					},
				},
			});

			await nextTick();

			const notice = container.querySelector('[data-test-id="secrets-provider-read-only-notice"]');
			expect(notice).toBeInTheDocument();
			expect(notice?.textContent).toContain('Contact your instance admin');
		});
	});

	describe('dialog open state', () => {
		function renderOpenDialog(onClose = vi.fn()) {
			return {
				onClose,
				...renderComponent({
					props: {
						modalName: SECRETS_PROVIDER_CONNECTION_MODAL_KEY,
						data: {
							providerTypes: mockProviderTypes,
							onClose,
						},
					},
				}),
			};
		}

		it('reflects the store open state', async () => {
			const { getByRole } = renderOpenDialog();

			expect(getByRole('dialog')).toHaveAttribute('data-open', 'true');

			const uiStore = useUIStore();
			uiStore.modalStateById[SECRETS_PROVIDER_CONNECTION_MODAL_KEY] = { open: false };
			await nextTick();

			expect(getByRole('dialog')).toHaveAttribute('data-open', 'false');
		});

		it('keeps the dialog open when the user keeps editing unsaved changes', async () => {
			mockConnectionModal.hasUnsavedChanges.value = true;
			confirmMock.mockResolvedValue(MODAL_CONFIRM);
			const { getByTestId, onClose } = renderOpenDialog();

			await userEvent.click(getByTestId('stub-dialog-request-close'));
			await flushPromises();

			expect(confirmMock).toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
			expect(useUIStore().closeModal).not.toHaveBeenCalled();
		});

		it('closes the dialog when the user discards unsaved changes', async () => {
			mockConnectionModal.hasUnsavedChanges.value = true;
			confirmMock.mockResolvedValue('cancel');
			const { getByTestId, onClose } = renderOpenDialog();

			await userEvent.click(getByTestId('stub-dialog-request-close'));
			await flushPromises();

			expect(onClose).toHaveBeenCalled();
			expect(useUIStore().closeModal).toHaveBeenCalledWith(SECRETS_PROVIDER_CONNECTION_MODAL_KEY);
		});
	});
});
