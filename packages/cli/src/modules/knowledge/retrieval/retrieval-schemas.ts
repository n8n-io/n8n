import type { ExecutionDataStorageLocation } from '@n8n/db';
import { z } from 'zod/v3';

import { BadRequestError } from '@n8n/errors';

import { hasControlCharacter } from '../files/storage-naming';

const MAX_SEARCH_PATTERN_LENGTH = 500;
const MAX_GLOB_PATTERN_LENGTH = 255;
const MAX_FILE_PATH_LENGTH = 512;
const MAX_SEARCH_TEXT_LIMIT = 100;
const MAX_FIND_FILES_LIMIT = 100;
const MAX_FILE_ID_LENGTH = 64;
const MAX_SEARCH_PATHS = 20;

export const DEFAULT_SEARCH_TEXT_LIMIT = 20;
export const DEFAULT_FIND_FILES_LIMIT = 20;
export const MAX_SEARCH_LINE_CHARS = 500;
export const MAX_READ_LINE_CHARS = 2_000;
export const MAX_OPERATION_OUTPUT_CHARS = 20_000;
export const MAX_SEARCH_CONTEXT_LINES = 10;
export const MAX_READ_RANGES = 10;

const filePathSchema = z.string().trim().min(1).max(MAX_FILE_PATH_LENGTH);
// Models often pass a catch-all instead of omitting the optional path —
// treat such values as "search all files" rather than failing the call.
const ALL_FILES_PATH_PLACEHOLDERS = new Set(['', '.', '/', '*']);
const searchPathSchema = z.preprocess((value) => {
	const values = typeof value === 'string' ? [value] : value;
	if (!Array.isArray(values)) return values;
	const scoped = values.filter(
		(entry) => !(typeof entry === 'string' && ALL_FILES_PATH_PLACEHOLDERS.has(entry.trim())),
	);
	return scoped.length === 0 ? undefined : scoped;
}, z.array(filePathSchema).min(1).max(MAX_SEARCH_PATHS).optional());
const fileIdSchema = z.string().trim().min(1).max(MAX_FILE_ID_LENGTH);
const searchPatternSchema = z.string().trim().min(1).max(MAX_SEARCH_PATTERN_LENGTH);
const globPatternSchema = z.string().trim().min(1).max(MAX_GLOB_PATTERN_LENGTH);
const searchOutputModeSchema = z.enum(['content', 'files_with_matches', 'count']);
const searchContextFlagSchema = z.number().int().min(0).max(MAX_SEARCH_CONTEXT_LINES);

// The field descriptions reach the model in every call of an agent with knowledge: keep them short,
// and leave what the tool description already says.
export const searchKnowledgeTextInputSchema = z
	.object({
		pattern: searchPatternSchema.describe(
			'Ripgrep regex. Plain words and phrases work as-is; escape punctuation in literals.',
		),
		path: searchPathSchema.describe(
			'Exact `file` values from earlier results, to search only those files. Omit to search every file.',
		),
		output_mode: searchOutputModeSchema
			.optional()
			.describe(
				'content (default) returns snippets, files_with_matches only the matching files, count the matches per file.',
			),
		head_limit: z
			.number()
			.int()
			.min(1)
			.max(MAX_SEARCH_TEXT_LIMIT)
			.optional()
			.describe(
				`Maximum results, default ${DEFAULT_SEARCH_TEXT_LIMIT}. Narrow the pattern when hasMore or truncated is true.`,
			),
		context_lines: searchContextFlagSchema.optional().describe('Context lines around each match.'),
		case_insensitive: z
			.boolean()
			.optional()
			.describe('Case-insensitive search. Default true; set false only when the case matters.'),
	})
	.strict();

export const findKnowledgeFilesInputSchema = z
	.object({
		pattern: globPatternSchema.describe(
			'Filename pattern with `*` and `?` wildcards. Matches names, not contents.',
		),
		limit: z
			.number()
			.int()
			.min(1)
			.max(MAX_FIND_FILES_LIMIT)
			.optional()
			.describe(`Maximum files per page, default ${DEFAULT_FIND_FILES_LIMIT}.`),
		offset: z
			.number()
			.int()
			.min(0)
			.optional()
			.describe(
				'Files to skip, for paging: previous offset plus returned files while hasMore is true.',
			),
		caseSensitive: z
			.boolean()
			.optional()
			.describe(
				'Match the case of the filename. Default false; set true only when the case is part of the evidence.',
			),
	})
	.strict()
	.superRefine((input, ctx) => {
		const segments = input.pattern.split('/');
		if (
			input.pattern.startsWith('/') ||
			input.pattern.includes('\\') ||
			hasControlCharacter(input.pattern) ||
			segments.some((segment) => segment === '.' || segment === '..' || segment.length === 0)
		) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				path: ['pattern'],
				message: 'Invalid knowledge file pattern',
			});
		}
	});

export const readKnowledgeFileInputSchema = z
	.object({
		file: filePathSchema
			.optional()
			.describe('Exact `file` value from an earlier result. Required unless fileId is set.'),
		fileId: fileIdSchema
			.optional()
			.describe('Exact `fileId` from an earlier result. Required unless file is set.'),
		ranges: z
			.array(
				z
					.object({
						startLine: z.number().int().min(1).describe('First line, 1-based.'),
						endLine: z.number().int().min(1).describe('Last line, 1-based, at or after startLine.'),
					})
					.strict(),
			)
			.min(1)
			.max(MAX_READ_RANGES)
			.optional()
			.describe(
				'Line ranges to read, usually around search_text matches. Omit to read the whole file, which can be truncated.',
			),
	})
	.strict()
	.superRefine((input, ctx) => {
		if (!input.file && !input.fileId) {
			ctx.addIssue({
				code: z.ZodIssueCode.custom,
				message: 'Provide file or fileId',
			});
		}

		for (const [index, range] of (input.ranges ?? []).entries()) {
			if (range.endLine < range.startLine) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					path: ['ranges', index, 'endLine'],
					message: 'endLine must be greater than or equal to startLine',
				});
			}
		}
	});

export type SearchKnowledgeTextRequest = z.infer<typeof searchKnowledgeTextInputSchema>;
export type FindKnowledgeFilesRequest = z.infer<typeof findKnowledgeFilesInputSchema>;
export type ReadKnowledgeFileRequest = z.infer<typeof readKnowledgeFileInputSchema>;

export interface KnowledgeFileReference {
	file: string;
	fileId: string;
	storedAt: ExecutionDataStorageLocation;
	storageKey: string;
	displayName: string;
	mimeType: string;
	fileSizeBytes: number;
	createdAt: string;
}

/** A collection the scope can search. Its files have the `file` value `<dir>/<name>`. */
export interface KnowledgeCollectionReference {
	dir: string;
	name: string;
	description: string | null;
	fileCount: number;
}

type KnowledgeFileIdentity = Pick<KnowledgeFileReference, 'file' | 'fileId' | 'displayName'>;

export interface KnowledgeFileCitation extends KnowledgeFileIdentity {
	startLine: number;
	endLine: number;
}

export interface SearchKnowledgeTextMatch extends KnowledgeFileIdentity {
	lineNumber: number;
	text: string;
	textTruncated: boolean;
	context?: SearchKnowledgeTextContextLine[];
}

export interface SearchKnowledgeTextContextLine {
	lineNumber: number;
	text: string;
	matched: boolean;
}

export interface SearchKnowledgeTextCount extends KnowledgeFileIdentity {
	count: number;
}

export interface SearchKnowledgeTextContentResult {
	outputMode: 'content';
	matches: SearchKnowledgeTextMatch[];
	limit: number;
	hasMore: boolean;
	truncated: boolean;
}

export interface SearchKnowledgeTextFilesResult {
	outputMode: 'files_with_matches';
	files: KnowledgeFileReference[];
	limit: number;
	hasMore: boolean;
	truncated: boolean;
}

export interface SearchKnowledgeTextCountResult {
	outputMode: 'count';
	counts: SearchKnowledgeTextCount[];
	limit: number;
	hasMore: boolean;
	truncated: boolean;
}

export type SearchKnowledgeTextResult =
	| SearchKnowledgeTextContentResult
	| SearchKnowledgeTextFilesResult
	| SearchKnowledgeTextCountResult;

export interface FindKnowledgeFilesResult {
	files: KnowledgeFileReference[];
	limit: number;
	offset: number;
	hasMore: boolean;
	/** On the first page, and only when the scope has collections. */
	collections?: KnowledgeCollectionReference[];
}

export interface ReadKnowledgeFileRangeResult {
	startLine: number;
	endLine: number;
	text: string;
	citation: KnowledgeFileCitation;
}

export interface ReadKnowledgeFileResult extends KnowledgeFileIdentity {
	createdAt: string;
	ranges: ReadKnowledgeFileRangeResult[];
	truncated: boolean;
}

export function parseSearchKnowledgeTextRequest(input: unknown): SearchKnowledgeTextRequest {
	return searchKnowledgeTextInputSchema.parse(input);
}

export function parseFindKnowledgeFilesRequest(input: unknown): FindKnowledgeFilesRequest {
	return findKnowledgeFilesInputSchema.parse(input);
}

export function parseReadKnowledgeFileRequest(input: unknown): ReadKnowledgeFileRequest {
	return readKnowledgeFileInputSchema.parse(input);
}

export function parseKnowledgeFilePath(filePath: string): string {
	const trimmed = filePath.trim();
	if (
		!trimmed ||
		trimmed.length > MAX_FILE_PATH_LENGTH ||
		trimmed.startsWith('/') ||
		trimmed.includes('\\') ||
		hasControlCharacter(trimmed)
	) {
		throw new BadRequestError('Invalid knowledge file path');
	}

	const segments = trimmed.split('/');
	if (segments.some((segment) => segment === '.' || segment === '..' || segment.length === 0)) {
		throw new BadRequestError('Invalid knowledge file path');
	}

	return trimmed;
}

export function truncateKnowledgeText(
	text: string,
	maxLength: number,
): { text: string; truncated: boolean } {
	if (text.length <= maxLength) {
		return { text, truncated: false };
	}

	return { text: text.slice(0, maxLength), truncated: true };
}
