/**
 * Filters `items` by case-insensitive substring match on `getText` and places prefix matches first.
 * Preserves the original relative order inside each tier.
 * Returns a shallow copy of `items` when `query` is blank.
 */
export function filterByPrefix<T>(
	items: readonly T[],
	query: string,
	getText: (item: T) => string,
): T[] {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return [...items];

	const prefixMatches: T[] = [];
	const substringMatches: T[] = [];

	for (const item of items) {
		const lower = getText(item).toLowerCase();
		if (lower.startsWith(normalizedQuery)) {
			prefixMatches.push(item);
		} else if (lower.includes(normalizedQuery)) {
			substringMatches.push(item);
		}
	}

	return [...prefixMatches, ...substringMatches];
}
