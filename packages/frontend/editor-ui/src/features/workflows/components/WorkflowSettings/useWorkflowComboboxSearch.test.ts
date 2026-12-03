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

	it('reports a failed search that the field started', async () => {
		const onError = vi.fn();
		const searchError = new Error('offline');
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockRejectedValueOnce(searchError);
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term || undefined,
			onError,
		});

		field.onSearchTerm('alpha');
		await settleSearch();

		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith(searchError);
	});

	it('lets the caller handle a failed load', async () => {
		const onError = vi.fn();
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockRejectedValueOnce(new Error('offline'));
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term,
			onError,
		});

		await expect(field.load()).rejects.toThrow('offline');
		expect(onError).not.toHaveBeenCalled();
	});

	it('does not report a failure after a newer search starts', async () => {
		const onError = vi.fn();
		let rejectFirst: (reason: Error) => void = () => {};
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockImplementationOnce(
				() =>
					new Promise<Choice[]>((_resolve, reject) => {
						rejectFirst = reject;
					}),
			)
			.mockResolvedValueOnce([{ id: '2', name: 'Two' }]);
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term,
			onError,
		});

		field.onSearchTerm('alpha');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.RESOURCE_SEARCH);
		field.onSearchTerm('beta');
		await settleSearch();
		rejectFirst(new Error('offline'));
		await flushPromises();

		expect(onError).not.toHaveBeenCalled();
		expect(field.results.value).toEqual([{ id: '2', name: 'Two' }]);
	});

	it('does not report a search that the field cancelled', async () => {
		const onError = vi.fn();
		let rejectSearch: (reason: Error) => void = () => {};
		const search = vi
			.fn<(query: string | undefined, current: Choice[]) => Promise<Choice[]>>()
			.mockImplementationOnce(
				() =>
					new Promise<Choice[]>((_resolve, reject) => {
						rejectSearch = reject;
					}),
			);
		const field = useWorkflowComboboxSearch<Choice>({
			search,
			toQuery: (term) => term,
			onError,
		});

		field.onSearchTerm('alpha');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.RESOURCE_SEARCH);
		field.cancel();
		rejectSearch(new Error('offline'));
		await flushPromises();

		expect(onError).not.toHaveBeenCalled();
	});

	it('ignores a response for the previous term after the query changes', async () => {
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

		field.onSearchTerm('old');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.RESOURCE_SEARCH);
		await flushPromises();

		field.onSearchTerm('new');
		resolveFirst([{ id: 'old', name: 'Old' }]);
		await flushPromises();

		expect(field.results.value).toEqual([]);

		await settleSearch();

		expect(search).toHaveBeenCalledTimes(2);
		expect(search).toHaveBeenLastCalledWith('new', []);
		expect(field.results.value).toEqual([{ id: 'new', name: 'New' }]);
		expect(field.loading.value).toBe(false);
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
