import type { BuiltTool } from '@n8n/agents';
import { mock } from 'vitest-mock-extended';

import type { KnowledgeConsumerScope } from '@/modules/knowledge/knowledge-consumer-scope';
import type { KnowledgeRetriever } from '@/modules/knowledge/knowledge-retriever';

import type {
	FinishKnowledgeToolCall,
	KnowledgeToolCall,
} from '../../../agent-knowledge-usage-tracker';
import { createKnowledgeRetrievalTools } from '../search-knowledge.tool';

const scope: KnowledgeConsumerScope = { kind: 'agent', projectId: 'project-1', agentId: 'agent-1' };

function buildTool(
	retriever: KnowledgeRetriever,
	toolName: 'find_file' | 'search_text' | 'read_file',
	startToolCall: (
		runId: string | undefined,
		call: KnowledgeToolCall,
	) => FinishKnowledgeToolCall = () => () => {},
	getKnowledgeUnavailableReason?: () => Promise<string | undefined>,
): BuiltTool {
	const tool = createKnowledgeRetrievalTools({
		scope,
		retriever,
		startToolCall,
		getKnowledgeUnavailableReason,
	})
		.map((builder) => builder.build())
		.find((candidate) => candidate.name === toolName);

	if (!tool) {
		throw new Error(`Expected ${toolName} tool to be built`);
	}
	return tool;
}

function mockToolCallTracking() {
	const finishToolCall = vi.fn<FinishKnowledgeToolCall>();
	const startToolCall = vi.fn().mockReturnValue(finishToolCall);
	return { startToolCall, finishToolCall };
}

/** Length of the JSON that the model gets for this tool output. */
function modelOutputLength(tool: BuiltTool, output: unknown): number {
	const modelOutput = tool.toModelOutput ? tool.toModelOutput(output) : output;
	return JSON.stringify(modelOutput).length;
}

function getToolHandler(tool: BuiltTool): NonNullable<BuiltTool['handler']> {
	if (!tool.handler) {
		throw new Error(`Expected ${tool.name} tool to have a handler`);
	}
	return tool.handler;
}

describe('createKnowledgeRetrievalTools', () => {
	it('finds files through the knowledge retriever with the agent scope', async () => {
		const retriever = mock<KnowledgeRetriever>();
		retriever.findFiles.mockResolvedValue({
			files: [],
			limit: 20,
			offset: 0,
			hasMore: false,
		});
		const tool = buildTool(retriever, 'find_file');
		const input = { pattern: '*' };

		await getToolHandler(tool)(input, {
			persistence: { threadId: 'thread-1', resourceId: 'integration:slack:U123' },
		});

		expect(retriever.findFiles).toHaveBeenCalledWith(scope, input);
	});

	it('searches with the agent scope regardless of the memory resource', async () => {
		const retriever = mock<KnowledgeRetriever>();
		retriever.searchText.mockResolvedValue({
			outputMode: 'content',
			matches: [],
			limit: 10,
			hasMore: false,
			truncated: false,
		});
		const tool = buildTool(retriever, 'search_text');
		const input = { pattern: 'needle', path: ['notes.txt'] };

		await getToolHandler(tool)(input, {
			persistence: { threadId: 'thread-1', resourceId: 'integration:slack:U123' },
		});

		expect(retriever.searchText).toHaveBeenCalledWith(scope, input, expect.any(Object));
	});

	it('reads with the agent scope regardless of the memory resource', async () => {
		const retriever = mock<KnowledgeRetriever>();
		retriever.readFile.mockResolvedValue({
			file: 'notes.txt',
			fileId: 'file-1',
			displayName: 'notes.txt',
			createdAt: '2026-10-01T00:00:00.000Z',
			ranges: [],
			truncated: false,
		});
		const tool = buildTool(retriever, 'read_file');
		const input = { file: 'notes.txt', ranges: [{ startLine: 1, endLine: 3 }] };

		await getToolHandler(tool)(input, {
			persistence: { threadId: 'thread-1', resourceId: 'integration:slack:U123' },
		});

		expect(retriever.readFile).toHaveBeenCalledWith(scope, input, expect.any(Object));
	});

	it.each([
		['find_file', 'file_find', { pattern: '*' }],
		['search_text', 'file_search', { pattern: 'refund' }],
		['read_file', 'file_read', { file: 'notes.txt' }],
	] as const)(
		'records one %s call with the size of the output that the model gets',
		async (toolName, call, input) => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.findFiles.mockResolvedValue({
				files: [],
				limit: 20,
				offset: 0,
				hasMore: false,
			});
			retriever.searchText.mockResolvedValue({
				outputMode: 'content',
				matches: [],
				limit: 10,
				hasMore: false,
				truncated: false,
			});
			retriever.readFile.mockResolvedValue({
				file: 'notes.txt',
				fileId: 'file-1',
				displayName: 'notes.txt',
				createdAt: '2026-10-01T00:00:00.000Z',
				ranges: [],
				truncated: false,
			});
			const tool = buildTool(retriever, toolName, startToolCall);

			const output = await getToolHandler(tool)(input, { runId: 'run-1' });

			expect(startToolCall).toHaveBeenCalledTimes(1);
			expect(startToolCall).toHaveBeenCalledWith('run-1', call);
			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({
					failed: false,
					contentChars: modelOutputLength(tool, output),
				}),
			);
		},
	);

	it('records the size of the shortened text when the model gets only part of a file', async () => {
		const { startToolCall, finishToolCall } = mockToolCallTracking();
		const retriever = mock<KnowledgeRetriever>();
		const file = { file: 'notes.txt', fileId: 'file-1', displayName: 'notes.txt' };
		const longText = 'a'.repeat(20_000);
		retriever.readFile.mockResolvedValue({
			...file,
			createdAt: '2026-10-01T00:00:00.000Z',
			ranges: [
				{
					startLine: 1,
					endLine: 500,
					text: longText,
					citation: { ...file, startLine: 1, endLine: 500 },
				},
			],
			truncated: false,
		});
		const tool = buildTool(retriever, 'read_file', startToolCall);

		const output = await getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

		const contentChars = modelOutputLength(tool, output);
		expect(contentChars).toBeLessThan(longText.length);
		expect(finishToolCall).toHaveBeenCalledWith({
			failed: false,
			contentChars,
			showedCollectionFile: false,
			readFile: { fileId: 'file-1', uploadedAt: '2026-10-01T00:00:00.000Z' },
		});
	});

	it('records a call that fails as failed, with no content characters', async () => {
		const { startToolCall, finishToolCall } = mockToolCallTracking();
		const retriever = mock<KnowledgeRetriever>();
		retriever.searchText.mockRejectedValue(new Error('search failed'));
		const tool = buildTool(retriever, 'search_text', startToolCall);

		await getToolHandler(tool)({ pattern: 'refund' }, { runId: 'run-1' });

		expect(startToolCall).toHaveBeenCalledWith('run-1', 'file_search');
		expect(finishToolCall).toHaveBeenCalledWith({
			failed: true,
			targetedOnlyCollections: false,
			searchDurationMs: expect.any(Number),
			errorType: 'Error',
		});
	});

	it.each([
		['content', { outputMode: 'content', matches: [] }, true],
		[
			'content',
			{
				outputMode: 'content',
				matches: [
					{
						file: 'notes.txt',
						fileId: 'file-1',
						displayName: 'notes.txt',
						lineNumber: 1,
						text: 'refund',
						textTruncated: false,
					},
				],
			},
			false,
		],
		['files_with_matches', { outputMode: 'files_with_matches', files: [] }, true],
		[
			'count',
			{
				outputMode: 'count',
				counts: [{ file: 'notes.txt', fileId: 'file-1', displayName: 'notes.txt', count: 0 }],
			},
			true,
		],
	] as const)(
		'passes the duration of a search_text call in %s mode, and whether it found nothing',
		async (_mode, searchResult, emptySearch) => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.searchText.mockResolvedValue({
				...searchResult,
				limit: 10,
				hasMore: false,
				truncated: false,
			} as never);
			const tool = buildTool(retriever, 'search_text', startToolCall);

			await getToolHandler(tool)({ pattern: 'refund' }, { runId: 'run-1' });

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({
					failed: false,
					searchDurationMs: expect.any(Number),
					emptySearch,
				}),
			);
		},
	);

	it('passes the upload time of the file that read_file read, but not to the model', async () => {
		const { startToolCall, finishToolCall } = mockToolCallTracking();
		const retriever = mock<KnowledgeRetriever>();
		retriever.readFile.mockResolvedValue({
			file: 'notes.txt',
			fileId: 'file-1',
			displayName: 'notes.txt',
			createdAt: '2026-10-01T00:00:00.000Z',
			ranges: [],
			truncated: false,
		});
		const tool = buildTool(retriever, 'read_file', startToolCall);

		const output = await getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

		expect(finishToolCall).toHaveBeenCalledWith(
			expect.objectContaining({
				failed: false,
				readFile: { fileId: 'file-1', uploadedAt: '2026-10-01T00:00:00.000Z' },
			}),
		);
		expect(tool.toModelOutput?.(output)).not.toHaveProperty('createdAt');
	});

	it('passes no upload time for a read that fails', async () => {
		const { startToolCall, finishToolCall } = mockToolCallTracking();
		const retriever = mock<KnowledgeRetriever>();
		retriever.readFile.mockRejectedValue(new Error('read failed'));
		const tool = buildTool(retriever, 'read_file', startToolCall);

		await getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

		expect(finishToolCall).toHaveBeenCalledWith({ failed: true, targetedOnlyCollections: false });
	});

	describe('collection files', () => {
		const fileRef = (file: string) => ({
			file,
			fileId: `id-${file}`,
			displayName: file,
			storedAt: 'fs' as const,
			storageKey: `key-${file}`,
			mimeType: 'text/plain',
			fileSizeBytes: 1,
			createdAt: '2026-10-01T00:00:00.000Z',
		});
		const identity = (file: string) => ({ file, fileId: `id-${file}`, displayName: file });
		const searchEnvelope = { limit: 10, hasMore: false, truncated: false };

		async function runFind(files: string[], input = { pattern: '*' }) {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.findFiles.mockResolvedValue({
				files: files.map(fileRef),
				limit: 20,
				offset: 0,
				hasMore: false,
				collections: [{ dir: 'handbook', name: 'Handbook', description: null, fileCount: 1 }],
			});
			await getToolHandler(buildTool(retriever, 'find_file', startToolCall))(input, {
				runId: 'run-1',
			});
			return finishToolCall;
		}

		it('marks a find_file call that listed a collection file as a hit', async () => {
			const finish = await runFind(['notes.txt', 'handbook/refunds.md']);

			expect(finish).toHaveBeenCalledWith(expect.objectContaining({ showedCollectionFile: true }));
		});

		it('does not mark a find_file call with own files only, even if collections are listed', async () => {
			const finish = await runFind(['notes.txt']);

			expect(finish).toHaveBeenCalledWith(expect.objectContaining({ showedCollectionFile: false }));
		});

		it.each([
			[
				'content',
				{
					outputMode: 'content',
					matches: [
						{ ...identity('handbook/a.md'), lineNumber: 1, text: 'x', textTruncated: false },
					],
				},
			],
			[
				'files_with_matches',
				{ outputMode: 'files_with_matches', files: [fileRef('handbook/a.md')] },
			],
			['count', { outputMode: 'count', counts: [{ ...identity('handbook/a.md'), count: 2 }] }],
		] as const)('marks a search_text call in %s mode as a hit', async (_mode, result) => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.searchText.mockResolvedValue({ ...result, ...searchEnvelope } as never);

			await getToolHandler(buildTool(retriever, 'search_text', startToolCall))(
				{ pattern: 'refund' },
				{ runId: 'run-1' },
			);

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({ showedCollectionFile: true }),
			);
		});

		it.each([
			[
				'count mode with a zero count on a collection file',
				{ outputMode: 'count', counts: [{ ...identity('handbook/a.md'), count: 0 }] },
			],
			[
				'own files only',
				{
					outputMode: 'content',
					matches: [{ ...identity('notes.txt'), lineNumber: 1, text: 'x', textTruncated: false }],
				},
			],
		] as const)('does not mark a search_text call as a hit for %s', async (_name, result) => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.searchText.mockResolvedValue({ ...result, ...searchEnvelope } as never);

			await getToolHandler(buildTool(retriever, 'search_text', startToolCall))(
				{ pattern: 'refund' },
				{ runId: 'run-1' },
			);

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({ showedCollectionFile: false }),
			);
		});

		it('bases a search_text hit on what the model gets, not on the full result', async () => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			const ownMatches = Array.from({ length: 8 }, (_, index) => ({
				...identity('notes.txt'),
				lineNumber: index + 1,
				text: 'x',
				textTruncated: false,
			}));
			retriever.searchText.mockResolvedValue({
				outputMode: 'content',
				matches: [
					...ownMatches,
					{ ...identity('handbook/a.md'), lineNumber: 1, text: 'x', textTruncated: false },
				],
				...searchEnvelope,
			});

			await getToolHandler(buildTool(retriever, 'search_text', startToolCall))(
				{ pattern: 'refund' },
				{ runId: 'run-1' },
			);

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({ showedCollectionFile: false }),
			);
		});

		it.each([
			['a collection file', 'handbook/a.md', true],
			['an own file', 'notes.txt', false],
		] as const)('marks a read_file call of %s', async (_name, file, showedCollectionFile) => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.readFile.mockResolvedValue({
				...identity(file),
				createdAt: '2026-10-01T00:00:00.000Z',
				ranges: [],
				truncated: false,
			});

			await getToolHandler(buildTool(retriever, 'read_file', startToolCall))(
				{ file },
				{ runId: 'run-1' },
			);

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({ showedCollectionFile }),
			);
		});

		async function runFailing(
			toolName: 'find_file' | 'search_text' | 'read_file',
			input: Record<string, unknown>,
		) {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.findFiles.mockRejectedValue(new Error('failed'));
			retriever.searchText.mockRejectedValue(new Error('failed'));
			retriever.readFile.mockRejectedValue(new Error('failed'));
			await getToolHandler(buildTool(retriever, toolName, startToolCall))(input, {
				runId: 'run-1',
			});
			return finishToolCall;
		}

		it.each([
			['find_file', { pattern: 'handbook/*' }, true],
			['find_file', { pattern: '*.pdf' }, false],
			['search_text', { pattern: 'a', path: ['handbook/a.md', 'handbook/b.md'] }, true],
			['search_text', { pattern: 'a', path: ['handbook/a.md', 'notes.txt'] }, false],
			['search_text', { pattern: 'a', path: ['handbook'] }, false],
			['search_text', { pattern: 'a' }, false],
			['read_file', { file: 'handbook/a.md' }, true],
			['read_file', { file: 'notes.txt' }, false],
			['read_file', { fileId: 'file-1' }, false],
		] as const)(
			'on a failed %s call with %j, sets targetedOnlyCollections to %s',
			async (tool, input, scoped) => {
				const finish = await runFailing(tool, input);

				expect(finish).toHaveBeenCalledWith(
					expect.objectContaining({ failed: true, targetedOnlyCollections: scoped }),
				);
			},
		);
	});

	describe('waiting times to prepare the sandbox and the mirror', () => {
		const wait = { sandboxWaitMs: 3000, mirrorWaitMs: 850 };

		it('passes the wait that the retriever reports for a search_text call', async () => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.searchText.mockImplementation(async (_scope, _request, observer) => {
				observer?.onPreparationWait?.(wait);
				return { outputMode: 'content', matches: [], limit: 10, hasMore: false, truncated: false };
			});
			const tool = buildTool(retriever, 'search_text', startToolCall);

			await getToolHandler(tool)({ pattern: 'refund' }, { runId: 'run-1' });

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({
					failed: false,
					searchDurationMs: expect.any(Number),
					preparationWait: wait,
				}),
			);
		});

		it('passes the wait that the retriever reports for a read_file call', async () => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.readFile.mockImplementation(async (_scope, _request, observer) => {
				observer?.onPreparationWait?.(wait);
				return {
					file: 'notes.txt',
					fileId: 'file-1',
					displayName: 'notes.txt',
					createdAt: '2026-10-01T00:00:00.000Z',
					ranges: [],
					truncated: false,
				};
			});
			const tool = buildTool(retriever, 'read_file', startToolCall);

			await getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

			expect(finishToolCall).toHaveBeenCalledWith(
				expect.objectContaining({
					readFile: { fileId: 'file-1', uploadedAt: '2026-10-01T00:00:00.000Z' },
					preparationWait: wait,
				}),
			);
		});

		it('keeps the wait of a call that fails after the sandbox step', async () => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.readFile.mockImplementation(async (_scope, _request, observer) => {
				observer?.onPreparationWait?.(wait);
				throw new Error('mirror sync failed');
			});
			const tool = buildTool(retriever, 'read_file', startToolCall);

			await getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

			expect(finishToolCall).toHaveBeenCalledWith({
				failed: true,
				targetedOnlyCollections: false,
				preparationWait: wait,
			});
		});

		it('passes no wait when the call ends before the sandbox step', async () => {
			const { startToolCall, finishToolCall } = mockToolCallTracking();
			const retriever = mock<KnowledgeRetriever>();
			retriever.readFile.mockRejectedValue(new Error('Unknown knowledge file'));
			const tool = buildTool(retriever, 'read_file', startToolCall);

			await getToolHandler(tool)({ file: 'missing.txt' }, { runId: 'run-1' });

			expect(finishToolCall).toHaveBeenCalledWith({ failed: true, targetedOnlyCollections: false });
		});
	});

	it('counts a call before the knowledge retriever answers', async () => {
		const { startToolCall, finishToolCall } = mockToolCallTracking();
		const retriever = mock<KnowledgeRetriever>();
		retriever.readFile.mockReturnValue(new Promise(() => {}));
		const tool = buildTool(retriever, 'read_file', startToolCall);

		void getToolHandler(tool)({ file: 'notes.txt' }, { runId: 'run-1' });

		expect(startToolCall).toHaveBeenCalledWith('run-1', 'file_read');
		expect(finishToolCall).not.toHaveBeenCalled();
	});

	describe('when knowledge is unavailable', () => {
		const unavailableMessage = 'Knowledge is off: this agent is over its limit.';

		it.each([
			['find_file', { pattern: '*' }, 'file_find'],
			['search_text', { pattern: 'refund' }, 'file_search'],
			['read_file', { file: 'notes.txt' }, 'file_read'],
		] as const)(
			'returns the message as the error result of %s without calling the retriever',
			async (toolName, input, trackedCall) => {
				const { startToolCall, finishToolCall } = mockToolCallTracking();
				const retriever = mock<KnowledgeRetriever>();
				const tool = buildTool(retriever, toolName, startToolCall, async () => unavailableMessage);

				const output = await getToolHandler(tool)(input, { runId: 'run-1' });

				expect(output).toEqual({ error: unavailableMessage, errorType: 'KnowledgeUnavailable' });
				expect(retriever.findFiles).not.toHaveBeenCalled();
				expect(retriever.searchText).not.toHaveBeenCalled();
				expect(retriever.readFile).not.toHaveBeenCalled();
				expect(startToolCall).toHaveBeenCalledWith('run-1', trackedCall);
				expect(finishToolCall).toHaveBeenCalledWith(expect.objectContaining({ failed: true }));
			},
		);

		it('runs the retriever when the check passes', async () => {
			const retriever = mock<KnowledgeRetriever>();
			retriever.findFiles.mockResolvedValue({ files: [], limit: 20, offset: 0, hasMore: false });
			const getKnowledgeUnavailableReason = vi.fn().mockResolvedValue(undefined);
			const tool = buildTool(retriever, 'find_file', undefined, getKnowledgeUnavailableReason);

			await getToolHandler(tool)({ pattern: '*' }, {});

			expect(getKnowledgeUnavailableReason).toHaveBeenCalledTimes(1);
			expect(retriever.findFiles).toHaveBeenCalledTimes(1);
		});
	});
});
