import { Tool } from '@n8n/agents/tool';
import { isRecord } from '@n8n/utils/is-record';

import { getKnowledgeMirrorPathDir } from '@/modules/knowledge/files/storage-naming';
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
import {
	FIND_FILE_TOOL_NAME,
	READ_FILE_TOOL_NAME,
	SEARCH_TEXT_TOOL_NAME,
} from '../built-in-tool-names';

interface KnowledgeToolErrorOutput {
	error: string;
	errorType: string;
}

const MODEL_OUTPUT_SEARCH_FILE_LIMIT = 20;
const MODEL_OUTPUT_SEARCH_MATCH_LIMIT = 8;
const MODEL_OUTPUT_SEARCH_TEXT_CHARS = 240;
const MODEL_OUTPUT_READ_TEXT_BUDGET = 6_000;
const MODEL_OUTPUT_READ_RANGE_MIN_CHARS = 800;

// The tools are eager, so every sentence goes into every model call of an agent with knowledge: keep them short.
// Added to the descriptions only while collections are on, so that the tools read as before without them.
const FIND_FILES_COLLECTIONS_HINT =
	'A file of a knowledge collection has the file value `<collection>/<name>`, and `<collection>/*` lists one collection. The first page also lists every collection under `collections`, with its directory, name, description and file count: use them to pick the collection a question needs.';
const SEARCH_TEXT_COLLECTIONS_HINT =
	'A file of a knowledge collection has the file value `<collection>/<name>`. Pass the directory `<collection>` as a path value to search one collection; it counts as one path.';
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
	getKnowledgeUnavailableReason?: () => Promise<string | undefined>,
): Promise<T | KnowledgeToolErrorOutput> {
	try {
		// The message is an error result for the model, so no retriever or sandbox work happens.
		const unavailableMessage = await getKnowledgeUnavailableReason?.();
		if (unavailableMessage !== undefined) {
			return { error: unavailableMessage, errorType: 'KnowledgeUnavailable' };
		}
		return await operation();
	} catch (error) {
		return formatKnowledgeToolError(error);
	}
}

function toKnowledgeToolCallResult(
	output: unknown,
	toModelOutput: (output: unknown) => unknown,
	collection: {
		showsCollectionFile: (modelOutput: unknown) => boolean;
		targetsOnlyCollections: boolean;
	},
): KnowledgeToolCallResult {
	if (isKnowledgeToolErrorOutput(output)) {
		return { failed: true, targetedOnlyCollections: collection.targetsOnlyCollections };
	}

	const modelOutput = toModelOutput(output);
	const json: string | undefined = JSON.stringify(modelOutput);
	return {
		failed: false,
		contentChars: json?.length ?? 0,
		showedCollectionFile: collection.showsCollectionFile(modelOutput),
	};
}

function isCollectionFile(file: string): boolean {
	return getKnowledgeMirrorPathDir(file) !== undefined;
}

/** Whether the model got a collection file from a find_file call. */
function findShowedCollectionFile(modelOutput: unknown): boolean {
	return (
		isFindKnowledgeFilesResult(modelOutput) &&
		modelOutput.files.some((f) => isCollectionFile(f.file))
	);
}

/** Whether the model got a match in a collection file from a search_text call. */
function searchShowedCollectionFile(modelOutput: unknown): boolean {
	if (!isSearchKnowledgeTextResult(modelOutput)) return false;

	switch (modelOutput.outputMode) {
		case 'content':
			return modelOutput.matches.some((match) => isCollectionFile(match.file));
		case 'files_with_matches':
			return modelOutput.files.some((file) => isCollectionFile(file.file));
		case 'count':
			return modelOutput.counts.some((entry) => entry.count > 0 && isCollectionFile(entry.file));
	}
}

/** A search limited by a bare directory looks like an own file name, so it is not scoped. */
function searchPathsAreCollectionPaths(path: string[] | undefined): boolean {
	return path !== undefined && path.length > 0 && path.every((value) => value.includes('/'));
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
	getKnowledgeUnavailableReason,
}: {
	scope: KnowledgeConsumerScope;
	retriever: KnowledgeRetriever;
	/** Called when each call starts. The returned function gets the size of the output that the model gets. */
	startToolCall: (runId: string | undefined, call: KnowledgeToolCall) => FinishKnowledgeToolCall;
	/** Adds the collection hints to the descriptions. */
	collectionsEnabled?: boolean;
	/** Runs at each call, never cached. Returns the error text for the model, or undefined when the tools may run. */
	getKnowledgeUnavailableReason?: () => Promise<string | undefined>;
}) {
	// The file name rule is on this tool only: eager tools put it into every model call already.
	// Chat renderers turn file names and relative paths into links that open nothing.
	const findFilesTool = new Tool(FIND_FILE_TOOL_NAME)
		.description(
			withCollectionsHint(
				'List the knowledge files of this agent by filename pattern: `*` for every file, `*.pdf` for a type, `*handbook*` for a name fragment. Call it first to find candidate files, then pass the returned `file` values to search_text or read_file. Returns metadata only, paged with `limit` and `offset` while `hasMore` is true. In a reply, name a file by its `displayName` as plain text, never as a link.',
				FIND_FILES_COLLECTIONS_HINT,
				collectionsEnabled,
			),
		)
		.input(findKnowledgeFilesInputSchema)
		.handler(async (input, ctx) => {
			const finishToolCall = startToolCall(ctx.runId, 'file_find');
			const output = await runKnowledgeTool(
				async () => await retriever.findFiles(scope, input),
				getKnowledgeUnavailableReason,
			);
			const result = toKnowledgeToolCallResult(output, toFindKnowledgeFilesModelOutput, {
				showsCollectionFile: findShowedCollectionFile,
				targetsOnlyCollections: input.pattern.includes('/'),
			});
			finishToolCall(result);
			return output;
		})
		.toModelOutput(toFindKnowledgeFilesModelOutput);

	const searchTextTool = new Tool(SEARCH_TEXT_TOOL_NAME)
		.description(
			withCollectionsHint(
				'Search the contents of the knowledge files with a ripgrep regex `pattern`: line-based, not semantic. Omit `path` to search every file, or pass up to 20 exact `file` values from earlier results; a guessed path or a fileId is not accepted. Answer from the snippets when they are enough; use read_file only for exact quotes, citations or more context.',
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
				getKnowledgeUnavailableReason,
			);
			const durationMs = Date.now() - startedAt;
			const result = toKnowledgeToolCallResult(output, toSearchKnowledgeTextModelOutput, {
				showsCollectionFile: searchShowedCollectionFile,
				targetsOnlyCollections: searchPathsAreCollectionPaths(input.path),
			});
			const resultWithStats = withSearchStats(result, output, durationMs);
			finishToolCall(withPreparationWait(resultWithStats, preparation.observed.wait));
			return output;
		})
		.toModelOutput(toSearchKnowledgeTextModelOutput);

	const readFileTool = new Tool(READ_FILE_TOOL_NAME)
		.description(
			withCollectionsHint(
				`Read one knowledge file by an exact \`file\` or \`fileId\` from an earlier result, for exact quotes, citations or context that search_text snippets do not cover. Prefer narrow line ranges, and read every range of one file in one call (up to ${MAX_READ_RANGES}); large output is truncated. Do not use it to scan files.`,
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
				getKnowledgeUnavailableReason,
			);
			const result = toKnowledgeToolCallResult(output, toReadKnowledgeFileModelOutput, {
				showsCollectionFile: (modelOutput) =>
					isReadKnowledgeFileResult(modelOutput) && isCollectionFile(modelOutput.file),
				targetsOnlyCollections: input.file?.includes('/') ?? false,
			});
			const resultWithFile = withFileUploadedAt(result, output);
			finishToolCall(withPreparationWait(resultWithFile, preparation.observed.wait));
			return output;
		})
		.toModelOutput(toReadKnowledgeFileModelOutput);

	return [findFilesTool, searchTextTool, readFileTool];
}
