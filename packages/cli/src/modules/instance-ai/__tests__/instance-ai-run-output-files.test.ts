import type { IExecutionResponse } from '@n8n/db';
import { mock } from 'vitest-mock-extended';
import type {
	ExecutionStatus,
	IBinaryData,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	INodeTypes,
	IRunData,
	WorkflowSettingsBinaryMode,
} from 'n8n-workflow';

import { extractNodeOutput } from '../instance-ai.adapter.service';
import {
	MAX_RUN_OUTPUT_FILES,
	MAX_RUN_SKIPPED_FILES,
	storeItemFiles,
	storeRunOutputFiles,
} from '../instance-ai-run-output-files';

function binary(id: string, fileName = `${id}.png`): IBinaryData {
	return { id: `filesystem-v2:${id}`, data: 'filesystem-v2', mimeType: 'image/png', fileName };
}

/** Each node gets one run. A node with many branches gives an array of branches. */
function runOf(
	nodes: Record<string, INodeExecutionData[] | { branches: INodeExecutionData[][] }>,
): IRunData {
	return Object.fromEntries(
		Object.entries(nodes).map(([name, items]) => [
			name,
			[
				{
					startTime: 0,
					executionTime: 0,
					executionIndex: 0,
					source: [],
					data: { main: Array.isArray(items) ? [items] : items.branches },
				},
			],
		]),
	);
}

function executionOf(
	runData: IRunData,
	options: {
		redacted?: boolean;
		status?: ExecutionStatus;
		lastNodeExecuted?: string;
		binaryMode?: WorkflowSettingsBinaryMode;
		onError?: INode['onError'];
	} = {},
): IExecutionResponse {
	const nodeNames = Object.keys(runData);
	return {
		id: 'exec-1',
		status: options.status ?? 'success',
		workflowId: 'wf-1',
		workflowData: {
			nodes: nodeNames.map((name) => ({
				name,
				type: `test.${name}`,
				typeVersion: 1,
				...(options.onError ? { onError: options.onError } : {}),
			})),
			settings: options.binaryMode ? { binaryMode: options.binaryMode } : {},
		},
		data: {
			resultData: { runData, lastNodeExecuted: options.lastNodeExecuted ?? nodeNames.at(-1) },
			...(options.redacted
				? { redactionInfo: { isRedacted: true, reason: 'policy', canReveal: false } }
				: {}),
		},
	} as unknown as IExecutionResponse;
}

/** Node types with one main output, except the ones listed. */
function nodeTypesWith(outputs: Record<string, INodeTypeDescription['outputs']> = {}): INodeTypes {
	const nodeTypes = mock<INodeTypes>();
	nodeTypes.getByNameAndVersion.mockImplementation((type) =>
		mock<INodeType>({
			description: { outputs: outputs[type.replace('test.', '')] ?? ['main'] },
		}),
	);
	return nodeTypes;
}

const options = { nodeTypes: nodeTypesWith() };

const filesContext = { source: { workflowId: 'wf-1' }, combinedBinaryMode: false };

const storedFile = (b: IBinaryData) => ({
	fileId: `file-${b.fileName}`,
	fileName: b.fileName ?? 'file',
	mimeType: b.mimeType,
	sizeBytes: 3,
});

/**
 * Storage as the host does it: the binary of the conversation file "upload" is
 * that file, passed on. With `passedOnOnly`, it stores no other file.
 */
const storePassingOnUpload = async (
	b: IBinaryData,
	_source?: unknown,
	options?: { passedOnOnly?: boolean },
) => {
	if (b.id === 'filesystem-v2:upload') return { ...storedFile(b), passedOn: true as const };
	return options?.passedOnOnly ? undefined : storedFile(b);
};

describe('storeRunOutputFiles', () => {
	it('stores the files of the last node one time each, and not the files of earlier nodes', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const shared = binary('a');
		const execution = executionOf(
			runOf({
				Download: [{ json: {}, binary: { data: binary('early') } }],
				Resize: [
					{ json: {}, binary: { data: shared } },
					{ json: {}, binary: { data: shared, thumb: binary('b') } },
				],
			}),
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(storeOutputFile.mock.calls.map(([b]) => b.id)).toEqual([
			'filesystem-v2:a',
			'filesystem-v2:b',
		]);
		expect(result).toEqual({ files: [storedFile(binary('a')), storedFile(binary('b'))] });
	});

	it('does not list a conversation file that the run passes on, and does not count it against the cap', async () => {
		const storeOutputFile = vi.fn(storePassingOnUpload);
		const outputs = Array.from({ length: MAX_RUN_OUTPUT_FILES }, (_, i) => ({
			json: {},
			binary: { data: binary(`out-${i}`) },
		}));
		const execution = executionOf(
			runOf({ Edit: [{ json: {}, binary: { data: binary('upload') } }, ...outputs] }),
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES);
		expect(result.files?.map((f) => f.fileId)).not.toContain('file-upload.png');
		expect(result).not.toHaveProperty('skippedFiles');
	});

	it('lists a conversation file that the run passes on when asked, without counting it against the cap', async () => {
		const outputs = Array.from({ length: MAX_RUN_OUTPUT_FILES }, (_, i) => ({
			json: {},
			binary: { data: binary(`out-${i}`) },
		}));

		const result = await storeItemFiles(
			[{ json: {}, binary: { data: binary('upload') } }, ...outputs],
			storePassingOnUpload,
			'cap',
			{ ...filesContext, listPassedOn: true },
		);

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES + 1);
		expect(result.files?.[0]).toEqual({ ...storedFile(binary('upload')), passedOn: true });
		expect(result).not.toHaveProperty('skippedFiles');
	});

	it('gives an input file that the run passes on after the cap is full its file, and does not skip it', async () => {
		const storeOutputFile = vi.fn(storePassingOnUpload);
		const onStored = vi.fn();
		const outputs = Array.from({ length: MAX_RUN_OUTPUT_FILES + 1 }, (_, i) => ({
			json: {},
			binary: { data: binary(`out-${i}`) },
		}));
		const upload = binary('upload');

		const result = await storeItemFiles(
			[...outputs, { json: {}, binary: { data: upload } }],
			storeOutputFile,
			'cap',
			{ ...filesContext, inputBinaryIds: [upload.id ?? ''], onStored },
		);

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES);
		expect(onStored).toHaveBeenCalledWith(upload, 'file-upload.png');
		expect(result.skippedFiles).toEqual({
			total: 1,
			files: [{ fileName: 'out-10.png', reason: 'cap' }],
		});
		expect(storeOutputFile).toHaveBeenCalledTimes(MAX_RUN_OUTPUT_FILES + 1);
	});

	it('skips a binary with an input id after the cap is full, and does not let storage keep a new file', async () => {
		const storeOutputFile = vi.fn(storePassingOnUpload);
		const outputs = Array.from({ length: MAX_RUN_OUTPUT_FILES }, (_, i) => ({
			json: {},
			binary: { data: binary(`out-${i}`) },
		}));
		const changed = binary('changed');

		const result = await storeItemFiles(
			[...outputs, { json: {}, binary: { data: changed } }],
			storeOutputFile,
			'cap',
			{ ...filesContext, inputBinaryIds: [changed.id ?? ''] },
		);

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES);
		expect(result.skippedFiles).toEqual({
			total: 1,
			files: [{ fileName: 'changed.png', reason: 'cap' }],
		});
		expect(storeOutputFile).toHaveBeenLastCalledWith(changed, filesContext.source, {
			passedOnOnly: true,
		});
	});

	it('skips a file with a reason when storage gives nothing', async () => {
		const result = await storeItemFiles(
			[{ json: {}, binary: { data: binary('a') } }],
			async () => undefined,
			'cap',
			filesContext,
		);

		expect(result).toEqual({
			skippedFiles: {
				total: 1,
				files: [{ fileName: 'a.png', reason: 'the file could not be stored' }],
			},
		});
	});

	it('lists the files that were not stored', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => ({
			fileName: b.fileName ?? 'file',
			reason: 'larger than 50 MB',
		}));
		const execution = executionOf(runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }));

		await expect(storeRunOutputFiles(execution, storeOutputFile, options)).resolves.toEqual({
			skippedFiles: { total: 1, files: [{ fileName: 'a.png', reason: 'larger than 50 MB' }] },
		});
	});

	it(`stores at most ${MAX_RUN_OUTPUT_FILES} files of one run`, async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const items = Array.from({ length: MAX_RUN_OUTPUT_FILES + 2 }, (_, index) => ({
			json: {},
			binary: { data: binary(`f${index}`) },
		}));

		const result = await storeRunOutputFiles(
			executionOf(runOf({ Split: items })),
			storeOutputFile,
			options,
		);

		expect(storeOutputFile).toHaveBeenCalledTimes(MAX_RUN_OUTPUT_FILES);
		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES);
		expect(result.skippedFiles?.files).toHaveLength(2);
		expect(result.skippedFiles?.total).toBe(2);
	});

	it(`lists at most ${MAX_RUN_SKIPPED_FILES} skipped files and counts the others`, async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const total = MAX_RUN_OUTPUT_FILES + MAX_RUN_SKIPPED_FILES + 5;
		const items = Array.from({ length: total }, (_, index) => ({
			json: {},
			binary: { data: binary(`f${index}`) },
		}));

		const result = await storeRunOutputFiles(
			executionOf(runOf({ Split: items })),
			storeOutputFile,
			options,
		);

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES);
		expect(result.skippedFiles?.files).toHaveLength(MAX_RUN_SKIPPED_FILES);
		expect(result.skippedFiles?.total).toBe(MAX_RUN_SKIPPED_FILES + 5);
	});

	it('counts the files that storage rejects against the same list cap', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => ({
			fileName: b.fileName ?? 'file',
			reason: 'larger than 50 MB',
		}));
		const items = Array.from({ length: MAX_RUN_SKIPPED_FILES + 1 }, (_, index) => ({
			json: {},
			binary: { data: binary(`f${index}`) },
		}));

		const result = await storeRunOutputFiles(
			executionOf(runOf({ Split: items })),
			storeOutputFile,
			options,
		);

		expect(result.skippedFiles?.files).toHaveLength(MAX_RUN_SKIPPED_FILES);
		expect(result.skippedFiles?.total).toBe(MAX_RUN_SKIPPED_FILES + 1);
	});

	it('stores nothing from a redacted execution', async () => {
		const storeOutputFile = vi.fn();
		const execution = executionOf(
			runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }),
			{ redacted: true },
		);

		await expect(storeRunOutputFiles(execution, storeOutputFile, options)).resolves.toEqual({});
		expect(storeOutputFile).not.toHaveBeenCalled();
	});

	it.each(['waiting', 'error', 'canceled'] as const)(
		'stores nothing from a run with status %s',
		async (status) => {
			const storeOutputFile = vi.fn();
			const execution = executionOf(
				runOf({ Wait: [{ json: {}, binary: { data: binary('a') } }] }),
				{ status },
			);

			await expect(storeRunOutputFiles(execution, storeOutputFile, options)).resolves.toEqual({});
			expect(storeOutputFile).not.toHaveBeenCalled();
		},
	);

	it('passes the workflow of the run and the granted binaries to the store', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const execution = executionOf(runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }));

		await storeRunOutputFiles(execution, storeOutputFile, {
			...options,
			grantedBinaryIds: ['filesystem-v2:in'],
		});

		expect(storeOutputFile).toHaveBeenCalledWith(binary('a'), {
			workflowId: 'wf-1',
			grantedBinaryIds: ['filesystem-v2:in'],
		});
	});

	it('passes only the binaries that the caller granted, not the grant saved on the run', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const execution = executionOf(runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }));
		execution.data.binaryDataAccess = ['filesystem-v2:saved'];

		await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(storeOutputFile).toHaveBeenCalledWith(binary('a'), { workflowId: 'wf-1' });
	});

	it('stores the files of the node that ran last, not of the last node in the run data', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		// A loop ran Loop again after Process, so Loop ran last.
		const execution = executionOf(
			runOf({
				Loop: [{ json: {}, binary: { data: binary('done') } }],
				Process: [{ json: {}, binary: { data: binary('step') } }],
			}),
			{ lastNodeExecuted: 'Loop' },
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(result).toEqual({ files: [storedFile(binary('done'))] });
	});

	it('stores the files of the error output of a node that continues on error', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const execution = executionOf(
			runOf({
				Convert: {
					branches: [
						[{ json: {}, binary: { data: binary('ok') } }],
						[{ json: {}, binary: { data: binary('failed') } }],
					],
				},
			}),
			{ onError: 'continueErrorOutput' },
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(result).toEqual({ files: [storedFile(binary('ok')), storedFile(binary('failed'))] });
	});

	it('stores only the files of the declared outputs of the last node', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		// A Filter declares one output but records its discarded items as a second branch.
		const execution = executionOf(
			runOf({
				Filter: {
					branches: [
						[{ json: {}, binary: { data: binary('kept') } }],
						[{ json: {}, binary: { data: binary('discarded') } }],
					],
				},
			}),
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(result).toEqual({ files: [storedFile(binary('kept'))] });
	});

	it('stores the files of every declared output, and of every branch of dynamic outputs', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const branches = [
			[{ json: {}, binary: { data: binary('true') } }],
			[{ json: {}, binary: { data: binary('false') } }],
		];

		const declared = [
			['main', 'main'],
			'={{ $parameter.outputs }}',
		] as INodeTypeDescription['outputs'][];
		for (const outputs of declared) {
			const result = await storeRunOutputFiles(
				executionOf(runOf({ Branch: { branches } })),
				storeOutputFile,
				{ nodeTypes: nodeTypesWith({ Branch: outputs }) },
			);

			expect(result.files).toHaveLength(2);
		}
	});

	it('reads the stored files in the JSON of an item in combined binary mode', async () => {
		const storeOutputFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const execution = executionOf(
			runOf({
				Convert: [
					{
						json: {
							_files: { data: binary('a') },
							nested: [{ report: binary('b') }],
							// An inline value is any JSON that looks like a file.
							inline: { data: 'aGk=', mimeType: 'text/plain' },
						},
					},
				],
			}),
			{ binaryMode: 'combined' },
		);

		const result = await storeRunOutputFiles(execution, storeOutputFile, options);

		expect(result).toEqual({ files: [storedFile(binary('a')), storedFile(binary('b'))] });
	});

	it('does not read files in the JSON of an item in separate binary mode', async () => {
		const storeOutputFile = vi.fn();
		const execution = executionOf(
			runOf({ Convert: [{ json: { _files: { data: binary('a') } } }] }),
		);

		await expect(storeRunOutputFiles(execution, storeOutputFile, options)).resolves.toEqual({});
		expect(storeOutputFile).not.toHaveBeenCalled();
	});
});

describe('extractNodeOutput with files', () => {
	const execution = executionOf(
		runOf({
			Resize: [
				{ json: { n: 0 }, binary: { data: binary('a') } },
				{ json: { n: 1 } },
				{ json: { n: 2 }, binary: { data: binary('b'), thumb: binary('c') } },
			],
		}),
	);

	it('counts the files of the returned items and stores nothing without storeFile', async () => {
		const result = await extractNodeOutput(execution, 'Resize', { startIndex: 1 });

		expect(result.binaryFileCount).toBe(2);
		expect(result).not.toHaveProperty('files');
	});

	it('does not pass the grant saved on the run to the store, because the reader can be another user', async () => {
		const storeFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const saved = executionOf(runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }));
		saved.data.binaryDataAccess = ['filesystem-v2:a'];

		await extractNodeOutput(saved, 'Resize', { storeFile });

		expect(storeFile).toHaveBeenCalledWith(binary('a'), { workflowId: 'wf-1' });
	});

	it('stores only the files of the returned page', async () => {
		const storeFile = vi.fn(async (b: IBinaryData) => storedFile(b));

		const result = await extractNodeOutput(execution, 'Resize', { maxItems: 2, storeFile });

		expect(storeFile.mock.calls).toEqual([[binary('a'), { workflowId: 'wf-1' }]]);
		expect(result.files).toEqual([storedFile(binary('a'))]);
		expect(result.binaryFileCount).toBe(1);
	});

	it('counts and stores the files in the item JSON in combined binary mode', async () => {
		const storeFile = vi.fn(async (b: IBinaryData) => storedFile(b));
		const combined = executionOf(
			runOf({ Convert: [{ json: { _files: { data: binary('a') } } }] }),
			{ binaryMode: 'combined' },
		);

		const result = await extractNodeOutput(combined, 'Convert', { storeFile });

		expect(result.binaryFileCount).toBe(1);
		expect(result.files).toEqual([storedFile(binary('a'))]);
	});

	it('counts a binary that several items carry one time', async () => {
		const passedOn = executionOf(
			runOf({
				Resize: [
					{ json: {}, binary: { data: binary('a') } },
					{ json: {}, binary: { data: binary('a'), thumb: binary('b') } },
				],
			}),
		);

		const result = await extractNodeOutput(passedOn, 'Resize');

		expect(result.binaryFileCount).toBe(2);
	});

	it('lists a conversation file that the node passed on, marked passedOn, outside the cap', async () => {
		const items = [
			{ json: {}, binary: { data: binary('upload') } },
			...Array.from({ length: MAX_RUN_OUTPUT_FILES }, (_, i) => ({
				json: {},
				binary: { data: binary(`out-${i}`) },
			})),
		];

		const result = await extractNodeOutput(executionOf(runOf({ Edit: items })), 'Edit', {
			maxItems: 50,
			storeFile: storePassingOnUpload,
		});

		expect(result.files).toHaveLength(MAX_RUN_OUTPUT_FILES + 1);
		expect(result.files?.[0]).toMatchObject({ fileId: 'file-upload.png', passedOn: true });
		expect(result).not.toHaveProperty('skippedFiles');
	});

	it('stores nothing from a redacted execution', async () => {
		const storeFile = vi.fn();
		const redacted = executionOf(runOf({ Resize: [{ json: {}, binary: { data: binary('a') } }] }), {
			redacted: true,
		});

		const result = await extractNodeOutput(redacted, 'Resize', { storeFile });

		expect(storeFile).not.toHaveBeenCalled();
		expect(result).not.toHaveProperty('files');
	});
});

describe('storeItemFiles', () => {
	it('reports the file of each binary, including an input file that it does not list', async () => {
		const upload = binary('upload');
		const rotated = binary('rotated');
		const onStored = vi.fn();

		const result = await storeItemFiles(
			[{ binary: { data: upload } }, { binary: { data: rotated } }, { binary: { data: upload } }],
			storePassingOnUpload,
			'cap',
			{ ...filesContext, onStored },
		);

		expect(onStored.mock.calls).toEqual([
			[upload, 'file-upload.png'],
			[rotated, 'file-rotated.png'],
		]);
		expect(result).toEqual({ files: [storedFile(rotated)] });
	});
});
