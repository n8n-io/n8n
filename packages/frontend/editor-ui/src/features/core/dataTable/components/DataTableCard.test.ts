import { createComponentRenderer } from '@/__tests__/render';
import { formatResourceListDate } from '@/app/components/layouts/resourceListColumns';
import DataTableCard from '@/features/core/dataTable/components/DataTableCard.vue';
import type { DataTableResource } from '@/features/core/dataTable/types';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

vi.mock('@/features/collaboration/projects/projects.store');

vi.mock('vue-router', async () => {
	const { reactive } = await import('vue');
	const mockRoute = reactive({
		params: {
			projectId: '1',
			id: '1',
		},
		query: {},
	});

	const push = vi.fn();
	const resolve = vi.fn().mockReturnValue({ href: '/projects/1/datatables/1' });
	return {
		useRouter: vi.fn().mockReturnValue({
			push,
			resolve,
		}),
		useRoute: vi.fn(() => mockRoute),
		RouterLink: vi.fn(),
	};
});

const DEFAULT_DATA_TABLE: DataTableResource = {
	id: '1',
	name: 'Test Data Table',
	sizeBytes: 1024,
	columns: [],
	createdAt: new Date().toISOString(),
	updatedAt: new Date().toISOString(),
	resourceType: 'dataTable',
	projectId: '1',
} as const satisfies DataTableResource;

const renderComponent = createComponentRenderer(DataTableCard, {
	props: {
		dataTable: DEFAULT_DATA_TABLE,
		schemaReadOnly: false,
		showOwnershipBadge: false,
	},
	global: {
		stubs: {
			N8nLink: {
				template: '<a :href="href" data-test-id="data-table-card-link"><slot /></a>',
				props: ['to'],
				computed: {
					href() {
						// Generate href from the route object
						if (this.to && typeof this.to === 'object') {
							return `/projects/${this.to.params.projectId}/datatables/${this.to.params.id}`;
						}
						return '#';
					},
				},
			},
			TimeAgo: {
				template: '<span>just now</span>',
			},
			ProjectCardBadge: {
				template: '<div data-test-id="project-card-badge" />',
			},
		},
	},
});

describe('DataTableCard', () => {
	let dataTableStore: MockedStore<typeof useDataTableStore>;

	beforeEach(async () => {
		createTestingPinia();
		dataTableStore = mockedStore(useDataTableStore);
		// @ts-expect-error partial data match
		dataTableStore.projectPermissions = {
			dataTable: {
				delete: true,
				update: true,
			},
		};
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('should render data table info correctly', () => {
		const { getByTestId, queryByTestId } = renderComponent();
		expect(queryByTestId('data-table-card-icon')).not.toBeInTheDocument();
		expect(getByTestId('data-table-card-name')).toHaveTextContent(DEFAULT_DATA_TABLE.name);
		expect(getByTestId('data-table-card-column-count')).toBeInTheDocument();
		expect(getByTestId('data-table-card-last-updated')).toHaveTextContent('just now');
		expect(getByTestId('data-table-card-created')).toHaveTextContent(
			formatResourceListDate(DEFAULT_DATA_TABLE.createdAt),
		);
	});

	it('should not render a read-only badge when the table structure is locked', () => {
		const { queryByText } = renderComponent({
			props: {
				schemaReadOnly: true,
			},
		});
		expect(queryByText('Read only')).not.toBeInTheDocument();
	});

	it('should render correct route to data table details', () => {
		const wrapper = renderComponent();
		const link = wrapper.getByTestId('data-table-card-link');
		expect(link).toBeInTheDocument();
		expect(link).toHaveAttribute(
			'href',
			`/projects/${DEFAULT_DATA_TABLE.projectId}/datatables/${DEFAULT_DATA_TABLE.id}`,
		);
	});

	it('should display column count information', () => {
		const { getByTestId } = renderComponent();
		const columnCountElement = getByTestId('data-table-card-column-count');
		expect(columnCountElement).toBeInTheDocument();
		expect(columnCountElement).toHaveTextContent(`${DEFAULT_DATA_TABLE.columns.length + 1}`);
	});

	describe('card link styling', () => {
		// Use the real N8nLink so the test sees the classes that it applies to the card content.
		const renderWithRealLink = createComponentRenderer(DataTableCard, {
			props: {
				dataTable: DEFAULT_DATA_TABLE,
				schemaReadOnly: false,
				showOwnershipBadge: false,
			},
			global: {
				stubs: {
					N8nRoute: {
						template: '<a><slot /></a>',
						props: ['to'],
					},
					TimeAgo: {
						template: '<span>just now</span>',
					},
					ProjectCardBadge: {
						template: '<div data-test-id="project-card-badge" />',
					},
				},
			},
		});

		it('should not underline the card content', () => {
			const { getByTestId } = renderWithRealLink();
			const name = getByTestId('data-table-card-name');
			const link = getByTestId('data-table-card-link');

			expect(link).toContainElement(name);
			const underlined = link.querySelectorAll('[class*="-underline"]');
			expect(underlined).toHaveLength(0);
		});
	});

	describe('ownership badge', () => {
		beforeEach(() => {
			vi.mocked(useProjectsStore).mockReturnValue({
				personalProject: { id: 'personal-project-id' },
			} as ReturnType<typeof useProjectsStore>);
		});

		it('should not render ownership badge when showOwnershipBadge is false', () => {
			const { queryByTestId } = renderComponent({ props: { showOwnershipBadge: false } });
			expect(queryByTestId('project-card-badge')).not.toBeInTheDocument();
		});

		it('should render ownership badge when showOwnershipBadge is true', () => {
			const { getByTestId } = renderComponent({ props: { showOwnershipBadge: true } });
			expect(getByTestId('project-card-badge')).toBeInTheDocument();
		});
	});
});
