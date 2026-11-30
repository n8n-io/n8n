export type SearchableText = string | null | undefined;
export type SearchTextExtractor<T> = (item: T) => SearchableText | readonly SearchableText[];

export interface FilterByPrefixOptions<T> {
	/** Optional primary group rank. Prefix ranking applies inside each group. */
	groupRank?: (item: T) => number;
}

const SUBSTRING_MATCH_RANK = Number.MAX_SAFE_INTEGER;

function toTextList(texts: SearchableText | readonly SearchableText[]): readonly SearchableText[] {
	return typeof texts === 'string' || texts === null || texts === undefined ? [texts] : texts;
}

function rankNormalized(
	normalizedQuery: string,
	texts: SearchableText | readonly SearchableText[],
): number {
	const list = toTextList(texts);
	let hasSubstringMatch = false;

	for (let i = 0; i < list.length; i++) {
		const value = list[i];
		if (!value) continue;
		const lower = value.toLowerCase();
		if (lower.startsWith(normalizedQuery)) {
			return i;
		}
		if (lower.includes(normalizedQuery)) {
			hasSubstringMatch = true;
		}
	}

	return hasSubstringMatch ? SUBSTRING_MATCH_RANK : -1;
}

/**
 * Returns the prefix match rank of `query` against one or more text fields.
 * Lower non-negative ranks are better: `0..n-1` means the field at that index starts with `query`,
 * `Number.MAX_SAFE_INTEGER` means a field contains `query` as a substring, and `-1` means no match.
 * Blank queries return `0`.
 */
export function getPrefixMatchRank(
	query: string,
	texts: SearchableText | readonly SearchableText[],
): number {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return 0;
	return rankNormalized(normalizedQuery, texts);
}

/**
 * Compares two items by prefix match rank for `query`.
 * Prefix matches sort ahead of substring matches, and earlier text fields take priority.
 * Returns `0` when the query is blank or both items have the same rank.
 */
export function comparePrefixMatch(
	query: string,
	aTexts: SearchableText | readonly SearchableText[],
	bTexts: SearchableText | readonly SearchableText[],
): number {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return 0;

	const aRank = rankNormalized(normalizedQuery, aTexts);
	const bRank = rankNormalized(normalizedQuery, bTexts);
	if (aRank === bRank) return 0;
	if (aRank === -1) return 1;
	if (bRank === -1) return -1;
	return aRank < bRank ? -1 : 1;
}

/**
 * Filters `items` by substring match on `getText` and ranks prefix matches first.
 * Preserves the original relative order within each rank.
 * When `groupRank` is set, items stay ordered by group first and rank by prefix inside each group.
 * Returns a shallow copy of `items` when `query` is blank.
 */
export function filterByPrefix<T>(
	items: readonly T[],
	query: string,
	getText: SearchTextExtractor<T>,
	options?: FilterByPrefixOptions<T>,
): T[] {
	const normalizedQuery = query.trim().toLowerCase();
	if (!normalizedQuery) return [...items];

	const groupRank = options?.groupRank;
	const matched: Array<{ item: T; group: number; rank: number }> = [];

	for (const item of items) {
		const rank = rankNormalized(normalizedQuery, getText(item));
		if (rank === -1) continue;
		matched.push({ item, group: groupRank ? groupRank(item) : 0, rank });
	}

	matched.sort((a, b) => a.group - b.group || a.rank - b.rank);
	return matched.map(({ item }) => item);
}
