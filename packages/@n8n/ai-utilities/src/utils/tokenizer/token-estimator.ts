/**
 * Token estimation utilities for handling text without using tiktoken.
 * This is used as a fallback when tiktoken would be too slow (e.g., with repetitive content).
 */

import type { TiktokenModel } from 'js-tiktoken';
import { setImmediate } from 'node:timers/promises';

import { encodingForModel } from './tiktoken';
import { hasLongSequentialRepeat } from '../helpers';

/**
 * Model-specific average characters per token ratios.
 * These are approximate values based on typical English text.
 */
const MODEL_CHAR_PER_TOKEN_RATIOS: Record<string, number> = {
	'gpt-4o': 3.8,
	'gpt-4': 4.0,
	'gpt-3.5-turbo': 4.0,
	cl100k_base: 4.0,
	o200k_base: 3.5,
	p50k_base: 4.2,
	r50k_base: 4.2,
};

// Encoding is synchronous, so bound the size of each chunk and yield between chunks.
const TOKEN_COUNT_CHUNK_CHARS = 256;
const YIELD_INTERVAL_MS = 10;

// Encoding time grows quadratically for long whitespace and non-whitespace pre-tokens.
const MAX_UNBROKEN_RUN_CHARS = 200;

// Split long space runs at the 128-space token boundary.
const SPACE_TOKEN_CHUNK = ' '.repeat(128);

// Split before whitespace to keep chunk counts close to the full count.
function findChunkEnd(text: string, start: number): number {
	const limit = Math.min(start + TOKEN_COUNT_CHUNK_CHARS, text.length);
	const runStart = findLongRunStart(text, start, limit);
	if (runStart === -1) return splitBeforeLastWhitespace(text, start, limit);
	if (runStart > start) {
		const boundary = /\s/.test(text[runStart]) ? runStart : runStart - 1;
		if (boundary > start) return boundary;
	}
	const chunkChars = text.startsWith(SPACE_TOKEN_CHUNK, start)
		? SPACE_TOKEN_CHUNK.length
		: MAX_UNBROKEN_RUN_CHARS;
	return keepSurrogatePairWhole(text, start + chunkChars);
}

function findLongRunStart(text: string, start: number, limit: number): number {
	let runStart = start;
	let runIsWhitespace = /\s/.test(text[start]);
	for (let index = start; index < limit; index++) {
		const isWhitespace = /\s/.test(text[index]);
		if (isWhitespace !== runIsWhitespace) {
			runStart = index;
			runIsWhitespace = isWhitespace;
		}
		if (index + 1 - runStart >= MAX_UNBROKEN_RUN_CHARS) return runStart;
	}
	return -1;
}

// Without a long run, a full window has whitespace within its last MAX_UNBROKEN_RUN_CHARS.
function splitBeforeLastWhitespace(text: string, start: number, limit: number): number {
	if (limit === text.length) return limit;
	for (let index = limit - 1; index > start; index--) {
		if (/\s/.test(text[index])) return index;
	}
	return limit;
}

function keepSurrogatePairWhole(text: string, end: number): number {
	const lastCode = text.charCodeAt(end - 1);
	if (lastCode >= 0xd800 && lastCode <= 0xdbff) return end - 1;
	return end;
}

/**
 * Estimates the number of tokens in a text based on character count.
 * This is much faster than tiktoken but less accurate.
 *
 * @param text The text to estimate tokens for
 * @param model The model or encoding name (optional)
 * @returns Estimated number of tokens
 */
export function estimateTokensByCharCount(text: string, model: string = 'cl100k_base'): number {
	try {
		// Validate input
		if (!text || typeof text !== 'string' || text.length === 0) {
			return 0;
		}

		// Get the ratio for the specific model, or use default
		const charsPerToken = MODEL_CHAR_PER_TOKEN_RATIOS[model] || 4.0;

		// Validate ratio
		if (!Number.isFinite(charsPerToken) || charsPerToken <= 0) {
			// Fallback to default ratio
			const estimatedTokens = Math.ceil(text.length / 4.0);
			return estimatedTokens;
		}

		// Calculate estimated tokens
		const estimatedTokens = Math.ceil(text.length / charsPerToken);

		return estimatedTokens;
	} catch (error) {
		// Return conservative estimate on error
		return Math.ceil((text?.length || 0) / 4.0);
	}
}

/**
 * Estimates tokens for text splitting purposes.
 * Returns chunk boundaries based on character positions rather than token positions.
 *
 * @param text The text to split
 * @param chunkSize Target chunk size in tokens
 * @param chunkOverlap Overlap between chunks in tokens
 * @param model The model or encoding name (optional)
 * @returns Array of text chunks
 */
export function estimateTextSplitsByTokens(
	text: string,
	chunkSize: number,
	chunkOverlap: number,
	model: string = 'cl100k_base',
): string[] {
	try {
		// Validate inputs
		if (!text || typeof text !== 'string' || text.length === 0) {
			return [];
		}

		// Validate numeric parameters
		if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
			// Return whole text as single chunk if invalid chunk size
			return [text];
		}

		// Ensure overlap is valid and less than chunk size
		const validOverlap =
			Number.isFinite(chunkOverlap) && chunkOverlap >= 0
				? Math.min(chunkOverlap, chunkSize - 1)
				: 0;

		const charsPerToken = MODEL_CHAR_PER_TOKEN_RATIOS[model] || 4.0;
		const chunkSizeInChars = Math.floor(chunkSize * charsPerToken);
		const overlapInChars = Math.floor(validOverlap * charsPerToken);

		const chunks: string[] = [];
		let start = 0;

		while (start < text.length) {
			const end = Math.min(start + chunkSizeInChars, text.length);
			chunks.push(text.slice(start, end));

			if (end >= text.length) {
				break;
			}

			// Move to next chunk with overlap
			start = Math.max(end - overlapInChars, start + 1);
		}

		return chunks;
	} catch (error) {
		// Return text as single chunk on error
		return text ? [text] : [];
	}
}

/**
 * Estimates the total number of tokens for a list of strings.
 * Uses tiktoken for normal text but falls back to character-based estimation
 * for repetitive content or on errors.
 *
 * @param list Array of strings to estimate tokens for
 * @param model The model or encoding name to use for estimation
 * @returns Total estimated number of tokens across all strings
 */
export async function estimateTokensFromStringList(
	list: string[],
	model: TiktokenModel,
): Promise<number> {
	try {
		// Validate input
		if (!Array.isArray(list) || list.length === 0) {
			return 0;
		}

		const encoder = await encodingForModel(model);
		let totalTokens = 0;
		let lastYield = performance.now();
		let didWork = false;
		for (const text of list) {
			if (!text || typeof text !== 'string') {
				continue;
			}

			if (hasLongSequentialRepeat(text)) {
				totalTokens += estimateTokensByCharCount(text, model);
				continue;
			}

			try {
				let itemTokens = 0;
				let start = 0;
				while (start < text.length) {
					const end = findChunkEnd(text, start);
					if (didWork && performance.now() - lastYield >= YIELD_INTERVAL_MS) {
						await setImmediate();
						lastYield = performance.now();
					}
					itemTokens += encoder.encode(text.slice(start, end), [], []).length;
					didWork = true;
					start = end;
				}
				totalTokens += itemTokens;
			} catch (error) {
				totalTokens += estimateTokensByCharCount(text, model);
			}
		}

		return totalTokens;
	} catch (error) {
		// Return 0 on complete failure
		return 0;
	}
}
