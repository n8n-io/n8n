import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, h } from 'vue';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { fetchAssistantUsageUsers } from '@/features/ai/instanceAi/assistantUsage.api';
import AssistantUsageUsersTable from '@/features/ai/instanceAi/components/usage/AssistantUsageUsersTable.vue';

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('@/features/ai/instanceAi/assistantUsage.api', () => ({
	fetchAssistantUsageUsers: vi.fn(),
}));

// The stub sends the page and page size changes that the pagination of the real table sends.
vi.mock('@n8n/design-system/legacy', async (importOriginal) => ({
	...(await importOriginal()),
	N8nDataTableServer: defineComponent({
		emits: ['update:page', 'update:itemsPerPage', 'update:sortBy'],
		setup(_, { emit }) {
			return () =>
				h('div', [
					h('button', { 'data-test-id': 'third-page', onClick: () => emit('update:page', 2) }),
					h('button', {
						'data-test-id': 'page-size-25',
						onClick: () => emit('update:itemsPerPage', 25),
					}),
					h('button', {
						'data-test-id': 'sort-tokens',
						onClick: () => emit('update:sortBy', [{ id: 'tokens', desc: true }]),
					}),
					h('button', { 'data-test-id': 'clear-sort', onClick: () => emit('update:sortBy', []) }),
				]);
		},
	}),
}));

const renderComponent = createComponentRenderer(AssistantUsageUsersTable, {
	props: {
		filter: {
			startDate: new Date('2026-11-01T00:00:00.000Z'),
			endDate: new Date('2026-11-30T23:59:59.999Z'),
		},
	},
});

describe('AssistantUsageUsersTable', () => {
	beforeEach(() => {
		vi.mocked(fetchAssistantUsageUsers).mockResolvedValue({ count: 60, data: [] });
		createTestingPinia();
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it('loads the first page when the page size changes', async () => {
		const { getByTestId } = renderComponent();

		await fireEvent.click(getByTestId('third-page'));
		await waitFor(() =>
			expect(fetchAssistantUsageUsers).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ skip: 20, take: 10 }),
			),
		);

		await fireEvent.click(getByTestId('page-size-25'));
		await waitFor(() =>
			expect(fetchAssistantUsageUsers).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ skip: 0, take: 25 }),
			),
		);
	});

	it('sorts by messages again when the sort is cleared', async () => {
		const { getByTestId } = renderComponent();

		await fireEvent.click(getByTestId('sort-tokens'));
		await waitFor(() =>
			expect(fetchAssistantUsageUsers).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ sortBy: 'tokens:desc' }),
			),
		);

		await fireEvent.click(getByTestId('clear-sort'));
		await waitFor(() =>
			expect(fetchAssistantUsageUsers).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ sortBy: 'messages:desc' }),
			),
		);
	});
});
