/** Reads a table in pages sorted by id. A page shorter than `pageSize` is the last one. Stops once `signal` aborts. */
export async function* pagesAfterId<T>(
	fetchPage: (afterId: string | null, limit: number) => Promise<T[]>,
	getId: (item: T) => string,
	pageSize: number,
	signal?: AbortSignal,
): AsyncGenerator<T[]> {
	let afterId: string | null = null;
	let page: T[];

	do {
		page = await fetchPage(afterId, pageSize);

		if (page.length > 0) {
			yield page;
			afterId = getId(page[page.length - 1]);
		}
	} while (page.length === pageSize && !signal?.aborted);
}
