import { Tool } from '@n8n/agents/tool';
import { isRecord } from '@n8n/utils/is-record';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type {
	KnowledgePreparationWait,
	KnowledgeRetrievalObserver,
	KnowledgeRetriever,
} from '@/modules/knowledge/knowledge-retriever';
import {
	findKnowledgeFilesInputSchema,
	MAX_READ_RANGES,
	readKnowledgeFileInputSchema,
	searchKnowledgeTextInputSchema,
	type FindKnowledgeFilesResult,
	type ReadKnowledgeFileResult,
	type SearchKnowledgeTextResult,
} from '@/modules/knowledge/retrieval/retrieval-schemas';

import type {
	FinishKnowledgeToolCall,
	KnowledgeToolCall,
	KnowledgeToolCallResult,
} from '../../agent-knowledge-usage-tracker';

interface KnowledgeToolErrorOutput {
	error: string;
	errorType: string;
}

const MODEL_OUTPUT_SEARCH_FILE_LIMIT = 20;
const MODEL_OUTPUT_SEARCH_MATCH_LIMIT = 8;
const MODEL_OUTPUT_SEARCH_TEXT_CHARS = 240;
const MODEL_OUTPUT_READ_TEXT_BUDGET = 6_000;
const MODEL_OUTPUT_READ_RANGE_MIN_CHARS = 800;

const FIND_FILE_TOOL_NAME = 'find_file';
const SEARCH_TEXT_TOOL_NAME = 'search_text';
const READ_FILE_TOOL_NAME = 'read_file';

/** The knowledge tools in attach order. The runtime keeps them eager while they are attached. */
export const KNOWLEDGE_TOOL_NAMES = [
	FIND_FILE_TOOL_NAME,
	SEARCH_TEXT_TOOL_NAME,
	READ_FILE_TOOL_NAME,
] as const;

// Added to the descriptions only while collections are on, so that the tools read as before without them.
const FIND_FILES_COLLECTIONS_HINT =
	'Knowledge files are the files uploaded to this agent and the files of its knowledge collections. A file of a collection has the file value `<collection>/<name>`, where `<collection>` is the directory of the collection; a pattern like `<collection>/*` lists the files of one collection. The first page of a result also lists every collection under `collections`, with its directory, name, description and file count: read them to decide which collection a question calls for.';
const SEARCH_TEXT_COLLECTIONS_HINT =
	'Files of a knowledge collection have file values of `<collection>/<name>`. To search one collection, pass its directory `<collection>` as a path value, alone or next to file values; a directory counts as one path.';
const READ_FILE_COLLECTIONS_HINT =
	'A file of a knowledge collection has the file value `<collection>/<name>`.';

function withCollectionsHint(description: string, hint: string, collectionsEnabled: boolean) {
	return collectionsEnabled ? `${description} ${hint}` : description;
}

function formatKnowledgeToolError(error: unknown): KnowledgeToolErrorOutput {
	if (error instanceof Error) {
		return {
			error: error.message,
			errorType: error.name,
		};
	}

	return {
		error: String(error),
		errorType: typeof error,
	};
}

async function runKnowledgeTool<T>(
	operation: () => Promise<T>,
): Promise<T | KnowledgeToolErrorOutput> {
	try {
		return await operation();
	} catch (error) {
		return formatKnowledgeToolError(error);
	}
}

function toKnowledgeToolCallResult(
	output: unknown,
	toModelOutput: (output: unknown) => unknown,
): KnowledgeToolCallResult {
	if (isKnowledgeToolErrorOutput(output)) {
		return { failed: true };
	}

	const json: string | undefined = JSON.stringify(toModelOutput(output));
	return { failed: false, contentChars: json?.length ?? 0 };
}

/** A search that worked and found nothing, in the output mode that the agent chose. */
function isEmptySearchResult(output: unknown): boolean {
	if (!isSearchKnowledgeTextResult(output)) {
		return false;
	}

	switch (output.outputMode) {
		case 'content':
			return output.matches.length === 0;
		case 'files_with_matches':
			return output.files.length === 0;
		case 'count':
			return output.counts.every((entry) => entry.count === 0);
	}
}

/** Adds the duration of a search_text call, and whether it found nothing or which error it hit. */
function withSearchStats(
	result: KnowledgeToolCallResult,
	output: unknown,
	durationMs: number,
): KnowledgeToolCallResult {
	if (result.failed) {
		const errorType = isKnowledgeToolErrorOutput(output) ? output.errorType : undefined;
		return { ...result, searchDurationMs: durationMs, errorType };
	}

	return { ...result, searchDurationMs: durationMs, emptySearch: isEmptySearchResult(output) };
}

function withFileUploadedAt(
	result: KnowledgeToolCallResult,
	output: unknown,
): KnowledgeToolCallResult {
	if (result.failed || !isReadKnowledgeFileResult(output)) {
		return result;
	}

	return { ...result, readFile: { fileId: output.fileId, uploadedAt: output.createdAt } };
}

/** Keeps the wait that the retriever reports for one call. */
function observePreparationWait() {
	const observed: { wait?: KnowledgePreparationWait } = {};
	const observer: KnowledgeRetrievalObserver = {
		onPreparationWait: (wait) => {
			observed.wait = wait;
		},
	};

	return { observer, observed };
}

function withPreparationWait(
	result: KnowledgeToolCallResult,
	wait: KnowledgePreparationWait | undefined,
): KnowledgeToolCallResult {
	if (!wait) {
		return result;
	}

	return { ...result, preparationWait: wait };
}

function truncateForModel(text: string, maxChars: number): { text: string; truncated: boolean } {
	if (text.length <= maxChars) {
		return { text, truncated: false };
	}

	return { text: text.slice(0, maxChars), truncated: true };
}

function isKnowledgeToolErrorOutput(output: unknown): output is KnowledgeToolErrorOutput {
	return (
		isRecord(output) && typeof output.error === 'string' && typeof output.errorType === 'string'
	);
}

function isFindKnowledgeFilesResult(output: unknown): output is FindKnowledgeFilesResult {
	return isRecord(output) && Array.isArray(output.files) && typeof output.hasMore === 'boolean';
}

function isSearchKnowledgeTextResult(output: unknown): output is SearchKnowledgeTextResult {
	if (
		!isRecord(output) ||
		typeof output.outputMode !== 'string' ||
		typeof output.hasMore !== 'boolean'
	) {
		return false;
	}

	if (output.outputMode === 'content') return Array.isArray(output.matches);
	if (output.outputMode === 'files_with_matches') return Array.isArray(output.files);
	if (output.outputMode === 'count') return Array.isArray(output.counts);
	return false;
}

function isReadKnowledgeFileResult(output: unknown): output is ReadKnowledgeFileResult {
	return (
		isRecord(output) &&
		typeof output.file === 'string' &&
		typeof output.fileId === 'string' &&
		typeof output.displayName === 'string' &&
		Array.isArray(output.ranges)
	);
}

function toFindKnowledgeFilesModelOutput(output: unknown): unknown {
	if (isKnowledgeToolErrorOutput(output) || !isFindKnowledgeFilesResult(output)) return output;

	const files = output.files.map((file) => ({
		file: file.file,
		fileId: file.fileId,
		displayName: file.displayName,
		mimeType: file.mimeType,
		fileSizeBytes: file.fileSizeBytes,
	}));

	return {
		files,
		returnedFiles: files.length,
		offset: output.offset,
		hasMore: output.hasMore,
		...(output.collections
			? {
					collections: output.collections.map(({ dir, name, description, fileCount }) => ({
						dir,
						name,
						description,
						fileCount,
					})),
				}
			: {}),
	};
}

function toSearchKnowledgeTextModelOutput(output: unknown): unknown {
	if (isKnowledgeToolErrorOutput(output) || !isSearchKnowledgeTextResult(output)) return output;

	if (output.outputMode === 'files_with_matches') {
		const files = output.files.slice(0, MODEL_OUTPUT_SEARCH_FILE_LIMIT).map((file) => ({
			file: file.file,
			fileId: file.fileId,
			displayName: file.displayName,
		}));

		return {
			outputMode: output.outputMode,
			files,
			returnedFiles: output.files.length,
			shownFiles: files.length,
			limit: output.limit,
			hasMore: output.hasMore || output.files.length > MODEL_OUTPUT_SEARCH_FILE_LIMIT,
			truncated: output.truncated || output.files.length > MODEL_OUTPUT_SEARCH_FILE_LIMIT,
		};
	}

	if (output.outputMode === 'count') {
		const counts = output.counts.slice(0, MODEL_OUTPUT_SEARCH_FILE_LIMIT);

		return {
			outputMode: output.outputMode,
			counts,
			returnedCounts: output.counts.length,
			shownCounts: counts.length,
			limit: output.limit,
			hasMore: output.hasMore || output.counts.length > MODEL_OUTPUT_SEARCH_FILE_LIMIT,
			truncated: output.truncated || output.counts.length > MODEL_OUTPUT_SEARCH_FILE_LIMIT,
		};
	}

	let anyLocalTruncation = output.matches.length > MODEL_OUTPUT_SEARCH_MATCH_LIMIT;
	const matches = output.matches.slice(0, MODEL_OUTPUT_SEARCH_MATCH_LIMIT).map((match) => {
		const truncated = truncateForModel(match.text, MODEL_OUTPUT_SEARCH_TEXT_CHARS);
		if (truncated.truncated) anyLocalTruncation = true;

		const modelMatch = {
			file: match.file,
			fileId: match.fileId,
			displayName: match.displayName,
			lineNumber: match.lineNumber,
			text: truncated.text,
			textTruncated: match.textTruncated || truncated.truncated,
		};

		if (!match.context?.length) return modelMatch;

		const context = match.context.map((line) => {
			const truncatedContext = truncateForModel(line.text, MODEL_OUTPUT_SEARCH_TEXT_CHARS);
			if (truncatedContext.truncated) anyLocalTruncation = true;
			return {
				lineNumber: line.lineNumber,
				text: truncatedContext.text,
				matched: line.matched,
			};
		});

		return {
			...modelMatch,
			context,
		};
	});

	return {
		outputMode: output.outputMode,
		matches,
		returnedMatches: output.matches.length,
		shownMatches: matches.length,
		limit: output.limit,
		hasMore: output.hasMore || output.matches.length > MODEL_OUTPUT_SEARCH_MATCH_LIMIT,
		truncated: output.truncated || anyLocalTruncation,
	};
}

function toReadKnowledgeFileModelOutput(output: unknown): unknown {
	if (isKnowledgeToolErrorOutput(output) || !isReadKnowledgeFileResult(output)) return output;

	const perRangeBudget = Math.max(
		MODEL_OUTPUT_READ_RANGE_MIN_CHARS,
		Math.floor(MODEL_OUTPUT_READ_TEXT_BUDGET / Math.max(output.ranges.length, 1)),
	);
	let remainingBudget = MODEL_OUTPUT_READ_TEXT_BUDGET;
	let anyLocalTruncation = false;
	const ranges = [];

	for (const range of output.ranges) {
		if (remainingBudget <= 0) {
			anyLocalTruncation = true;
			break;
		}

		const maxChars = Math.min(perRangeBudget, remainingBudget);
		const truncated = truncateForModel(range.text, maxChars);
		if (truncated.truncated) anyLocalTruncation = true;
		remainingBudget -= truncated.text.length;

		ranges.push({
			startLine: range.startLine,
			endLine: range.endLine,
			citation: range.citation,
			text: truncated.text,
			textTruncated: truncated.truncated,
		});
	}

	if (ranges.length < output.ranges.length) {
		anyLocalTruncation = true;
	}

	return {
		file: output.file,
		fileId: output.fileId,
		displayName: output.displayName,
		ranges,
		returnedRanges: output.ranges.length,
		shownRanges: ranges.length,
		truncated: output.truncated || anyLocalTruncation,
	};
}

export function createKnowledgeRetrievalTools({
	scope,
	retriever,
	startToolCall,
	collectionsEnabled = false,
}: {
	scope: KnowledgeConsumerScope;
	retriever: KnowledgeRetriever;
	/** Called when each call starts. The returned function gets the size of the output that the model gets. */
	startToolCall: (runId: string | undefined, call: KnowledgeToolCall) => FinishKnowledgeToolCall;
	/** Adds the collection hints to the descriptions. */
	collectionsEnabled?: boolean;
}) {
	const findFilesTool = new Tool(FIND_FILE_TOOL_NAME)
		.description(
			withCollectionsHint(
				'Find uploaded knowledge files by filename pattern, such as `*knowledge*`, `*agent*tool*`, or `*sandbox*`. Use `*` to list every uploaded file, an extension pattern like `*.pdf` to filter by type, or a name fragment when the user gives title or filename clues. Use first for knowledge lookup to discover plausible candidate files; call until enough candidates are found, then copy returned file values into search_text path or read_file. Results are paged: page through the full list with `limit` and `offset` while `hasMore` is true. Returns file, fileId, mimeType, and fileSizeBytes metadata; does not read file contents.',
				FIND_FILES_COLLECTIONS_HINT,
				collectionsEnabled,
			),
		)
		.input(findKnowledgeFilesInputSchema)
		.handler(async (input, ctx) => {
			const finishToolCall = startToolCall(ctx.runId, 'file_find');
			const output = await runKnowledgeTool(async () => await retriever.findFiles(scope, input));
			const result = toKnowledgeToolCallResult(output, toFindKnowledgeFilesModelOutput);
			finishToolCall(result);
			return output;
		})
		.toModelOutput(toFindKnowledgeFilesModelOutput);

	const searchTextTool = new Tool(SEARCH_TEXT_TOOL_NAME)
		.description(
			withCollectionsHint(
				'Search uploaded knowledge file contents with a ripgrep regex `pattern`. Omit `path` to search across every uploaded knowledge file. Pass `path` — one exact file value or an array of exact file values returned by find_file, search_text, or read_file — to scope the search to specific files. Does not accept empty path, `*`, fileId, absolute paths, guessed paths, arrays of non-strings, offsets, or semantic questions. Searching more than 20 files with an explicit `path` requires batching arrays across multiple calls (max 20 paths per call). `output_mode` defaults to content for snippets; use files_with_matches for matching files only or count for per-file match counts. Use `head_limit` to bound results and small `-C` values for nearby context. Answer from snippets when enough; use read_file only for quotes, citations, exact wording, source text, or larger missing context.',
				SEARCH_TEXT_COLLECTIONS_HINT,
				collectionsEnabled,
			),
		)
		.input(searchKnowledgeTextInputSchema)
		.handler(async (input, ctx) => {
			const finishToolCall = startToolCall(ctx.runId, 'file_search');
			const preparation = observePreparationWait();
			const startedAt = Date.now();
			const output = await runKnowledgeTool(
				async () => await retriever.searchText(scope, input, preparation.observer),
			);
			const durationMs = Date.now() - startedAt;
			const result = toKnowledgeToolCallResult(output, toSearchKnowledgeTextModelOutput);
			const resultWithStats = withSearchStats(result, output, durationMs);
			finishToolCall(withPreparationWait(resultWithStats, preparation.observed.wait));
			return output;
		})
		.toModelOutput(toSearchKnowledgeTextModelOutput);

	const readFileTool = new Tool(READ_FILE_TOOL_NAME)
		.description(
			withCollectionsHint(
				`Read one uploaded knowledge file using an exact \`file\` or \`fileId\` returned by a knowledge tool. Use only for exact quotes, citations, source text, or extra surrounding context not covered by search_text snippets or small -C context. Prefer bounded line ranges; each call supports up to ${MAX_READ_RANGES} ranges and output is truncated when too large. Read all needed ranges from the same file in one call when practical, and do not use read_file for broad manual scanning. If using fileId without an exact matching file value, omit file.`,
				READ_FILE_COLLECTIONS_HINT,
				collectionsEnabled,
			),
		)
		.input(readKnowledgeFileInputSchema)
		.handler(async (input, ctx) => {
			const finishToolCall = startToolCall(ctx.runId, 'file_read');
			const preparation = observePreparationWait();
			const output = await runKnowledgeTool(
				async () => await retriever.readFile(scope, input, preparation.observer),
			);
			const result = toKnowledgeToolCallResult(output, toReadKnowledgeFileModelOutput);
			const resultWithFile = withFileUploadedAt(result, output);
			finishToolCall(withPreparationWait(resultWithFile, preparation.observed.wait));
			return output;
		})
		.toModelOutput(toReadKnowledgeFileModelOutput);

	return [findFilesTool, searchTextTool, readFileTool];
}
