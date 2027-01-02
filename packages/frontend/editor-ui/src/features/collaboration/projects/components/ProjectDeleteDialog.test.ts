import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import { mockedStore } from '@/__tests__/utils';
import ProjectDeleteDialog from './ProjectDeleteDialog.vue';
import { createTestProject } from '../__tests__/utils';
import { useProjectsStore } from '../projects.store';

const collections = vi.hoisted(() => ({ enabled: false }));

vi.mock('@/features/shared/knowledge/useCollectionsAvailability', async () => {
	const { computed } = await import('vue');
	return { useIsCollectionsEnabled: () => computed(() => collections.enabled) };
});

const renderComponent = createComponentRenderer(ProjectDeleteDialog);

const currentProject = createTestProject({
	id: 'xyz123',
	name: 'Test',
});

describe('ProjectDeleteDialog', () => {
	let user: ReturnType<typeof userEvent.setup>;

	beforeEach(() => {
		collections.enabled = false;
		user = userEvent.setup();

		createTestingPinia();
		const projectsStore = mockedStore(useProjectsStore);
		projectsStore.searchProjects.mockResolvedValue({ count: 0, data: [] });
		projectsStore.globalProjectPermissions = { list: true };
	});

	it('should render the dialog with correct title and content when project is empty', async () => {
		const { findByRole, getByRole, queryAllByRole } = renderComponent({
			props: {
				currentProject,
				modelValue: true,
				resourceCounts: {
					credentials: 0,
					workflows: 0,
					dataTables: 0,
				},
			},
		});

		const dialog = await findByRole('dialog');
		expect(dialog).toBeInTheDocument();
		expect(getByRole('heading', { name: 'Delete "Test" Project?' })).toBeInTheDocument();
		expect(queryAllByRole('radio')).toHaveLength(0);
		expect(getByRole('button', { name: 'Delete this project' })).toBeEnabled();
	});

	it('should render the dialog with correct title and content when project is not empty', async () => {
		const { findByRole, getByRole, getAllByRole, getByTestId, queryByTestId, emitted } =
			renderComponent({
				props: {
					currentProject,
					modelValue: true,
					resourceCounts: {
						credentials: 0,
						workflows: 1,
						dataTables: 0,
					},
				},
			});

		const dialog = await findByRole('dialog');
		expect(dialog).toBeInTheDocument();
		expect(getByRole('heading', { name: 'Delete "Test" Project?' })).toBeInTheDocument();
		expect(getByRole('button', { name: 'Delete this project' })).toBeDisabled();

		expect(getAllByRole('radio')).toHaveLength(2);

		await user.click(getAllByRole('radio')[0]);
		expect(getByTestId('project-sharing-select')).toBeVisible();
		expect(queryByTestId('project-delete-confirm-input')).not.toBeInTheDocument();
		expect(getByRole('button', { name: 'Delete this project' })).toBeDisabled();

		await user.click(getAllByRole('radio')[1]);
		expect(queryByTestId('project-sharing-select')).not.toBeInTheDocument();
		expect(getByTestId('project-delete-confirm-input')).toBeVisible();
		expect(getByRole('button', { name: 'Delete this project' })).toBeDisabled();

		await user.type(getByTestId('project-delete-confirm-input'), 'delete all data');
		expect(getByRole('button', { name: 'Delete this project' })).toBeEnabled();

		await user.click(getByRole('button', { name: 'Delete this project' }));
		expect(emitted()).toHaveProperty('confirmDelete');
	});

	it.each([
		{
			enabled: true,
			message: 'What should we do with its workflows, credentials, data tables and collections?',
			transfer:
				'Transfer its workflows, credentials, data tables and collections to another project or user',
			wipe: 'Delete its workflows, credentials, data tables and collections',
		},
		{
			enabled: false,
			message: 'What should we do with its workflows, credentials and data tables?',
			transfer: 'Transfer its workflows, credentials and data tables to another project or user',
			wipe: 'Delete its workflows, credentials and data tables',
		},
	])(
		'should list collections in the texts only when collections are on (enabled: $enabled)',
		async (testCase) => {
			collections.enabled = testCase.enabled;

			const { findByText, getByText } = renderComponent({
				props: {
					currentProject,
					modelValue: true,
					resourceCounts: { credentials: 0, workflows: 1, dataTables: 0 },
				},
			});

			expect(await findByText(testCase.message, { exact: false })).toBeInTheDocument();
			expect(getByText(testCase.transfer)).toBeInTheDocument();
			expect(getByText(testCase.wipe)).toBeInTheDocument();
		},
	);

	it.each([
		{
			enabled: true,
			message: 'There are no workflows, credentials, data tables, or collections in this project.',
		},
		{
			enabled: false,
			message: 'There are no workflows, credentials, or data tables in this project.',
		},
	])(
		'should list collections in the empty message only when collections are on (enabled: $enabled)',
		async (testCase) => {
			collections.enabled = testCase.enabled;

			const { findByText } = renderComponent({
				props: {
					currentProject,
					modelValue: true,
					resourceCounts: { credentials: 0, workflows: 0, dataTables: 0 },
				},
			});

			expect(await findByText(testCase.message, { exact: false })).toBeInTheDocument();
		},
	);

	it('should list collections in the texts when the project has collections and collections are off', async () => {
		const { findByText, getByText } = renderComponent({
			props: {
				currentProject,
				modelValue: true,
				resourceCounts: { credentials: 0, workflows: 0, dataTables: 0, collections: 1 },
			},
		});

		expect(
			await findByText(
				'What should we do with its workflows, credentials, data tables and collections?',
				{ exact: false },
			),
		).toBeInTheDocument();
		expect(
			getByText(
				'Transfer its workflows, credentials, data tables and collections to another project or user',
			),
		).toBeInTheDocument();
	});

	it('should offer the transfer when the project has only collections', async () => {
		collections.enabled = true;

		const { findByText } = renderComponent({
			props: {
				currentProject,
				modelValue: true,
				resourceCounts: { credentials: 0, workflows: 0, dataTables: 0, collections: 1 },
			},
		});

		expect(
			await findByText(
				'Transfer its workflows, credentials, data tables and collections to another project or user',
			),
		).toBeInTheDocument();
	});
});
