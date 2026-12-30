import { pagesAfterId } from '../pages-after-id';

type Item = { id: string };

const items = (...ids: string[]): Item[] => ids.map((id) => ({ id }));

async function collect(generator: AsyncGenerator<Item[]>): Promise<Item[][]> {
	const pages: Item[][] = [];
	for await (const page of generator) pages.push(page);
	return pages;
}

describe('pagesAfterId', () => {
	it('passes null first and then the id of the last item', async () => {
		const fetchPage = vi
			.fn<(afterId: string | null, limit: number) => Promise<Item[]>>()
			.mockResolvedValueOnce(items('a', 'b'))
			.mockResolvedValueOnce(items('c', 'd'))
			.mockResolvedValueOnce(items('e'));

		const pages = await collect(pagesAfterId(fetchPage, (item) => item.id, 2));

		expect(pages).toEqual([items('a', 'b'), items('c', 'd'), items('e')]);
		expect(fetchPage.mock.calls.map(([afterId]) => afterId)).toEqual([null, 'b', 'd']);
	});

	it('passes the page size as the limit', async () => {
		const fetchPage = vi.fn().mockResolvedValue([]);

		await collect(pagesAfterId(fetchPage, (item: Item) => item.id, 7));

		expect(fetchPage).toHaveBeenCalledWith(null, 7);
	});

	it('stops after a page shorter than the page size', async () => {
		const fetchPage = vi.fn().mockResolvedValueOnce(items('a'));

		const pages = await collect(pagesAfterId(fetchPage, (item: Item) => item.id, 2));

		expect(pages).toEqual([items('a')]);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it('yields nothing and stops after an empty first page', async () => {
		const fetchPage = vi.fn().mockResolvedValueOnce([]);

		const pages = await collect(pagesAfterId(fetchPage, (item: Item) => item.id, 2));

		expect(pages).toEqual([]);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it('stops when the signal aborts between pages', async () => {
		const controller = new AbortController();
		const fetchPage = vi.fn().mockResolvedValue(items('a', 'b'));
		const pages: Item[][] = [];

		for await (const page of pagesAfterId(
			fetchPage,
			(item: Item) => item.id,
			2,
			controller.signal,
		)) {
			pages.push(page);
			controller.abort();
		}

		expect(pages).toEqual([items('a', 'b')]);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});
});
