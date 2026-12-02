import { flushPromises } from '@vue/test-utils';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useWorkflowComboboxSearch } from './useWorkflowComboboxSearch';

type Choice = { id: string; name: string };

describe('useWorkflowComboboxSearch', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function settleSearch() {
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.RESOURCE_SEARCH);
		await flushPromises();
	}

	it('keeps the list and allows the same text after a failed search', async () => {
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockResolvedValueOnce([{ id: '1', name: 'One' }])
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce([{ id: '2', name: 'Two' }]);
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term || undefined,
		});

		await field.load();

		expect(field.results.value).toEqual([{ id: '1', name: 'One' }]);

		field.onSearchTerm('alpha');
		await settleSearch();

		expect(search).toHaveBeenCalledTimes(2);
		expect(field.results.value).toEqual([{ id: '1', name: 'One' }]);

		field.onSearchTerm('alpha');
		await settleSearch();

		expect(search).toHaveBeenCalledTimes(3);
		expect(search).toHaveBeenLastCalledWith('alpha', [{ id: '1', name: 'One' }]);
		expect(field.results.value).toEqual([{ id: '2', name: 'Two' }]);

		field.onSearchTerm('alpha');
		await settleSearch();

		expect(search).toHaveBeenCalledTimes(3);
	});

	it('ignores a response after a newer search starts', async () => {
		let resolveFirst: (value: Choice[]) => void = () => {};
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockImplementationOnce(
				() =>
					new Promise<Choice[]>((resolve) => {
						resolveFirst = resolve;
					}),
			)
			.mockResolvedValueOnce([{ id: 'new', name: 'New' }]);
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term,
		});

		const first = field.load('old');
		const second = field.load('new');
		await flushPromises();
		resolveFirst([{ id: 'old', name: 'Old' }]);
		await first;
		await second;

		expect(field.results.value).toEqual([{ id: 'new', name: 'New' }]);
	});
});
