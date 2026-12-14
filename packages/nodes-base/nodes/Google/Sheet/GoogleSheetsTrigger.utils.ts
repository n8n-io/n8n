import isEqual from 'lodash/isEqual';
import zip from 'lodash/zip';
import type { IDataObject, INode, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError, requestPath, requestUrl } from 'n8n-workflow';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker, type ResourceLimits } from 'node:worker_threads';

import type { RevisionWorkerData, RevisionWorkerResponse } from './GoogleSheetsTrigger.worker';
import type { SheetDataRow, SheetRangeData } from './v2/helpers/GoogleSheets.types';
import { apiRequest } from './v2/transport';

export { sheetBinaryToArrayOfArrays } from './GoogleSheetsTrigger.xlsx';

export const BINARY_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const MAX_REVISION_FILE_SIZE_BYTES = 50 * 1024 * 1024;
export const DEFAULT_REVISION_PARSE_TIMEOUT_MS = 30_000;
export const REVISION_WORKER_RESOURCE_LIMITS: ResourceLimits = {
	maxOldGenerationSizeMb: 512,
};

type DiffData = Array<{
	rowIndex: number;
	previous: SheetDataRow;
	current: SheetDataRow;
	changeType: string;
}>;

export async function getRevisionFile(
	this: IPollFunctions,
	exportLink: string,
	documentId: string,
) {
	const link = URL.canParse(exportLink) ? new URL(exportLink) : undefined;
	if (
		link?.protocol !== 'https:' ||
		link.hostname !== 'docs.google.com' ||
		link.pathname !== '/spreadsheets/export' ||
		link.searchParams.get('id') !== documentId
	) {
		throw new NodeOperationError(this.getNode(), 'Unexpected revision export link');
	}

	const qs: IDataObject = { mimeType: BINARY_MIME_TYPE };
	link.searchParams.forEach((value, key) => {
		qs[key] = value;
	});

	const response = await apiRequest.call(
		this,
		'GET',
		requestPath``,
		undefined,
		qs,
		requestUrl`https://docs.google.com/spreadsheets/export`,
		undefined,
		{
			resolveWithFullResponse: true,
			encoding: null,
			json: false,
		},
		'sheetV2Trigger',
	);

	return Buffer.isBuffer(response.body) ? response.body : Buffer.from(response.body as string);
}

// Compiled output is `GoogleSheetsTrigger.utils.js`, with
// `GoogleSheetsTrigger.worker.js` beside it. Under Vitest the source `.ts`
// runs, whose sibling `.js` is absent, so fall back to the build output
// (the package is built before tests run). `lastIndexOf` keeps the mapping
// correct even when a parent directory is also named `nodes`.
function resolveRevisionWorkerPath() {
	const { dir } = path.parse(__filename);
	const sibling = path.join(dir, 'GoogleSheetsTrigger.worker.js');
	if (existsSync(sibling)) return sibling;

	const marker = `${path.sep}nodes${path.sep}`;
	const at = dir.lastIndexOf(marker);
	const distDir = `${dir.slice(0, at)}${path.sep}dist${dir.slice(at)}`;
	return path.join(distDir, 'GoogleSheetsTrigger.worker.js');
}

function formatByteSize(bytes: number): string {
	if (bytes >= 1024 * 1024) {
		const mb = bytes / (1024 * 1024);
		return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
	}
	return `${bytes} bytes`;
}

const REVISION_TOO_LARGE_MESSAGE = 'Previous spreadsheet revision is too large to process';
const REVISION_TOO_LARGE_GUIDANCE =
	'Switch "Trigger On" to "Row Added", or reduce the spreadsheet size, switch to a different sheet for one poll, and switch back to reset the saved revision.';

function revisionTooLargeError(node: INode, byteLength: number, maxFileSizeBytes: number) {
	return new NodeOperationError(node, REVISION_TOO_LARGE_MESSAGE, {
		description: `The previous revision export (${formatByteSize(byteLength)}) exceeds the ${formatByteSize(maxFileSizeBytes)} limit. ${REVISION_TOO_LARGE_GUIDANCE}`,
	});
}

function revisionMemoryLimitError(node: INode, byteLength: number) {
	return new NodeOperationError(node, REVISION_TOO_LARGE_MESSAGE, {
		description: `The previous revision export (${formatByteSize(byteLength)}) exceeded the memory limit while unpacking. ${REVISION_TOO_LARGE_GUIDANCE}`,
	});
}

function isWorkerOutOfMemoryError(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'code' in error &&
		error.code === 'ERR_WORKER_OUT_OF_MEMORY'
	);
}

function revisionTimeoutError(node: INode) {
	return new NodeOperationError(node, 'Timed out while processing previous spreadsheet revision', {
		description:
			'The previous revision took too long to parse within the poll time budget. Narrow the range with "Data Location on Sheet", reduce the spreadsheet size, or switch "Trigger On" to "Row Added".',
	});
}

// Return a standalone transferable ArrayBuffer for the worker.
// Large Buffers from HTTP downloads own their ArrayBuffer and transfer without
// copying. Pooled Buffers (whose shared slab cannot be transferred) and
// subarray views copy only their active bytes.
function toTransferableRevisionBuffer(data: Buffer): ArrayBuffer {
	if (
		data.buffer instanceof ArrayBuffer &&
		data.byteOffset === 0 &&
		data.byteLength === data.buffer.byteLength
	) {
		return data.buffer;
	}

	const copy = new Uint8Array(data.byteLength);
	copy.set(data);
	return copy.buffer;
}

export async function sheetBinaryToArrayOfArraysInWorker(
	node: INode,
	data: Buffer,
	sheetName: string,
	range: string | undefined,
	budgetMs: number = DEFAULT_REVISION_PARSE_TIMEOUT_MS,
	maxFileSizeBytes: number = MAX_REVISION_FILE_SIZE_BYTES,
	resourceLimits: ResourceLimits = REVISION_WORKER_RESOURCE_LIMITS,
): Promise<string[][] | undefined> {
	const revisionByteLength = data.byteLength;
	if (revisionByteLength > maxFileSizeBytes) {
		throw revisionTooLargeError(node, revisionByteLength, maxFileSizeBytes);
	}

	if (budgetMs <= 0) {
		throw revisionTimeoutError(node);
	}

	const revisionBuffer = toTransferableRevisionBuffer(data);

	const worker = new Worker(resolveRevisionWorkerPath(), {
		workerData: {
			data: revisionBuffer,
			sheetName,
			range,
		} satisfies RevisionWorkerData,
		transferList: [revisionBuffer],
		resourceLimits,
	});
	let timer: NodeJS.Timeout | undefined;
	let settled = false;

	try {
		return await new Promise<string[][] | undefined>((resolve, reject) => {
			const finishResolve = (rows: string[][] | undefined) => {
				if (settled) return;
				settled = true;
				resolve(rows);
			};
			const finishReject = (error: unknown) => {
				if (settled) return;
				settled = true;
				reject(error);
			};

			timer = setTimeout(() => finishReject(revisionTimeoutError(node)), budgetMs);

			worker.once('message', (response: RevisionWorkerResponse) => {
				if (response.ok) {
					finishResolve(response.rows);
					return;
				}
				finishReject(
					new NodeOperationError(
						node,
						`Failed to parse previous spreadsheet revision: ${response.error.message}`,
					),
				);
			});
			worker.once('error', (error) => {
				if (isWorkerOutOfMemoryError(error)) {
					finishReject(revisionMemoryLimitError(node, revisionByteLength));
					return;
				}
				finishReject(new NodeOperationError(node, error));
			});
			worker.once('exit', (code) => {
				if (!settled) {
					finishReject(
						new NodeOperationError(
							node,
							`Revision parser worker stopped unexpectedly (exit code ${code})`,
						),
					);
				}
			});
		});
	} finally {
		if (timer) clearTimeout(timer);
		// Fire-and-forget: tear the thread down without blocking the result or
		// letting a terminate rejection mask the real outcome.
		void worker.terminate().catch(() => {});
	}
}

export function arrayOfArraysToJson(sheetData: SheetRangeData, columns: SheetDataRow) {
	const returnData: IDataObject[] = [];

	for (let rowIndex = 0; rowIndex < sheetData.length; rowIndex++) {
		const rowData: IDataObject = {};

		for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
			const columnName = columns[columnIndex];
			const cellValue = sheetData[rowIndex][columnIndex] || '';

			rowData[columnName] = cellValue;
		}

		returnData.push(rowData);
	}

	return returnData;
}

const getSpecificColumns = (
	row: SheetDataRow,
	selectedColumns: SheetDataRow,
	columns: SheetDataRow,
) => {
	return row ? selectedColumns.map((column) => row[columns.indexOf(column) - 1]) : [];
};

const extractVersionData = (
	data: DiffData,
	version: 'previous' | 'current',
	triggerEvent: string,
) => {
	if (triggerEvent === 'anyUpdate') {
		return data.map(({ [version]: entry, rowIndex, changeType }) =>
			entry ? [rowIndex, changeType, ...entry] : [rowIndex, changeType],
		);
	}
	return data.map(({ [version]: entry, rowIndex }) => (entry ? [rowIndex, ...entry] : [rowIndex]));
};

export function compareRevisions(
	previous: SheetRangeData,
	current: SheetRangeData,
	keyRow: number,
	includeInOutput: string,
	columnsToWatch: string[],
	dataStartIndex: number,
	event: string,
) {
	const dataLength = current.length > previous.length ? current.length : previous.length;

	const columnsRowIndex = keyRow - 1;
	const columnsInCurrent = current[columnsRowIndex];
	const columnsInPrevious = previous[columnsRowIndex];

	let columns: SheetDataRow =
		event === 'anyUpdate' ? ['row_number', 'change_type'] : ['row_number'];
	if (columnsInCurrent !== undefined && columnsInPrevious !== undefined) {
		columns =
			columnsInCurrent.length > columnsInPrevious.length
				? columns.concat(columnsInCurrent)
				: columns.concat(columnsInPrevious);
	} else if (columnsInCurrent !== undefined) {
		columns = columns.concat(columnsInCurrent);
	} else if (columnsInPrevious !== undefined) {
		columns = columns.concat(columnsInPrevious);
	}

	const diffData: DiffData = [];

	for (let i = dataStartIndex; i < dataLength; i++) {
		if (i === columnsRowIndex) {
			continue;
		}

		// sheets API omits trailing empty columns, xlsx does not - so we need to pad the shorter array
		if (Array.isArray(current[i]) && Array.isArray(previous[i])) {
			while (current[i].length < previous[i].length) {
				current[i].push('');
			}
		}

		// if columnsToWatch is defined, only compare those columns
		if (columnsToWatch?.length) {
			const currentRow = getSpecificColumns(current[i], columnsToWatch, columns);
			const previousRow = getSpecificColumns(previous[i], columnsToWatch, columns);

			if (isEqual(currentRow, previousRow)) continue;
		} else {
			if (isEqual(current[i], previous[i])) continue;
		}

		if (event === 'rowUpdate' && (!previous[i] || previous[i].every((cell) => cell === '')))
			continue;

		let changeType = 'updated';
		if (previous[i] === undefined) {
			previous[i] = current[i].map(() => '');
			changeType = 'added';
		}

		if (current[i] === undefined) continue;

		diffData.push({
			rowIndex: i + 1,
			previous: previous[i],
			current: current[i],
			changeType,
		});
	}

	if (includeInOutput === 'old') {
		return arrayOfArraysToJson(extractVersionData(diffData, 'previous', event), columns);
	}
	if (includeInOutput === 'both') {
		const previousData = arrayOfArraysToJson(
			extractVersionData(diffData, 'previous', event),
			columns,
		).map((row) => ({ previous: row }));

		const currentData = arrayOfArraysToJson(
			extractVersionData(diffData, 'current', event),
			columns,
		).map((row) => ({ current: row }));

		const differences = currentData.map(({ current: currentRow }, index) => {
			const { row_number, ...rest } = currentRow;
			const returnData: IDataObject = {};
			returnData.row_number = row_number;

			Object.keys(rest).forEach((key) => {
				const previousValue = previousData[index].previous[key];
				const currentValue = currentRow[key];

				if (isEqual(previousValue, currentValue)) return;

				returnData[key] = {
					previous: previousValue,
					current: currentValue,
				};
			});
			return { differences: returnData };
		});

		return zip(previousData, currentData, differences).map((row) => Object.assign({}, ...row));
	}

	return arrayOfArraysToJson(extractVersionData(diffData, 'current', event), columns);
}
