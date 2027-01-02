const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Truncates text to `length` grapheme clusters without splitting surrogate pairs. */
export const truncate = (text: string, length = 30): string => {
	const chars = Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
	return chars.length > length ? chars.slice(0, length).join('') + '...' : text;
};

/**
 * Replace part of given text with ellipsis following the rules below:
 *
 * - Remove chars just before the last word, as long as the last word is between
 *   minLastWordLength and 15 chars
 * - Otherwise preserve the last `lastCharsLength` chars and remove chars before that
 */
export function truncateBeforeLast(
	text: string,
	maxLength: number,
	lastCharsLength: number = 5,
	minLastWordLength: number = 1,
): string {
	const chars: string[] = [];

	const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

	for (const { segment } of segmenter.segment(text)) {
		chars.push(segment);
	}

	if (chars.length <= maxLength) {
		return text;
	}

	const lastWhitespaceIndex = chars.findLastIndex((ch) => ch.match(/^\s+$/));
	const lastWordIndex = lastWhitespaceIndex + 1;
	const lastWord = chars.slice(lastWordIndex);
	const ellipsis = '…';
	const ellipsisLength = ellipsis.length;

	if (lastWord.length >= minLastWordLength && lastWord.length < 15) {
		const charsToRemove = chars.length - maxLength + ellipsisLength;
		const indexBeforeLastWord = lastWordIndex;
		const keepLength = indexBeforeLastWord - charsToRemove;

		if (keepLength > 0) {
			return (
				chars.slice(0, keepLength).join('') + ellipsis + chars.slice(indexBeforeLastWord).join('')
			);
		}
	}

	if (lastCharsLength < 1) {
		return chars.slice(0, maxLength).join('') + ellipsis;
	}

	return (
		chars.slice(0, maxLength - lastCharsLength - ellipsisLength).join('') +
		ellipsis +
		chars.slice(-lastCharsLength).join('')
	);
}
