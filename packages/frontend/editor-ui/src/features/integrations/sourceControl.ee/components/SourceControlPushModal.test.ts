import { within, waitFor } from '@testing-library/dom';
import userEvent from '@testing-library/user-event';
import { afterEach } from 'vitest';
import { createComponentRenderer } from '@/__tests__/render';
import { APP_Z_INDEXES } from '@n8n/frontend-constants/z-indexes';
import SourceControlPushModal from './SourceControlPushModal.vue';
import { createTestingPinia } from '@pinia/testing';
import { createEventBus } from '@n8n/utils/event-bus';
import { i18nInstance, setLanguage } from '@n8n/i18n';
import { SOURCE_CONTROL_PUSH_REMOTE_AHEAD_REASON } from '@n8n/api-types';
import type { SourceControlledFile } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { useSourceControlStore } from '../sourceControl.store';
import { getDropdownItems, mockedStore } from '@/__tests__/utils';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import { nextTick, reactive } from 'vue';
import { useUIStore } from '@/app/stores/ui.store';
import { SOURCE_CONTROL_PUSH_MODAL_KEY } from '../sourceControl.constants';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { defaultSettings } from '@n8n/frontend-test-utils';

const eventBus = createEventBus();

// Create a reactive route mock to avoid Vue warnings
const mockRoute = reactive({
	name: '',
	params: {},
	fullPath: '',
	query: {},
});

const mockRouterInstance = {
	back: vi.fn(),
	push: vi.fn(),
	replace: vi.fn(),
	go: vi.fn(),
	currentRoute: { value: mockRoute },
};

vi.mock('vue-router', () => ({
	useRoute: () => mockRoute,
	useRouter: () => mockRouterInstance,
	RouterLink: {
		template: '<a><slot></slot></a>',
		props: ['to', 'target'],
	},
}));

vi.mock('@n8n/composables/useTelemetry', () => {
	const track = vi.fn();
	return {
		useTelemetry: () => {
			return {
				track,
			};
		},
	};
});

vi.mock('@/app/composables/useLoadingService', () => ({
	useLoadingService: () => ({
		startLoading: vi.fn(),
		stopLoading: vi.fn(),
		setLoadingText: vi.fn(),
	}),
}));

const toastMock = vi.hoisted(() => ({
	showMessage: vi.fn(),
	showError: vi.fn(),
	showSuccess: vi.fn(),
	showToast: vi.fn(),
	clear: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => toastMock,
}));

let telemetry: ReturnType<typeof useTelemetry>;
const scrollToItemMock = vi.fn();

const DynamicScrollerStub = {
	props: {
		items: Array,
		minItemSize: Number,
		class: String,
		itemClass: String,
	},
	template:
		'<div><template v-for="(item, index) in items" :key="index"><slot v-bind="{ item, index, active: false }"></slot></template></div>',
	methods: {
		scrollToItem: scrollToItemMock,
	},
};

const DynamicScrollerItemStub = {
	props: {
		item: Object,
		active: Boolean,
		sizeDependencies: Array,
		dataIndex: Number,
	},
	template: '<slot></slot>',
};

const projects = [
	{
		id: '1',
		name: 'Nathan member',
		type: 'personal',
		role: 'project:personalOwner',
		scopes: ['sourceControl:push'],
	},
	{
		id: '2',
		name: 'Other project',
		type: 'team',
		role: 'project:admin',
		scopes: ['sourceControl:push'],
	},
] as const;

const renderModal = createComponentRenderer(SourceControlPushModal, {
	global: {
		stubs: {
			DynamicScroller: DynamicScrollerStub,
			DynamicScrollerItem: DynamicScrollerItemStub,
			Dialog: {
				props: ['open', 'zIndex'],
				emits: ['update:open'],
				template:
					'<div role="dialog" :data-open="String(open === true)" :data-z-index="zIndex"><button type="button" data-test-id="stub-dialog-request-close" @click="$emit(\'update:open\', false)"></button><slot /></div>',
			},
			DialogHeader: { template: '<div><slot /></div>' },
			DialogTitle: { template: '<h2><slot /></h2>' },
			DialogDescription: { template: '<p><slot /></p>' },
			DialogFooter: { template: '<div><slot /></div>' },
			RouterLink: {
				template: '<a><slot /></a>',
				props: ['to'],
			},
		},
	},
});

describe('SourceControlPushModal', () => {
	let sourceControlStore: ReturnType<typeof mockedStore<typeof useSourceControlStore>>;
	let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;
	let pinia: ReturnType<typeof createTestingPinia>;

	beforeEach(() => {
		vi.clearAllMocks();
		scrollToItemMock.mockClear();
		telemetry = useTelemetry();

		// Reset route mock to default values
		mockRoute.name = 'default';
		mockRoute.params = {};
		mockRoute.fullPath = '/';

		// Setup store with default mock to prevent automatic data loading
		pinia = createTestingPinia();
		sourceControlStore = mockedStore(useSourceControlStore);
		sourceControlStore.getAggregatedStatus.mockResolvedValue([]);

		settingsStore = mockedStore(useSettingsStore);
		settingsStore.settings.enterprise = defaultSettings.enterprise;

		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.searchProjects.mockResolvedValue({ count: 0, data: [] });
		projectsStore.globalProjectPermissions = { list: true };
	});

	it('mounts', async () => {
		sourceControlStore.getAggregatedStatus.mockResolvedValue([]);

		const { getByText } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status: [], // Provide initial status to prevent auto-loading
				},
			},
		});

		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});
	});

	it('follows the modal store and closes through the router', async () => {
		const files: SourceControlledFile[] = [
			{
				id: 'workflow-open',
				name: 'Open workflow',
				type: 'workflow',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: '/workflow-open.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
		];
		sourceControlStore.getAggregatedStatus.mockResolvedValue(files);

		const { getByRole, getByTestId } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status: files,
				},
			},
		});

		await waitFor(() => {
			expect(getByRole('dialog')).toHaveAttribute('data-open', 'false');
		});

		const uiStore = useUIStore();
		uiStore.modalStateById[SOURCE_CONTROL_PUSH_MODAL_KEY] = { open: true };
		await nextTick();
		expect(getByRole('dialog')).toHaveAttribute('data-open', 'true');

		await userEvent.click(getByTestId('stub-dialog-request-close'));

		expect(mockRouterInstance.back).toHaveBeenCalled();
		expect(uiStore.closeModal).toHaveBeenCalledWith(SOURCE_CONTROL_PUSH_MODAL_KEY);
	});

	it.each(['created', 'modified'] as const)('shows the correct badge for %s', async (status) => {
		const files: SourceControlledFile[] = [
			{
				id: 'workflow-status',
				name: 'Status workflow',
				type: 'workflow',
				status,
				location: 'local',
				conflict: false,
				file: '/workflow-status.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
		];
		sourceControlStore.getAggregatedStatus.mockResolvedValue(files);

		const { getByText } = renderModal({
			pinia,
			props: { data: { eventBus } },
		});

		const badge = await waitFor(() => {
			const fileRow = getByText('Status workflow').closest('[data-workflow-id]');
			const statusBadge = fileRow?.querySelector('.n8n-badge');
			expect(statusBadge).toHaveTextContent(status === 'created' ? 'New' : 'Modified');
			return statusBadge;
		});
		expect(badge).toBeInTheDocument();
		expect(badge?.className).toContain(status === 'created' ? 'success' : 'warning');
	});

	it('should toggle checkboxes', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'gTbbBkkYTnNyX1jD',
				name: 'My workflow 1',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'JIGKevgZagmJAnM6',
				name: 'My workflow 2',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getByTestId, getAllByTestId, getByText } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		// Wait for modal content to be visible (v-if="!isLoading" check passes)
		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			const files = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(files).toHaveLength(2);
		});

		const files = getAllByTestId('source-control-push-modal-file-checkbox');

		await userEvent.click(files[0]);
		expect(files[0]).toBeChecked();
		expect(files[1]).not.toBeChecked();

		await userEvent.click(files[0]);
		expect(files[0]).not.toBeChecked();
		expect(files[1]).not.toBeChecked();

		await userEvent.click(files[1]);
		expect(files[0]).not.toBeChecked();
		expect(files[1]).toBeChecked();

		await userEvent.click(files[1]);
		expect(files[0]).not.toBeChecked();
		expect(files[1]).not.toBeChecked();

		await userEvent.click(files[0]);
		expect(files[0]).toBeChecked();
		expect(files[1]).not.toBeChecked();

		await userEvent.click(files[1]);
		expect(files[0]).toBeChecked();
		expect(files[1]).toBeChecked();

		await userEvent.click(files[1]);
		expect(files[0]).toBeChecked();
		expect(files[1]).not.toBeChecked();

		await userEvent.click(getByTestId('source-control-push-modal-toggle-all'));
		expect(files[0]).toBeChecked();
		expect(files[1]).toBeChecked();

		await userEvent.click(files[0]);
		await userEvent.click(files[1]);
		expect(files[0]).not.toBeChecked();
		expect(files[1]).not.toBeChecked();
		expect(getByTestId('source-control-push-modal-toggle-all')).not.toBeChecked();

		await userEvent.click(files[0]);
		await userEvent.click(files[1]);
		expect(files[0]).toBeChecked();
		expect(files[1]).toBeChecked();
		expect(getByTestId('source-control-push-modal-toggle-all')).toBeChecked();

		await userEvent.click(getByTestId('source-control-push-modal-toggle-all'));
		expect(files[0]).not.toBeChecked();
		expect(files[1]).not.toBeChecked();
	});

	it('should toggle folder checkbox and select nested workflows', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'wf-root',
				name: 'Root workflow',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-root.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'wf-child-1',
				name: 'Child workflow 1',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-child-1.json',
				updatedAt: '2024-09-20T10:32:40.000Z',
				folderPath: ['Prod'],
			},
			{
				id: 'wf-child-2',
				name: 'Child workflow 2',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-child-2.json',
				updatedAt: '2024-09-20T10:33:40.000Z',
				folderPath: ['Prod'],
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getAllByTestId, getByText, getByRole } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(3);
			expect(getAllByTestId('source-control-push-modal-folder-checkbox')).toHaveLength(1);
		});

		const folderCheckbox = getAllByTestId('source-control-push-modal-folder-checkbox')[0];

		expect(getByRole('checkbox', { name: /Root workflow/i })).not.toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 1/i })).not.toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 2/i })).not.toBeChecked();

		await userEvent.click(folderCheckbox);

		expect(getByRole('checkbox', { name: /Root workflow/i })).not.toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 1/i })).toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 2/i })).toBeChecked();

		await userEvent.click(folderCheckbox);

		expect(getByRole('checkbox', { name: /Root workflow/i })).not.toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 1/i })).not.toBeChecked();
		expect(getByRole('checkbox', { name: /Child workflow 2/i })).not.toBeChecked();
	});

	it('should collapse and expand nested folder workflows', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'wf-root',
				name: 'Root workflow',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-root.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'wf-child-1',
				name: 'Child workflow 1',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-child-1.json',
				updatedAt: '2024-09-20T10:32:40.000Z',
				folderPath: ['Prod'],
			},
			{
				id: 'wf-child-2',
				name: 'Child workflow 2',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-child-2.json',
				updatedAt: '2024-09-20T10:33:40.000Z',
				folderPath: ['Prod'],
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getByText, getByTestId, getAllByTestId } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		let folderToggle: HTMLElement;

		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(3);
			folderToggle = getByTestId('source-control-push-modal-folder-toggle');
			expect(folderToggle).toBeInTheDocument();
			expect(getAllByTestId('source-control-push-modal-folder-checkbox')[0]).not.toBeChecked();
		});

		await userEvent.click(folderToggle!);

		await waitFor(() => {
			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			expect(getAllByTestId('source-control-push-modal-folder-checkbox')[0]).not.toBeChecked();
		});

		await userEvent.click(folderToggle!);

		await waitFor(() => {
			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(3);
		});
	});

	it('should push all entities besides workflows and credentials', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'gTbbBkkYTnNyX1jD',
				name: 'credential',
				type: 'credential',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'JIGKevgZagmJAnM6',
				name: 'variables',
				type: 'variables',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
			{
				id: 'data-table-1',
				name: 'Customer Data',
				type: 'datatable',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/Users/raul/.n8n/git/data_tables.json',
				updatedAt: '2024-12-04T11:29:22.095Z',
			},
			{
				id: 'mappings',
				name: 'tags',
				type: 'tags',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: '/Users/raul/.n8n/git/tags.json',
				updatedAt: '2024-12-04T11:29:22.095Z',
			},
			{
				id: 'mappings',
				name: 'folders',
				type: 'folders',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: '/Users/raul/.n8n/git/folders.json',
				updatedAt: '2024-12-04T11:29:22.095Z',
			},
			{
				id: 'project-1',
				name: 'Team Project 1',
				type: 'project',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/projects/project-1.json',
				updatedAt: '2025-01-09T13:12:24.586Z',
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getByTestId, getByRole, getByText } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		// Wait for modal content to be visible
		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			const submitButton = getByTestId('source-control-push-modal-submit');
			expect(submitButton).toBeDisabled();
		});

		const submitButton = getByTestId('source-control-push-modal-submit');
		const commitMessage = 'commit message';

		const noticeText = getByRole('alert').textContent ?? '';
		expect(noticeText).toContain('Changes to variables, tags, folders and projects');
		expect(noticeText).toContain(
			[
				'Variables: at least one new or modified.',
				'Tags: at least one new or modified.',
				'Folders: at least one new or modified.',
				'Projects: at least one new or modified.',
			].join(' '),
		);

		await userEvent.type(getByTestId('source-control-push-modal-commit'), commitMessage);

		expect(submitButton).not.toBeDisabled();
		await userEvent.click(submitButton);

		expect(sourceControlStore.pushWorkfolder).toHaveBeenCalledWith(
			expect.objectContaining({
				commitMessage,
				// All files including credentials should be pushed (credentials now selected by default)
				fileNames: expect.arrayContaining(status),
				acceptConflicts: true,
			}),
		);
	});

	describe('rejected push', () => {
		const status: SourceControlledFile[] = [
			{
				id: 'variables',
				name: 'variables',
				type: 'variables',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/variables.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
		];

		const submitPush = async () => {
			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);
			const { getByTestId, getByText } = renderModal({
				pinia,
				props: { data: { eventBus, status } },
			});
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});
			await waitFor(() => {
				expect(getByTestId('source-control-push-modal-commit')).toBeInTheDocument();
			});
			await userEvent.type(getByTestId('source-control-push-modal-commit'), 'commit message');
			await userEvent.click(getByTestId('source-control-push-modal-submit'));
		};

		beforeEach(() => {
			toastMock.showMessage.mockClear();
			toastMock.showError.mockClear();
		});

		it('should show the pull-first message when the remote is ahead', async () => {
			sourceControlStore.pushWorkfolder.mockRejectedValue(
				new ResponseError('remote ahead', {
					httpStatusCode: 409,
					errorCode: 409,
					meta: { reason: SOURCE_CONTROL_PUSH_REMOTE_AHEAD_REASON },
				}),
			);

			await submitPush();
			expect(sourceControlStore.pushWorkfolder).toHaveBeenCalledTimes(1);

			await waitFor(() => {
				expect(toastMock.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({
						type: 'error',
						message: expect.stringContaining('Pull the changes first'),
					}),
				);
			});
			expect(toastMock.showError).not.toHaveBeenCalled();
		});

		it('should show the generic error for other push failures', async () => {
			const error = new ResponseError('boom', { httpStatusCode: 400 });
			sourceControlStore.pushWorkfolder.mockRejectedValue(error);

			await submitPush();

			await waitFor(() => {
				expect(toastMock.showError).toHaveBeenCalledWith(error, expect.any(String));
			});
			expect(toastMock.showMessage).not.toHaveBeenCalled();
		});
	});

	it('should allow selecting currentWorkflow and enable commit', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'gTbbBkkYTnNyX1jD',
				name: 'My workflow 1',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'JIGKevgZagmJAnM6',
				name: 'My workflow 2',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		mockRoute.name = VIEWS.WORKFLOW;
		mockRoute.params = { workflowId: 'gTbbBkkYTnNyX1jD' };

		const { getByTestId, getAllByTestId, getByText, getByRole } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		// Wait for modal content to be visible
		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			const files = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(files).toHaveLength(2);
		});

		// The current workflow should be auto-selected regardless of rendered order
		await waitFor(() => {
			expect(getByRole('checkbox', { name: /My workflow 1/i })).toBeChecked();
			expect(getByRole('checkbox', { name: /My workflow 2/i })).not.toBeChecked();
		});
		await waitFor(() => {
			expect(scrollToItemMock).toHaveBeenCalled();
		});

		await userEvent.type(getByTestId('source-control-push-modal-commit'), 'message');
		const submitButton = getByTestId('source-control-push-modal-submit');
		expect(submitButton).not.toBeDisabled();
	});

	it('should have all credentials selected by default', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'workflow-1',
				name: 'My workflow',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/workflow-1.json',
				updatedAt: '2024-09-20T10:30:00.000Z',
			},
			{
				id: 'cred-1',
				name: 'My credential 1',
				type: 'credential',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/credentials/cred-1.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'cred-2',
				name: 'My credential 2',
				type: 'credential',
				status: 'modified',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/credentials/cred-2.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getByTestId, getAllByTestId, getByText } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		// Wait for modal content to be visible
		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(workflows).toHaveLength(1);
		});

		// Switch to credentials tab
		const credentialsTab = getByTestId('source-control-push-modal-tab-credential');
		await userEvent.click(credentialsTab);

		await waitFor(() => {
			const credentials = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(credentials).toHaveLength(2);
		});

		const credentials = getAllByTestId('source-control-push-modal-file-checkbox');

		// All credentials should be selected by default
		expect(credentials[0]).toBeChecked();
		expect(credentials[1]).toBeChecked();

		// Verify the tab shows correct count
		expect(credentialsTab?.textContent).toContain('2 / 2 selected');
	});

	it('should show credentials in a different tab', async () => {
		const status: SourceControlledFile[] = [
			{
				id: 'gTbbBkkYTnNyX1jD',
				name: 'My workflow 1',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
			{
				id: 'JIGKevgZagmJAnM6',
				name: 'My workflow 2',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
			{
				id: 'JIGKevgZagmJAnM6',
				name: 'My credential',
				type: 'credential',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
				updatedAt: '2024-09-20T14:42:51.968Z',
			},
		];

		sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

		const { getByTestId, getAllByTestId, getByText } = renderModal({
			pinia,
			props: {
				data: {
					eventBus,
					status,
				},
			},
		});

		// Wait for modal content to be visible
		await waitFor(() => {
			expect(getByText('Commit and push changes')).toBeInTheDocument();
		});

		await waitFor(() => {
			const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(workflows).toHaveLength(2);
		});

		const credentialsTab = getByTestId('source-control-push-modal-tab-credential');

		await userEvent.click(credentialsTab);

		const credentials = getAllByTestId('source-control-push-modal-file-checkbox');
		expect(credentials).toHaveLength(1);
		expect(credentials[0].parentElement).toHaveTextContent('My credential');
		// Credentials should be selected by default
		expect(credentials[0]).toBeChecked();
	});

	describe('Data Tables tab', () => {
		it('should have all data tables selected by default', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'workflow-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/workflow-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			// Switch to data tables tab
			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');
			await userEvent.click(dataTablesTab);

			await waitFor(() => {
				const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(dataTables).toHaveLength(2);
			});

			const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');

			// All data tables should be selected by default
			expect(dataTables[0]).toBeChecked();
			expect(dataTables[1]).toBeChecked();

			// Verify the tab shows correct count
			expect(dataTablesTab?.textContent).toContain('2 / 2 selected');
		});

		it('should show data tables in a different tab', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');

			await userEvent.click(dataTablesTab);

			const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(dataTables).toHaveLength(1);
			expect(dataTables[0].parentElement).toHaveTextContent('Customer Data');
			// Data tables should be selected by default
			expect(dataTables[0]).toBeChecked();
		});

		it('should toggle data table selection', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');
			await userEvent.click(dataTablesTab);

			await waitFor(() => {
				const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(dataTables).toHaveLength(2);
			});

			const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');

			// Both should be checked initially
			expect(dataTables[0]).toBeChecked();
			expect(dataTables[1]).toBeChecked();

			// Uncheck first data table
			await userEvent.click(dataTables[0]);
			expect(dataTables[0]).not.toBeChecked();
			expect(dataTables[1]).toBeChecked();

			// Check it again
			await userEvent.click(dataTables[0]);
			expect(dataTables[0]).toBeChecked();
			expect(dataTables[1]).toBeChecked();
		});

		it('should toggle all data tables with select-all button', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');
			await userEvent.click(dataTablesTab);

			await waitFor(() => {
				const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(dataTables).toHaveLength(2);
			});

			const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');

			// Both should be checked initially
			expect(dataTables[0]).toBeChecked();
			expect(dataTables[1]).toBeChecked();

			// Unselect all
			await userEvent.click(getByTestId('source-control-push-modal-toggle-all'));
			expect(dataTables[0]).not.toBeChecked();
			expect(dataTables[1]).not.toBeChecked();

			// Select all again
			await userEvent.click(getByTestId('source-control-push-modal-toggle-all'));
			expect(dataTables[0]).toBeChecked();
			expect(dataTables[1]).toBeChecked();
		});

		it('should filter data tables by name', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');
			await userEvent.click(dataTablesTab);

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(2);
			});

			await userEvent.type(getByTestId('source-control-push-search'), 'Customer');
			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
				expect(telemetry.track).toHaveBeenCalledWith('User searched workflows in commit modal', {
					search: 'Customer',
				});
			});
		});

		it('should include selected data tables in push payload', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
				{
					id: 'variables',
					name: 'variables',
					type: 'variables',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/variables.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const submitButton = getByTestId('source-control-push-modal-submit');
			const commitMessage = 'commit message';

			await userEvent.type(getByTestId('source-control-push-modal-commit'), commitMessage);

			expect(submitButton).not.toBeDisabled();
			await userEvent.click(submitButton);

			expect(sourceControlStore.pushWorkfolder).toHaveBeenCalledWith(
				expect.objectContaining({
					commitMessage,
					// Should include both data tables (auto-selected) and variables
					fileNames: expect.arrayContaining([
						expect.objectContaining({ id: 'dt-1', type: 'datatable' }),
						expect.objectContaining({ id: 'dt-2', type: 'datatable' }),
						expect.objectContaining({ id: 'variables', type: 'variables' }),
					]),
					acceptConflicts: true,
				}),
			);
		});

		it('should only push selected data tables when some are unchecked', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-1',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-1.json',
					updatedAt: '2024-09-20T10:30:00.000Z',
				},
				{
					id: 'dt-1',
					name: 'Customer Data',
					type: 'datatable',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'dt-2',
					name: 'Product Catalog',
					type: 'datatable',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/datatables/dt-2.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const workflows = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(workflows).toHaveLength(1);
			});

			const dataTablesTab = getByTestId('source-control-push-modal-tab-datatable');
			await userEvent.click(dataTablesTab);

			await waitFor(() => {
				const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(dataTables).toHaveLength(2);
			});

			const dataTables = getAllByTestId('source-control-push-modal-file-checkbox');

			// Uncheck second data table (dt-2 is displayed first due to sorting by updatedAt desc)
			await userEvent.click(dataTables[0]);

			const submitButton = getByTestId('source-control-push-modal-submit');
			const commitMessage = 'commit message';

			await userEvent.type(getByTestId('source-control-push-modal-commit'), commitMessage);

			expect(submitButton).not.toBeDisabled();
			await userEvent.click(submitButton);

			expect(sourceControlStore.pushWorkfolder).toHaveBeenCalledWith(
				expect.objectContaining({
					commitMessage,
					// Should only include dt-1, not dt-2
					fileNames: expect.arrayContaining([
						expect.objectContaining({ id: 'dt-1', type: 'datatable' }),
					]),
					acceptConflicts: true,
				}),
			);

			// Ensure dt-2 is NOT in the payload
			const callArgs = sourceControlStore.pushWorkfolder.mock.calls[0][0];
			const dt2InPayload = callArgs.fileNames.some((f: SourceControlledFile) => f.id === 'dt-2');
			expect(dt2InPayload).toBe(false);
		});
	});

	describe('filters', () => {
		it('should filter by name', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: 'My workflow 1',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'JIGKevgZagmJAnM6',
					name: 'My workflow 2',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(2);
			});

			await userEvent.type(getByTestId('source-control-push-search'), '1');
			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
				expect(telemetry.track).toHaveBeenCalledWith('User searched workflows in commit modal', {
					search: '1',
				});
			});
		});

		it('should filter by status', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: 'Created Workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
				{
					id: 'JIGKevgZagmJAnM6',
					name: 'Modified workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(2);
			});

			await userEvent.click(getByTestId('source-control-filter-dropdown'));

			expect(getByTestId('source-control-status-filter')).toBeVisible();

			await userEvent.click(getByTestId('source-control-status-filter'));

			const menu = getAllByTestId('source-control-status-filter-option')[0]
				.parentElement as HTMLElement;

			await userEvent.click(within(menu).getByText('New'));
			await waitFor(() => {
				const items = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(items[0].parentElement).toHaveTextContent('Created Workflow');
				expect(telemetry.track).toHaveBeenCalledWith('User filtered by status in commit modal', {
					status: 'created',
				});
			});
		});

		it('should build folder filter options in hierarchical sorted order', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-alpha',
					name: 'Alpha workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-alpha.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
					folderPath: ['Alpha'],
				},
				{
					id: 'wf-prod-root',
					name: 'Prod root workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-prod-root.json',
					updatedAt: '2024-09-20T10:32:40.000Z',
					folderPath: ['Prod'],
				},
				{
					id: 'wf-prod-billing',
					name: 'Prod billing workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-prod-billing.json',
					updatedAt: '2024-09-20T10:33:40.000Z',
					folderPath: ['Prod', 'Billing'],
				},
				{
					id: 'wf-prod-analytics',
					name: 'Prod analytics workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-prod-analytics.json',
					updatedAt: '2024-09-20T10:34:40.000Z',
					folderPath: ['Prod', 'Analytics'],
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getByTestId('source-control-filter-dropdown')).toBeInTheDocument();
			});

			await userEvent.click(getByTestId('source-control-filter-dropdown'));
			const folderSelect = getByTestId('source-control-folder-filter');
			const folderCombobox = within(folderSelect).getByRole('combobox');
			await userEvent.click(folderCombobox);

			const dropdownId = folderCombobox.getAttribute('aria-controls');
			expect(dropdownId).toBeTruthy();

			await waitFor(() => {
				const dropdown = document.getElementById(dropdownId as string);
				expect(dropdown).toBeInTheDocument();
				expect(within(dropdown as HTMLElement).getByText('Alpha')).toBeInTheDocument();
			});

			const dropdown = document.getElementById(dropdownId as string) as HTMLElement;
			const optionLabels = Array.from(dropdown.querySelectorAll('[role="option"]'))
				.map((option) => option.textContent?.trim() ?? '')
				.filter(Boolean);

			expect(optionLabels).toEqual(['Alpha', 'Prod', 'Prod / Analytics', 'Prod / Billing']);
		});

		it('keeps a workflow moved out of a folder visible when filtering by its source folder', async () => {
			// Moved from Production (prior) into Archive (current).
			const status: SourceControlledFile[] = [
				{
					id: 'wf-moved',
					name: 'Moved workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: true,
					file: '/home/user/.n8n/git/workflows/wf-moved.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
					folderPath: ['Archive'],
					remoteFolderPath: ['Production'],
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			});

			await userEvent.click(getByTestId('source-control-filter-dropdown'));
			const folderSelect = getByTestId('source-control-folder-filter');
			const folderCombobox = within(folderSelect).getByRole('combobox');
			await userEvent.click(folderCombobox);

			const dropdownId = folderCombobox.getAttribute('aria-controls');
			await waitFor(() => {
				const dropdown = document.getElementById(dropdownId as string);
				expect(within(dropdown as HTMLElement).getByText('Production')).toBeInTheDocument();
			});

			const dropdown = document.getElementById(dropdownId as string) as HTMLElement;
			await userEvent.click(within(dropdown).getByText('Production'));

			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
		});

		test.each([
			['credential', 'Credentials'],
			['workflow', 'Workflows'],
		])('should filter %s by project', async (entity, name) => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.availableProjects = projects as unknown as ProjectListItem[];
			projectsStore.searchProjects.mockResolvedValue({
				count: projects.length,
				data: projects as unknown as ProjectListItem[],
			});

			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: `My ${name} 1`,
					type: entity as SourceControlledFile['type'],
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
					owner: {
						type: projects[0].type,
						projectId: projects[0].id,
						projectName: projects[0].name as string,
					},
				},
				{
					id: 'JIGKevgZagmJAnM6',
					name: `My ${name} 1`,
					type: entity as SourceControlledFile['type'],
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
					owner: {
						type: projects[1].type,
						projectId: projects[1].id,
						projectName: projects[1].name as string,
					},
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, getByText, getByRole } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const tab = getByTestId(`source-control-push-modal-tab-${entity}`);
				expect(tab).toBeInTheDocument();
			});

			const tab = getByTestId(`source-control-push-modal-tab-${entity}`);

			await userEvent.click(tab);

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(2);
			});

			await userEvent.click(getByTestId('source-control-filter-dropdown'));

			expect(getByTestId('source-control-push-modal-project-search')).toBeVisible();

			await getDropdownItems(getByTestId('source-control-push-modal-project-search'));

			expect(getAllByTestId('project-sharing-info')).toHaveLength(2);

			await userEvent.click(getAllByTestId('project-sharing-info')[0]);

			expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			expect(getByRole('checkbox', { name: new RegExp(`My ${name} 1`) })).toBeInTheDocument();
		});

		it('should reset', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'JIGKevgZagmJAnM6',
					name: 'Modified workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/JIGKevgZagmJAnM6.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getAllByTestId, queryAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			});

			await userEvent.click(getByTestId('source-control-filter-dropdown'));

			expect(getByTestId('source-control-status-filter')).toBeVisible();

			await userEvent.click(
				within(getByTestId('source-control-status-filter')).getByRole('combobox'),
			);

			await waitFor(() =>
				expect(getAllByTestId('source-control-status-filter-option')[0]).toBeVisible(),
			);

			const menu = getAllByTestId('source-control-status-filter-option')[0]
				.parentElement as HTMLElement;

			await userEvent.click(within(menu).getByText('New'));
			await waitFor(() => {
				expect(queryAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(0);
				expect(getByTestId('source-control-filters-reset')).toBeInTheDocument();
			});

			await userEvent.click(getByTestId('source-control-filters-reset'));

			const items = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(items).toHaveLength(1);
		});
	});

	describe('owner filter scope check', () => {
		const ownerStatus: SourceControlledFile[] = [
			{
				id: 'wf-owner-filter',
				name: 'My workflow',
				type: 'workflow',
				status: 'created',
				location: 'local',
				conflict: false,
				file: '/home/user/.n8n/git/workflows/wf-owner-filter.json',
				updatedAt: '2024-09-20T10:31:40.000Z',
			},
		];

		const renderAndOpenOwnerFilter = async (ownerProjects: ProjectListItem[]) => {
			const projectsStore = mockedStore(useProjectsStore);
			projectsStore.searchProjects.mockResolvedValue({
				count: ownerProjects.length,
				data: ownerProjects,
			});

			sourceControlStore.getAggregatedStatus.mockResolvedValue(ownerStatus);

			const rendered = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status: ownerStatus,
					},
				},
			});

			await waitFor(() => {
				expect(rendered.getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(rendered.getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			});

			await userEvent.click(rendered.getByTestId('source-control-filter-dropdown'));
			await getDropdownItems(rendered.getByTestId('source-control-push-modal-project-search'));

			return rendered;
		};

		it('shows a project where a custom role grants the push scope', async () => {
			const ownerProjects = [
				{
					id: 'custom-role-project',
					name: 'Custom role project',
					type: 'team',
					role: 'project:customRole',
					scopes: ['sourceControl:push'],
				},
			] as unknown as ProjectListItem[];

			const { getAllByTestId } = await renderAndOpenOwnerFilter(ownerProjects);

			await waitFor(() => {
				const options = getAllByTestId('project-sharing-info');
				expect(options).toHaveLength(1);
				expect(options[0]).toHaveTextContent('Custom role project');
			});
		});

		it('hides a project whose role does not grant the push scope', async () => {
			const ownerProjects = [
				{
					id: 'viewer-project',
					name: 'Viewer project',
					type: 'team',
					role: 'project:viewer',
					scopes: ['workflow:read'],
				},
			] as unknown as ProjectListItem[];

			const { queryAllByTestId } = await renderAndOpenOwnerFilter(ownerProjects);

			await waitFor(() => {
				expect(queryAllByTestId('project-sharing-info')).toHaveLength(0);
			});
		});

		it('shows a project for an instance admin without a project relation', async () => {
			const ownerProjects = [
				{
					id: 'admin-no-relation-project',
					name: 'Admin no relation project',
					type: 'team',
					role: 'global:admin',
					scopes: ['sourceControl:push'],
				},
			] as unknown as ProjectListItem[];

			const { getAllByTestId } = await renderAndOpenOwnerFilter(ownerProjects);

			await waitFor(() => {
				const options = getAllByTestId('project-sharing-info');
				expect(options).toHaveLength(1);
				expect(options[0]).toHaveTextContent('Admin no relation project');
			});
		});
	});

	describe('workflow diff button', () => {
		beforeEach(() => {
			settingsStore.settings.enterprise.workflowDiffs = true;
			vi.clearAllMocks();
		});

		it('should render below the workflow diff overlay so the diff opens on top', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'workflow-1',
					name: 'Modified workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/workflow-1.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
			];
			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByRole } = renderModal({ pinia, props: { data: { eventBus, status } } });

			const defaultDialogOverlayZIndex = APP_Z_INDEXES.DIALOGS - 1;
			await waitFor(() => {
				expect(Number(getByRole('dialog').dataset.zIndex)).toBeLessThan(defaultDialogOverlayZIndex);
			});
		});

		it('should set workflowStatus url param when diff button is clicked for created workflow', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'workflow-2',
					name: 'New workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/workflow-2.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getByText, getAllByTestId } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getAllByTestId('source-control-push-modal-file-checkbox')).toHaveLength(1);
			});

			const compareButton = getByTestId('source-control-workflow-diff-button');
			await userEvent.click(compareButton);

			expect(mockRouterInstance.push).toHaveBeenCalledWith({
				query: expect.objectContaining({
					diff: 'workflow-2',
					workflowStatus: 'created',
					direction: 'push',
				}),
			});
		});
	});

	describe('Enter key behavior', () => {
		it('should trigger commit and push when Enter is pressed and submit is enabled', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: 'variables',
					type: 'variables',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getByTestId('source-control-push-modal-commit')).toBeInTheDocument();
			});

			const commitInput = getByTestId('source-control-push-modal-commit');
			const commitMessage = 'Test commit message';

			await userEvent.type(commitInput, commitMessage);

			expect(getByTestId('source-control-push-modal-submit')).not.toBeDisabled();

			await userEvent.type(commitInput, '{enter}');

			expect(sourceControlStore.pushWorkfolder).toHaveBeenCalledWith(
				expect.objectContaining({
					commitMessage,
					fileNames: expect.arrayContaining([status[0]]),
				}),
			);
		});

		it('should not trigger commit when Enter is pressed with empty commit message', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: 'variables',
					type: 'variables',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			const { getByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				expect(getByTestId('source-control-push-modal-commit')).toBeInTheDocument();
			});

			const commitInput = getByTestId('source-control-push-modal-commit');

			expect(getByTestId('source-control-push-modal-submit')).toBeDisabled();

			await userEvent.type(commitInput, '{enter}');

			expect(sourceControlStore.pushWorkfolder).not.toHaveBeenCalled();
		});

		it('should not trigger commit when Enter is pressed with no items selected', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'gTbbBkkYTnNyX1jD',
					name: 'My workflow',
					type: 'workflow',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/gTbbBkkYTnNyX1jD.json',
					updatedAt: '2024-09-20T10:31:40.000Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			mockRoute.name = 'SOME_OTHER_VIEW';
			mockRoute.params = { workflowId: 'differentId' };

			const { getByTestId, getAllByTestId, getByText } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						status,
					},
				},
			});

			// Wait for modal content to be visible
			await waitFor(() => {
				expect(getByText('Commit and push changes')).toBeInTheDocument();
			});

			await waitFor(() => {
				const files = getAllByTestId('source-control-push-modal-file-checkbox');
				expect(files).toHaveLength(1);
			});

			const commitInput = getByTestId('source-control-push-modal-commit');
			const commitMessage = 'Test commit message';

			const files = getAllByTestId('source-control-push-modal-file-checkbox');
			expect(files[0]).not.toBeChecked();

			await userEvent.type(commitInput, commitMessage);

			expect(getByTestId('source-control-push-modal-submit')).toBeDisabled();

			await userEvent.type(commitInput, '{enter}');

			expect(sourceControlStore.pushWorkfolder).not.toHaveBeenCalled();
		});
	});

	describe('localized labels', () => {
		afterEach(() => {
			setLanguage('en');
		});

		it('shows the resource notice and status filter options in the selected language', async () => {
			const status: SourceControlledFile[] = [
				{
					id: 'wf-modified',
					name: 'Modified workflow',
					type: 'workflow',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/home/user/.n8n/git/workflows/wf-modified.json',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
				{
					id: 'JIGKevgZagmJAnM6',
					name: 'variables',
					type: 'variables',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '',
					updatedAt: '2024-09-20T14:42:51.968Z',
				},
				{
					id: 'mappings',
					name: 'tags',
					type: 'tags',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/Users/raul/.n8n/git/tags.json',
					updatedAt: '2024-12-04T11:29:22.095Z',
				},
				{
					id: 'mappings-folders',
					name: 'folders',
					type: 'folders',
					status: 'modified',
					location: 'local',
					conflict: false,
					file: '/Users/raul/.n8n/git/folders.json',
					updatedAt: '2024-12-04T11:29:22.095Z',
				},
				{
					id: 'project-1',
					name: 'Team Project 1',
					type: 'project',
					status: 'created',
					location: 'local',
					conflict: false,
					file: '/projects/project-1.json',
					updatedAt: '2025-01-09T13:12:24.586Z',
				},
			];

			sourceControlStore.getAggregatedStatus.mockResolvedValue(status);

			i18nInstance.global.setLocaleMessage('de', {
				...i18nInstance.global.getLocaleMessage('en'),
				'generic.variable_plural': 'Variablen',
				'generic.tag_plural': 'Schlagwörter',
				'generic.folders_plural': 'Ordner',
				'generic.projects': 'Projekte',
				'settings.sourceControl.modals.push.changesToResources':
					'Änderungen an Variablen, Schlagwörtern, Ordnern und Projekten',
				'settings.sourceControl.modals.push.atLeastOneNewOrModified':
					'mindestens ein neues oder geändertes',
				'settings.sourceControl.status.modified': 'Geändert',
				'settings.sourceControl.status.deleted': 'Gelöscht',
			});
			setLanguage('de');

			const { getByRole, getByTestId, getAllByTestId } = renderModal({
				pinia,
				props: {
					data: {
						eventBus,
						// The modal starts empty and renders the notice once the onMounted load resolves.
						status: [],
					},
				},
			});

			await waitFor(() => {
				expect(getByRole('alert').textContent).toContain(
					'Änderungen an Variablen, Schlagwörtern, Ordnern und Projekten',
				);
			});

			const notice = getByRole('alert').textContent ?? '';
			for (const expected of [
				'Variablen: mindestens ein neues oder geändertes.',
				'Schlagwörter: mindestens ein neues oder geändertes.',
				'Ordner: mindestens ein neues oder geändertes.',
				'Projekte: mindestens ein neues oder geändertes.',
			]) {
				expect(notice).toContain(expected);
			}

			await userEvent.click(getByTestId('source-control-filter-dropdown'));
			expect(getByTestId('source-control-status-filter')).toBeVisible();

			await userEvent.click(
				within(getByTestId('source-control-status-filter')).getByRole('combobox'),
			);

			await waitFor(() => {
				expect(getAllByTestId('source-control-status-filter-option')[0]).toBeVisible();
			});

			const menu = getAllByTestId('source-control-status-filter-option')[0]
				.parentElement as HTMLElement;
			expect(within(menu).getByText('Geändert')).toBeInTheDocument();
			expect(within(menu).getByText('Gelöscht')).toBeInTheDocument();
		});
	});
});
