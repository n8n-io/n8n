import isEqual from 'lodash/isEqual';
import zip from 'lodash/zip';
import type { IDataObject, INode, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError, requestPath, requestUrl } from 'n8n-workflow';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import type { RevisionWorkerData, RevisionWorkerResponse } from './GoogleSheetsTrigger.worker';
import {
	countA1RangeCells,
	sheetBinaryToArrayOfArrays,
	trySheetBinaryToArrayOfArraysInline,
	type InlineSheetParseResult,
} from './GoogleSheetsTrigger.xlsx';
import type { SheetDataRow, SheetRangeData } from './v2/helpers/GoogleSheets.types';
import { apiRequest } from './v2/transport';

export { sheetBinaryToArrayOfArrays };

export const BINARY_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
// Parse small revisions inline to avoid worker startup overhead (~80-90 ms)
// and single-slot queue contention for typical small sheets. Inline parsing is
// gated on compressed size, uncompressed ZIP size, and effective A1 cell count
// so small exports with large grids or wide ranges still go to the worker.
export const MAX_INLINE_REVISION_FILE_SIZE_BYTES = 128 * 1024;
export const MAX_INLINE_REVISION_UNCOMPRESSED_BYTES = 1024 * 1024;
export const MAX_INLINE_REVISION_CELLS = 50_000;
// SheetJS expands compressed XLSX roughly 30-35x in V8 heap; 25 MB keeps
// parsing safely within a 1 GB default worker heap (2 GB container) while
// still covering ~100k x 30 sheets (~20-22 MB compressed).
export const MAX_REVISION_FILE_SIZE_BYTES = 25 * 1024 * 1024;
// Bound retained revision buffers waiting for the single worker slot so many
// concurrent large-sheet triggers cannot accumulate unbounded main-process memory.
export const MAX_QUEUED_REVISION_BYTES = MAX_REVISION_FILE_SIZE_BYTES * 2;
export const MAX_REVISION_WORKER_WAITERS = 16;

// Only classify a queued worker timeout as `busy` when queue waiting consumed
// more than half of the poll's budget; otherwise the sheet's own parse used
// most of the budget and should surface `revisionTimeoutError`.
const MIN_PARSE_BUDGET_SHARE_FOR_TIMEOUT_ERROR = 0.5;

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_DIRECTORY_HEADER_SIGNATURE = 0x02014b50;
const ZIP_EOCD_MIN_SIZE = 22;
const ZIP_MAX_COMMENT_LENGTH = 65_535;
const ZIP_CENTRAL_DIRECTORY_HEADER_MIN_SIZE = 46;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;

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

function revisionTooLargeError(node: INode, byteLength: number, maxFileSizeBytes: number) {
	return new NodeOperationError(node, 'Previous spreadsheet revision is too large to process', {
		description: `The previous revision export (${formatByteSize(byteLength)}) exceeds the ${formatByteSize(maxFileSizeBytes)} limit. Switch "Trigger On" to "Row Added", or reduce the spreadsheet size, switch to a different sheet for one poll, and switch back to reset the saved revision.`,
	});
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

// Whitelist check for inline parsing: read the ZIP Central Directory to bound
// total uncompressed XML bytes before calling XLSX.read on the main thread.
// Any non-ZIP, ZIP64, or malformed buffer returns false and falls through to
// the worker.
function isZipWithinUncompressedLimit(data: Buffer, maxUncompressedBytes: number): boolean {
	if (data.byteLength < ZIP_EOCD_MIN_SIZE) {
		return false;
	}

	const minEocdOffset = Math.max(0, data.byteLength - ZIP_EOCD_MIN_SIZE - ZIP_MAX_COMMENT_LENGTH);
	let eocdOffset = -1;
	for (let offset = data.byteLength - ZIP_EOCD_MIN_SIZE; offset >= minEocdOffset; offset--) {
		if (
			data.readUInt32LE(offset) === ZIP_EOCD_SIGNATURE &&
			offset + ZIP_EOCD_MIN_SIZE + data.readUInt16LE(offset + 20) === data.byteLength
		) {
			eocdOffset = offset;
			break;
		}
	}
	if (eocdOffset === -1) {
		return false;
	}

	const diskNumber = data.readUInt16LE(eocdOffset + 4);
	const centralDirDisk = data.readUInt16LE(eocdOffset + 6);
	const entryCount = data.readUInt16LE(eocdOffset + 10);
	const centralDirSize = data.readUInt32LE(eocdOffset + 12);
	const centralDirOffset = data.readUInt32LE(eocdOffset + 16);

	if (
		diskNumber !== 0 ||
		centralDirDisk !== 0 ||
		entryCount === ZIP64_SENTINEL_16 ||
		centralDirSize === ZIP64_SENTINEL_32 ||
		centralDirOffset === ZIP64_SENTINEL_32 ||
		centralDirOffset + centralDirSize > eocdOffset
	) {
		return false;
	}

	const centralDirEnd = centralDirOffset + centralDirSize;
	let pos = centralDirOffset;
	let totalUncompressed = 0;

	for (let i = 0; i < entryCount; i++) {
		if (pos + ZIP_CENTRAL_DIRECTORY_HEADER_MIN_SIZE > centralDirEnd) {
			return false;
		}
		if (data.readUInt32LE(pos) !== ZIP_CENTRAL_DIRECTORY_HEADER_SIGNATURE) {
			return false;
		}

		const uncompressedSize = data.readUInt32LE(pos + 24);
		if (uncompressedSize === ZIP64_SENTINEL_32) {
			return false;
		}
		totalUncompressed += uncompressedSize;
		if (totalUncompressed > maxUncompressedBytes) {
			return false;
		}

		const fileNameLength = data.readUInt16LE(pos + 28);
		const extraFieldLength = data.readUInt16LE(pos + 30);
		const commentLength = data.readUInt16LE(pos + 32);
		pos +=
			ZIP_CENTRAL_DIRECTORY_HEADER_MIN_SIZE + fileNameLength + extraFieldLength + commentLength;
		if (pos > centralDirEnd) {
			return false;
		}
	}

	return true;
}

function canAttemptInlineRevisionParse(data: Buffer, range: string | undefined): boolean {
	if (data.byteLength > MAX_INLINE_REVISION_FILE_SIZE_BYTES) {
		return false;
	}
	if (range !== undefined) {
		const rangeCells = countA1RangeCells(range);
		if (rangeCells === undefined || rangeCells > MAX_INLINE_REVISION_CELLS) {
			return false;
		}
	}
	return isZipWithinUncompressedLimit(data, MAX_INLINE_REVISION_UNCOMPRESSED_BYTES);
}

export type RevisionParseResult =
	| { status: 'parsed'; rows: string[][] }
	| { status: 'missingSheet' }
	| { status: 'busy' };

type SlotAcquisition = 'immediate' | 'queued' | 'busy';

interface RevisionWorkerWaiter {
	byteLength: number;
	wake: () => void;
}

// Run at most one revision worker at a time across all trigger nodes so
// concurrent polls on different sheets cannot stack unpacked SheetJS heaps
// and trigger a container OOM kill.
let revisionWorkerBusy = false;
let queuedRevisionBytes = 0;
const revisionWorkerWaiters: RevisionWorkerWaiter[] = [];

function releaseRevisionWorkerSlot(): void {
	const next = revisionWorkerWaiters.shift();
	if (next) {
		queuedRevisionBytes -= next.byteLength;
		next.wake();
	} else {
		revisionWorkerBusy = false;
	}
}

async function acquireRevisionWorkerSlot(
	deadline: number,
	byteLength: number,
): Promise<SlotAcquisition> {
	if (!revisionWorkerBusy) {
		revisionWorkerBusy = true;
		return 'immediate';
	}

	if (
		revisionWorkerWaiters.length >= MAX_REVISION_WORKER_WAITERS ||
		queuedRevisionBytes + byteLength > MAX_QUEUED_REVISION_BYTES
	) {
		return 'busy';
	}

	const remainingMs = deadline - Date.now();
	if (remainingMs <= 0) {
		return 'busy';
	}

	return await new Promise<SlotAcquisition>((resolve) => {
		const waiter: RevisionWorkerWaiter = {
			byteLength,
			wake: () => {
				clearTimeout(waitTimer);
				resolve('queued');
			},
		};
		const waitTimer = setTimeout(() => {
			const idx = revisionWorkerWaiters.indexOf(waiter);
			if (idx !== -1) {
				revisionWorkerWaiters.splice(idx, 1);
				queuedRevisionBytes -= waiter.byteLength;
			}
			resolve('busy');
		}, remainingMs);

		queuedRevisionBytes += byteLength;
		revisionWorkerWaiters.push(waiter);
	});
}

export async function sheetBinaryToArrayOfArraysInWorker(
	node: INode,
	data: Buffer,
	sheetName: string,
	range: string | undefined,
	budgetMs: number,
	maxFileSizeBytes: number = MAX_REVISION_FILE_SIZE_BYTES,
): Promise<RevisionParseResult> {
	if (data.byteLength > maxFileSizeBytes) {
		throw revisionTooLargeError(node, data.byteLength, maxFileSizeBytes);
	}

	if (budgetMs <= 0) {
		throw revisionTimeoutError(node);
	}

	if (canAttemptInlineRevisionParse(data, range)) {
		let inlineResult: InlineSheetParseResult;
		try {
			inlineResult = trySheetBinaryToArrayOfArraysInline(
				data,
				sheetName,
				range,
				MAX_INLINE_REVISION_CELLS,
			);
		} catch (error: unknown) {
			const message = error instanceof Error ? error.message : String(error);
			throw new NodeOperationError(
				node,
				`Failed to parse previous spreadsheet revision: ${message}`,
			);
		}
		if (inlineResult.status !== 'tooManyCells') {
			return inlineResult;
		}
	}

	const deadline = Date.now() + budgetMs;
	const slot = await acquireRevisionWorkerSlot(deadline, data.byteLength);
	if (slot === 'busy') {
		return { status: 'busy' };
	}

	let worker: Worker | undefined;
	let timer: NodeJS.Timeout | undefined;
	let settled = false;

	try {
		const remainingBudgetMs = deadline - Date.now();
		if (remainingBudgetMs <= 0) {
			if (slot === 'queued') {
				return { status: 'busy' };
			}
			throw revisionTimeoutError(node);
		}

		const revisionBuffer = toTransferableRevisionBuffer(data);

		const activeWorker = new Worker(resolveRevisionWorkerPath(), {
			workerData: {
				data: revisionBuffer,
				sheetName,
				range,
			} satisfies RevisionWorkerData,
			transferList: [revisionBuffer],
		});
		worker = activeWorker;

		const result = await new Promise<RevisionParseResult>((resolve, reject) => {
			const finishResolve = (parseResult: RevisionParseResult) => {
				if (settled) return;
				settled = true;
				resolve(parseResult);
			};
			const finishReject = (error: unknown) => {
				if (settled) return;
				settled = true;
				reject(error);
			};

			const queueStarved =
				slot === 'queued' &&
				remainingBudgetMs < budgetMs * MIN_PARSE_BUDGET_SHARE_FOR_TIMEOUT_ERROR;

			timer = setTimeout(() => {
				if (queueStarved) {
					// Waiting behind another trigger consumed most of this poll's budget,
					// so defer instead of blaming this sheet's size.
					finishResolve({ status: 'busy' });
					return;
				}
				finishReject(revisionTimeoutError(node));
			}, remainingBudgetMs);

			activeWorker.once('message', (response: RevisionWorkerResponse) => {
				if (response.ok) {
					finishResolve(
						response.rows === undefined
							? { status: 'missingSheet' }
							: { status: 'parsed', rows: response.rows },
					);
					return;
				}
				finishReject(
					new NodeOperationError(
						node,
						`Failed to parse previous spreadsheet revision: ${response.error.message}`,
					),
				);
			});
			activeWorker.once('error', (error) => {
				finishReject(new NodeOperationError(node, error));
			});
			activeWorker.once('exit', (code) => {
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

		return result;
	} finally {
		if (timer) clearTimeout(timer);
		if (worker) {
			// Wait for the worker isolate to finish shutting down before releasing
			// the slot and returning so two unpacked heaps never overlap and the
			// worker heap is freed before the caller diffs rows, without letting a
			// terminate error mask the real outcome.
			try {
				await worker.terminate();
			} catch {
				// Ignore termination errors so they never mask the parse outcome.
			}
		}
		releaseRevisionWorkerSlot();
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
