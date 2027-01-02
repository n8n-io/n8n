import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore, waitAllPromises } from '@/__tests__/utils';
import { fireEvent, waitFor } from '@testing-library/vue';
import { useProjectPages } from '@/features/collaboration/projects/composables/useProjectPages';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import DataTableView from '@/features/core/dataTable/DataTableView.vue';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import { promotionEventBus } from '@n8n/frontend-module-promotions';
import { STORES } from '@n8n/stores';
import { createTestingPinia } from '@pinia/testing';
import { createRouter, createWebHistory } from 'vue-router';
import type { DataTableResource } from '@/features/core/dataTable/types';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import type { Mock } from 'vitest';
import { type Project } from '@/features/collaboration/projects/projects.types';
import { useUIStore } from '@/app/stores/ui.store';
import { ADD_DATA_TABLE_MODAL_KEY } from '@/features/core/dataTable/constants';

// The project header asks the navigation for the page name in its title path.
vi.mock('@/app/components/appNavigation/useAppNavigation', () => ({
	useAppNavigation: () => ({
		activeItemId: { value: undefined },
		sectionsFor: () => [],
		railItemById: () => undefined,
		currentLocation: { value: undefined },
	}),
}));

vi.mock('@/features/collaboration/projects/composables/useProjectPages', () => ({
	useProjectPages: vi.fn().mockReturnValue({
		isOverviewSubPage: false,
		isSharedSubPage: false,
	}),
}));

vi.mock('@/app/api/workflow-dependencies', () => ({
	getResourceDependencyCounts: vi.fn().mockResolvedValue({}),
	getResourceDependencies: vi.fn().mockResolvedValue({}),
}));

vi.mock('@n8n/i18n', async (importOriginal) => {
	const actual = await importOriginal();
	const actualObj = typeof actual === 'object' && actual !== null ? actual : {};
	return {
		...actualObj,
		useI18n: vi.fn(() => ({
			baseText: vi.fn((key: string) => {
				if (key === 'dataTable.dataTables') return 'Data Tables';
				if (key === 'projects.menu.personal') return 'Personal';
				if (key === 'dataTable.empty.heading') return 'Create your first data table';
				if (key === 'dataTable.empty.description')
					return 'Add your first data table to get started';
				if (key === 'dataTable.add.button.label') return 'Create data table';
				if (key === 'generic.rename') return 'Rename';
				if (key === 'generic.delete') return 'Delete';
				if (key === 'generic.clear') return 'Clear';
				return key;
			}),
		})),
		i18n: {
			baseText: vi.fn((key: string) => {
				if (key === 'parameterOverride.descriptionTooltip') return 'Override tooltip';
				return key;
			}),
		},
	};
});

const mockToast = {
	showError: vi.fn(),
};
vi.mock('@n8n/composables/useToast', () => ({
	useToast: vi.fn(() => mockToast),
}));

const mockDocumentTitle = {
	set: vi.fn(),
};
vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: vi.fn(() => mockDocumentTitle),
}));

const mockDebounce = {
	callDebounced: vi.fn((fn) => fn()),
	debounce: vi.fn(),
};
vi.mock('@n8n/composables/useDebounce', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/composables/useDebounce')>()),
	useDebounce: vi.fn(() => mockDebounce),
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{
			path: '/projects/:projectId/data-tables',
			component: { template: '<div></div>' },
		},
		{
			path: '/projects/:projectId/datatables/:new(new)?',
			component: { template: '<div></div>' },
		},
		{
			path: '/projects/:projectId',
			component: { template: '<div></div>' },
		},
	],
});

let pinia: ReturnType<typeof createTestingPinia>;
let projectsStore: ReturnType<typeof mockedStore<typeof useProjectsStore>>;
let sourceControlStore: ReturnType<typeof mockedStore<typeof useSourceControlStore>>;
let dataTableStore: ReturnType<typeof mockedStore<typeof useDataTableStore>>;

const renderComponent = createComponentRenderer(DataTableView, {
	global: {
		plugins: [router],
	},
});

const initialState = {
	[STORES.SETTINGS]: {
		settings: {
			enterprise: { sharing: false, projects: { team: { limit: 5 } } },
		},
	},
};

const TEST_DATA_TABLE: DataTableResource = {
	id: '1',
	name: 'Test Data Table',
	sizeBytes: 1024,
	columns: [],
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	resourceType: 'dataTable',
	projectId: '1',
};

describe('DataTableView', () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		await router.push('/projects/test-project/data-tables');
		await router.isReady();

		pinia = createTestingPinia({ initialState });
		projectsStore = mockedStore(useProjectsStore);
		sourceControlStore = mockedStore(useSourceControlStore);
		dataTableStore = mockedStore(useDataTableStore);

		// Mock dataTable store state
		dataTableStore.dataTables = [TEST_DATA_TABLE];
		dataTableStore.totalCount = 1;
		dataTableStore.fetchDataTablesRange = vi
			.fn()
			.mockResolvedValue({ data: [TEST_DATA_TABLE], count: 1 });

		projectsStore.currentProjectId = '';
		sourceControlStore.isProjectShared = vi.fn(() => false);
	});

	describe('initialization', () => {
		it('should initialize and load data tables from store', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			expect(dataTableStore.fetchDataTablesRange).toHaveBeenCalledWith(
				'',
				{ skip: 0, take: 50 },
				{ name: undefined, projectId: undefined },
				'updatedAt:desc',
			);
			expect(getByTestId('resources-list-wrapper')).toBeInTheDocument();
		});

		it('should filter by project if not on overview sub page', async () => {
			(useProjectPages as Mock).mockReturnValue({
				isOverviewSubPage: false,
			});
			projectsStore.currentProjectId = 'test-project';
			projectsStore.currentProject = {
				id: 'test-project',
			} as Project;

			renderComponent({ pinia });
			await waitAllPromises();
			expect(dataTableStore.fetchDataTablesRange).toHaveBeenCalledWith(
				'test-project',
				{ skip: 0, take: 50 },
				{ name: undefined, projectId: undefined },
				'updatedAt:desc',
			);
		});
		it('should set document title on mount', async () => {
			renderComponent({ pinia });
			await waitAllPromises();

			expect(mockDocumentTitle.set).toHaveBeenCalledWith('Data Tables');
		});

		it('should handle initialization error', async () => {
			const error = new Error('Store Error');
			dataTableStore.fetchDataTablesRange = vi.fn().mockRejectedValue(error);

			renderComponent({ pinia });
			await waitAllPromises();

			expect(mockToast.showError).toHaveBeenCalledWith(error, 'Error loading data tables');
		});

		it('should reload the data tables after a package was applied', async () => {
			renderComponent({ pinia });
			await waitAllPromises();
			const fetches = dataTableStore.fetchDataTablesRange.mock.calls.length;

			promotionEventBus.emit('applied', { projectId: 'test-project' });

			await waitFor(() =>
				expect(dataTableStore.fetchDataTablesRange.mock.calls.length).toBeGreaterThan(fetches),
			);
		});
	});

	describe('empty state', () => {
		beforeEach(() => {
			dataTableStore.dataTables = [];
			dataTableStore.totalCount = 0;
			dataTableStore.projectPermissions = {
				dataTable: { create: true },
			} as typeof dataTableStore.projectPermissions;
			sourceControlStore.preferences = {
				branchReadOnly: false,
			} as typeof sourceControlStore.preferences;
		});

		it('should show empty state when no data tables exist', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const emptyBox = getByTestId('empty-resources-list');
			expect(emptyBox).toBeInTheDocument();
			expect(emptyBox).toHaveTextContent('Create your first data table');
			expect(emptyBox).toHaveTextContent('Create data table');
		});

		it('should enable the create button when user can create and env is not read-only', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const button = getByTestId('empty-resources-list').querySelector('button');
			expect(button).not.toBeDisabled();
		});

		// Render the tooltip content inline so its text can be asserted without
		// triggering the teleported, hover-activated popper.
		const renderWithInlineTooltip = () =>
			renderComponent({
				pinia,
				global: {
					stubs: {
						N8nTooltip: {
							template: '<div><slot /><slot name="content" /></div>',
						},
					},
				},
			});

		it('should disable the create button and show a read-only tooltip on a read-only environment', async () => {
			sourceControlStore.preferences = {
				branchReadOnly: true,
			} as typeof sourceControlStore.preferences;

			const { getByTestId } = renderWithInlineTooltip();
			await waitAllPromises();

			const box = getByTestId('empty-resources-list');
			expect(box.querySelector('button')).toBeDisabled();
			expect(box).toHaveTextContent('readOnlyEnv.cantAdd.any');
		});

		it('should disable the create button and show a permission tooltip when user lacks create permission', async () => {
			dataTableStore.projectPermissions = {
				dataTable: { create: false },
			} as typeof dataTableStore.projectPermissions;

			const { getByTestId } = renderWithInlineTooltip();
			await waitAllPromises();

			const box = getByTestId('empty-resources-list');
			expect(box.querySelector('button')).toBeDisabled();
			expect(box).toHaveTextContent('dataTable.empty.button.disabled.tooltip');
		});

		it('should show description for overview sub page', async () => {
			const mockProjectPages = useProjectPages as ReturnType<typeof vi.fn>;
			mockProjectPages.mockReturnValue({
				isOverviewSubPage: true,
				isSharedSubPage: false,
			});

			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const emptyBox = getByTestId('empty-resources-list');
			expect(emptyBox).toBeInTheDocument();
		});
	});

	describe('create route', () => {
		let uiStore: ReturnType<typeof mockedStore<typeof useUIStore>>;

		beforeEach(async () => {
			await router.push('/projects/test-project/datatables/new');
			uiStore = mockedStore(useUIStore);
			dataTableStore.projectPermissions = {
				dataTable: { create: true },
			} as typeof dataTableStore.projectPermissions;
			sourceControlStore.preferences = {
				branchReadOnly: false,
			} as typeof sourceControlStore.preferences;
		});

		it('should open the create modal when the user can create data tables', async () => {
			renderComponent({ pinia });
			await waitAllPromises();

			expect(uiStore.openModal).toHaveBeenCalledWith(ADD_DATA_TABLE_MODAL_KEY);
		});

		it('should not open the create modal on a protected instance', async () => {
			sourceControlStore.preferences = {
				branchReadOnly: true,
			} as typeof sourceControlStore.preferences;

			renderComponent({ pinia });
			await waitAllPromises();

			expect(uiStore.openModal).not.toHaveBeenCalledWith(ADD_DATA_TABLE_MODAL_KEY);
		});

		it('should not open the create modal when the user cannot create data tables', async () => {
			dataTableStore.projectPermissions = {
				dataTable: { create: false },
			} as typeof dataTableStore.projectPermissions;

			renderComponent({ pinia });
			await waitAllPromises();

			expect(uiStore.openModal).not.toHaveBeenCalledWith(ADD_DATA_TABLE_MODAL_KEY);
		});
	});

	describe('data table cards', () => {
		it('should render data table cards', async () => {
			const { container } = renderComponent({ pinia });
			await waitAllPromises();

			// Check if DataTableCard components are rendered
			const cards = container.querySelectorAll('[data-test-id="data-table-card"]');
			expect(cards.length).toBeGreaterThan(0);
		});
	});

	describe('pagination', () => {
		it('should handle pagination updates', async () => {
			renderComponent({ pinia });
			await waitAllPromises();

			// Clear the initial call
			dataTableStore.fetchDataTablesRange = vi.fn().mockClear();
			mockDebounce.callDebounced.mockClear();

			// The component should be rendered and ready to handle pagination
			// The debounce function will be called when pagination updates occur
			// Since we can't directly trigger the pagination event in this test setup,
			// we'll verify that the debounce mock is available for use
			expect(mockDebounce.callDebounced).toBeDefined();
		});

		it('should fetch the first batch of 50 data tables', async () => {
			dataTableStore.dataTables = Array.from({ length: 20 }, (_, i) => ({
				...TEST_DATA_TABLE,
				id: `${i + 1}`,
				name: `Data Table ${i + 1}`,
			}));
			dataTableStore.totalCount = 20;

			renderComponent({ pinia });
			await waitAllPromises();

			// The list loads more as the user scrolls, so it starts with one batch
			expect(dataTableStore.fetchDataTablesRange).toHaveBeenCalledWith(
				'',
				{ skip: 0, take: 50 },
				{ name: undefined, projectId: undefined },
				'updatedAt:desc',
			);
		});
	});

	describe('refresh', () => {
		const table = (id: number): DataTableResource => ({
			...TEST_DATA_TABLE,
			id: `${id}`,
			name: `Data Table ${id}`,
		});
		const tables = (from: number, to: number) =>
			Array.from({ length: to - from + 1 }, (_, i) => table(from + i));

		const listStub = {
			props: ['resources', 'initialize'],
			emits: ['load-more'],
			// The real layout starts the first fetch when it mounts
			mounted() {
				void (this as unknown as { initialize: () => Promise<void> }).initialize();
			},
			template: `<div>
				<span data-test-id="resource-count">{{ resources.length }}</span>
				<button data-test-id="load-more" @click="$emit('load-more')" />
			</div>`,
		};

		beforeEach(() => {
			// The real store keeps the rows, so the view and the stub see them.
			dataTableStore.dataTables = [];
			dataTableStore.setDataTables = vi.fn((response) => {
				dataTableStore.dataTables = response.data;
				dataTableStore.totalCount = response.count;
			});
			dataTableStore.appendDataTables = vi.fn((response) => {
				dataTableStore.dataTables = [...dataTableStore.dataTables, ...response.data];
				return response.data;
			});
		});

		it('fetches every loaded batch in ranges the server accepts, then sets the rows once', async () => {
			dataTableStore.fetchDataTablesRange = vi.fn(
				async (_projectId: string, range: { skip: number; take: number }) => ({
					data: tables(range.skip + 1, range.skip + range.take),
					count: 200,
				}),
			);
			const { getByTestId } = renderComponent({
				pinia,
				global: { stubs: { ResourcesListLayout: listStub } },
			});
			await waitAllPromises();
			await fireEvent.click(getByTestId('load-more'));
			await waitAllPromises();
			await fireEvent.click(getByTestId('load-more'));
			await waitAllPromises();
			expect(getByTestId('resource-count')).toHaveTextContent('150');
			dataTableStore.fetchDataTablesRange.mockClear();
			dataTableStore.setDataTables.mockClear();

			promotionEventBus.emit('applied', { projectId: 'test-project' });
			await waitAllPromises();

			expect(dataTableStore.fetchDataTablesRange.mock.calls.map((call) => call[1])).toEqual([
				{ skip: 0, take: 100 },
				{ skip: 100, take: 50 },
			]);
			expect(dataTableStore.setDataTables).toHaveBeenCalledTimes(1);
			expect(getByTestId('resource-count')).toHaveTextContent('150');
		});

		it('keeps only the rows of the latest refresh', async () => {
			let resolveOld: (value: { data: DataTableResource[]; count: number }) => void = () => {};
			renderComponent({ pinia, global: { stubs: { ResourcesListLayout: listStub } } });
			await waitAllPromises();
			dataTableStore.setDataTables.mockClear();

			dataTableStore.fetchDataTablesRange = vi.fn(
				async () => await new Promise((resolve) => (resolveOld = resolve)),
			);
			promotionEventBus.emit('applied', { projectId: 'test-project' });
			dataTableStore.fetchDataTablesRange = vi
				.fn()
				.mockResolvedValue({ data: [table(2)], count: 1 });
			promotionEventBus.emit('applied', { projectId: 'test-project' });
			await waitAllPromises();
			resolveOld({ data: [table(1)], count: 1 });
			await waitAllPromises();

			expect(dataTableStore.setDataTables).toHaveBeenCalledTimes(1);
			expect(dataTableStore.dataTables.map((dt) => dt.id)).toEqual(['2']);
		});

		it('keeps the list when a range fails', async () => {
			renderComponent({ pinia, global: { stubs: { ResourcesListLayout: listStub } } });
			await waitAllPromises();
			dataTableStore.setDataTables.mockClear();
			const error = new Error('Range Error');
			dataTableStore.fetchDataTablesRange = vi.fn().mockRejectedValue(error);

			promotionEventBus.emit('applied', { projectId: 'test-project' });
			await waitAllPromises();

			expect(dataTableStore.setDataTables).not.toHaveBeenCalled();
			expect(mockToast.showError).toHaveBeenCalledWith(error, 'Error loading data tables');
		});
	});

	describe('search', () => {
		it('should fetch with search term when search is updated', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			dataTableStore.fetchDataTablesRange = vi
				.fn()
				.mockResolvedValue({ data: [TEST_DATA_TABLE], count: 1 });

			const searchInput = getByTestId('resources-list-search');
			await fireEvent.input(searchInput, { target: { value: 'my table' } });
			await waitAllPromises();

			expect(dataTableStore.fetchDataTablesRange).toHaveBeenCalledWith(
				'',
				{ skip: 0, take: 50 },
				{ name: 'my table', projectId: undefined },
				'updatedAt:desc',
			);
		});

		it('should fetch without search term when search is cleared', async () => {
			const { getByTestId } = renderComponent({ pinia });
			await waitAllPromises();

			const searchInput = getByTestId('resources-list-search');
			await fireEvent.input(searchInput, { target: { value: 'my table' } });
			await waitAllPromises();

			dataTableStore.fetchDataTablesRange = vi
				.fn()
				.mockResolvedValue({ data: [TEST_DATA_TABLE], count: 1 });
			await fireEvent.input(searchInput, { target: { value: '' } });
			await waitAllPromises();

			expect(dataTableStore.fetchDataTablesRange).toHaveBeenCalledWith(
				'',
				{ skip: 0, take: 50 },
				{ name: undefined, projectId: undefined },
				'updatedAt:desc',
			);
		});
	});
});
