import { getEncoding } from 'js-tiktoken';

// o200k_base is a public BPE vocabulary. It is not the tokenizer of every model
// that builds workflows, but it is deterministic and the ratios carry over.
const encoding = getEncoding('o200k_base');

const cache = new Map<string, number>();

export function countTokens(text: string): number {
	if (!text) return 0;
	const cached = cache.get(text);
	if (cached !== undefined) return cached;
	const count = encoding.encode(text).length;
	if (text.length < 200_000) cache.set(text, count);
	return count;
}
