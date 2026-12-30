import { createTestingPinia } from '@pinia/testing';
import { mockedStore } from '@n8n/frontend-test-utils';
import { STORES } from '@n8n/stores';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import { ADD_DATA_TABLE_MODAL_KEY } from '@/features/core/dataTable/constants';
import { useDataTableStore } from '@/features/core/dataTable/dataTable.store';
import type { DataTable } from '@/features/core/dataTable/dataTable.types';
import AddDataTableModal from '@/features/core/dataTable/components/AddDataTableModal.vue';

vi.mock('vue-router', () => ({
	useRoute: () => ({
		params: { projectId: 'proj-1' },
	}),
	useRouter: () => ({
		push: vi.fn(),
		replace: vi.fn(),
	}),
}));

const renderModal = createComponentRenderer(AddDataTableModal, {
	props: { modalName: ADD_DATA_TABLE_MODAL_KEY },
});

const createdTable: DataTable = {
	id: 'dt-1',
	name: 'People',
	projectId: 'proj-1',
	sizeBytes: 0,
	columns: [],
	createdAt: '2024-01-01T00:00:00.000Z',
	updatedAt: '2024-01-01T00:00:00.000Z',
};

const uploadResponse = {
	id: 'file-1',
	originalName: 'people.csv',
	rowCount: 2,
	columnCount: 2,
	columns: [
		{ name: 'age', type: 'number', compatibleTypes: ['number', 'string'] },
		{ name: 'active', type: 'boolean', compatibleTypes: ['boolean'] },
	],
};

async function openCsvColumnReview() {
	const pinia = createTestingPinia({
		initialState: {
			[STORES.UI]: {
				modalStateById: { [ADD_DATA_TABLE_MODAL_KEY]: { open: true } },
			},
		},
	});
	const dataTableStore = mockedStore(useDataTableStore);
	dataTableStore.uploadCsvFile.mockResolvedValue(uploadResponse);
	dataTableStore.createDataTable.mockResolvedValue(createdTable);

	renderModal({ pinia });
	const user = userEvent.setup();

	await user.type(await screen.findByTestId('data-table-name-input-select'), 'People');
	await user.click(screen.getByTestId('import-csv-option'));

	const fileInput = document.querySelector('input[type="file"]');
	if (!(fileInput instanceof HTMLInputElement)) {
		throw new Error('CSV file input is missing');
	}
	await user.upload(
		fileInput,
		new File(['age,active\n1,true'], 'people.csv', { type: 'text/csv' }),
	);

	await waitFor(() => {
		expect(screen.getByTestId('proceed-from-select-button')).toBeEnabled();
	});
	await user.click(screen.getByTestId('proceed-from-select-button'));
	await screen.findByTestId('column-type-0');

	return { user, dataTableStore };
}

const typeSelect = (index: number) => screen.getByTestId(`column-type-${index}`);

describe('AddDataTableModal', () => {
	it('submits the column type the user picks over the inferred CSV type', async () => {
		const { user, dataTableStore } = await openCsvColumnReview();

		expect(typeSelect(0)).toHaveTextContent('Number');
		await user.click(typeSelect(0));
		const listbox = await screen.findByRole('listbox');
		await user.click(within(listbox).getByRole('option', { name: 'String' }));

		await waitFor(() => {
			expect(typeSelect(0)).toHaveTextContent('String');
		});
		await user.click(screen.getByTestId('confirm-add-data-table-button'));

		expect(dataTableStore.createDataTable).toHaveBeenCalledWith(
			'People',
			'proj-1',
			[
				{ name: 'age', type: 'string' },
				{ name: 'active', type: 'boolean' },
			],
			'file-1',
			true,
		);
	});

	it('disables the column type select for an excluded column and for a column with one type', async () => {
		const { user } = await openCsvColumnReview();

		expect(typeSelect(1)).toHaveAttribute('data-disabled');
		await user.click(typeSelect(1));
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

		expect(typeSelect(0)).not.toHaveAttribute('data-disabled');
		await user.click(typeSelect(0));
		const listbox = await screen.findByRole('listbox');
		expect(listbox).toBeVisible();
		await user.click(within(listbox).getByRole('option', { name: 'Number' }));
		await waitFor(() => {
			expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
		});

		await user.click(screen.getByTestId('column-include-0'));
		await waitFor(() => {
			expect(typeSelect(0)).toHaveAttribute('data-disabled');
		});
		await user.click(typeSelect(0));
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});
});
