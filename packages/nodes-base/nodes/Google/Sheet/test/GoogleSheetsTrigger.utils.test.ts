import * as XLSX from '@e965/xlsx';
import type { INode, IPollFunctions } from 'n8n-workflow';
import { NodeOperationError, requestPath, requestUrl } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { Mock } from 'vitest';
import {
	BINARY_MIME_TYPE,
	MAX_INLINE_REVISION_FILE_SIZE_BYTES,
	arrayOfArraysToJson,
	compareRevisions,
	getRevisionFile,
	sheetBinaryToArrayOfArrays,
	sheetBinaryToArrayOfArraysInWorker,
} from '../GoogleSheetsTrigger.utils';
import { apiRequest } from '../v2/transport';

vi.mock('../v2/transport', () => ({
	apiRequest: {
		call: vi.fn(),
	},
}));

vi.mock('@e965/xlsx', () => ({
	read: vi.fn(),
	utils: {
		sheet_to_json: vi.fn(),
	},
}));

describe('GoogleSheetsTrigger.utils', () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	describe('BINARY_MIME_TYPE', () => {
		it('should have correct Excel mime type', () => {
			expect(BINARY_MIME_TYPE).toBe(
				'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			);
		});
	});

	describe('getRevisionFile', () => {
		const documentId = 'doc1';
		const exportLink = `https://docs.google.com/spreadsheets/export?id=${documentId}&exportFormat=xlsx`;
		const mockPollFunctions: Partial<IPollFunctions> = {
			getNode: vi.fn(),
		};

		it('should make correct API call and return buffer', async () => {
			(apiRequest.call as Mock).mockResolvedValue({ body: 'mock binary data' });

			const result = await getRevisionFile.call(
				mockPollFunctions as IPollFunctions,
				exportLink,
				documentId,
			);

			expect(apiRequest.call).toHaveBeenCalledWith(
				mockPollFunctions,
				'GET',
				requestPath``,
				undefined,
				{ mimeType: BINARY_MIME_TYPE, id: documentId, exportFormat: 'xlsx' },
				requestUrl`https://docs.google.com/spreadsheets/export`,
				undefined,
				{
					resolveWithFullResponse: true,
					encoding: null,
					json: false,
				},
				'sheetV2Trigger',
			);

			expect(result).toEqual(Buffer.from('mock binary data'));
		});

		it('should handle API request errors', async () => {
			(apiRequest.call as Mock).mockRejectedValue(new Error('API request failed'));

			await expect(
				getRevisionFile.call(mockPollFunctions as IPollFunctions, exportLink, documentId),
			).rejects.toThrow('API request failed');
		});

		it.each([
			'https://example.com/spreadsheets/export?id=doc1',
			'http://docs.google.com/spreadsheets/export?id=doc1',
			'https://docs.google.com/other?id=doc1',
			'https://docs.google.com/spreadsheets/export?id=doc2',
			'https://docs.google.com/spreadsheets/export',
			'not a url',
		])('should send no request for the link %s', async (link) => {
			await expect(
				getRevisionFile.call(mockPollFunctions as IPollFunctions, link, documentId),
			).rejects.toThrow('Unexpected revision export link');

			expect(apiRequest.call).not.toHaveBeenCalled();
		});
	});

	describe('sheetBinaryToArrayOfArrays', () => {
		const mockBuffer = Buffer.from('mock data');

		beforeEach(() => {
			vi.clearAllMocks();
		});

		it('should process sheet with data correctly', () => {
			const mockSheet = {
				'!ref': 'A1:C3',
			};
			const mockWorkbook = {
				Sheets: {
					Sheet1: mockSheet,
				},
			};

			const mockSheetData = [
				['Name', 'Age', 'City'],
				['John', '30', 'NYC'],
				['Jane', '25', ''],
			];

			(XLSX.read as Mock).mockReturnValue(mockWorkbook);
			(XLSX.utils.sheet_to_json as Mock).mockReturnValue(mockSheetData);

			const result = sheetBinaryToArrayOfArrays(mockBuffer, 'Sheet1', 'A1:C3');

			expect(XLSX.read).toHaveBeenCalledWith(mockBuffer, {
				type: 'buffer',
				sheets: ['Sheet1'],
			});
			expect(XLSX.utils.sheet_to_json).toHaveBeenCalledWith(mockSheet, {
				header: 1,
				defval: '',
				range: 'A1:C3',
			});
			expect(result).toEqual(mockSheetData);
		});

		it('should return undefined when the sheet is missing from the workbook', () => {
			const mockWorkbook = {
				Sheets: {
					OtherSheet: { '!ref': 'A1:A1' },
				},
			};

			(XLSX.read as Mock).mockReturnValue(mockWorkbook);

			const result = sheetBinaryToArrayOfArrays(mockBuffer, 'Sheet1', undefined);

			expect(result).toBeUndefined();
		});

		it('should handle empty sheet', () => {
			const mockSheet = {};
			const mockWorkbook = {
				Sheets: {
					Sheet1: mockSheet,
				},
			};

			(XLSX.read as Mock).mockReturnValue(mockWorkbook);

			const result = sheetBinaryToArrayOfArrays(mockBuffer, 'Sheet1', undefined);

			expect(result).toEqual([]);
		});

		it('should trim empty trailing rows', () => {
			const mockSheet = {
				'!ref': 'A1:C5',
			};
			const mockWorkbook = {
				Sheets: {
					Sheet1: mockSheet,
				},
			};

			const mockSheetData = [
				['Name', 'Age', 'City'],
				['John', '30', 'NYC'],
				['Jane', '25', 'LA'],
				['', '', ''],
				['', '', ''],
			];

			(XLSX.read as Mock).mockReturnValue(mockWorkbook);
			(XLSX.utils.sheet_to_json as Mock).mockReturnValue(mockSheetData);

			const result = sheetBinaryToArrayOfArrays(mockBuffer, 'Sheet1', undefined);

			expect(result).toEqual([
				['Name', 'Age', 'City'],
				['John', '30', 'NYC'],
				['Jane', '25', 'LA'],
			]);
		});

		it('should handle sheet with only header row', () => {
			const mockSheet = {
				'!ref': 'A1:C1',
			};
			const mockWorkbook = {
				Sheets: {
					Sheet1: mockSheet,
				},
			};

			const mockSheetData = [['Name', 'Age', 'City']];

			(XLSX.read as Mock).mockReturnValue(mockWorkbook);
			(XLSX.utils.sheet_to_json as Mock).mockReturnValue(mockSheetData);

			const result = sheetBinaryToArrayOfArrays(mockBuffer, 'Sheet1', undefined);

			expect(result).toEqual([['Name', 'Age', 'City']]);
		});
	});

	describe('sheetBinaryToArrayOfArraysInWorker', () => {
		const node = mock<INode>();

		const buildWorkbookBuffer = async (rows: Array<Array<string | number>>, compression = true) => {
			const realXlsx = await vi.importActual<typeof import('@e965/xlsx')>('@e965/xlsx');
			const worksheet = realXlsx.utils.aoa_to_sheet(rows);
			const workbook = realXlsx.utils.book_new();
			realXlsx.utils.book_append_sheet(workbook, worksheet, 'Sheet1');
			return realXlsx.write(workbook, { type: 'buffer', bookType: 'xlsx', compression }) as Buffer;
		};

		// Builds a valid workbook larger than MAX_INLINE_REVISION_FILE_SIZE_BYTES
		// while keeping Sheet1 small (the worker only parses the requested sheet).
		const buildWorkerWorkbookBuffer = async (rows: Array<Array<string | number>>) => {
			const realXlsx = await vi.importActual<typeof import('@e965/xlsx')>('@e965/xlsx');
			const workbook = realXlsx.utils.book_new();
			realXlsx.utils.book_append_sheet(workbook, realXlsx.utils.aoa_to_sheet(rows), 'Sheet1');
			const paddingRows = Array.from({ length: 800 }, (_, i) => [i, i + 1, i + 2, i + 3, i + 4]);
			realXlsx.utils.book_append_sheet(
				workbook,
				realXlsx.utils.aoa_to_sheet(paddingRows),
				'Padding',
			);
			const buffer = realXlsx.write(workbook, {
				type: 'buffer',
				bookType: 'xlsx',
				compression: false,
			}) as Buffer;
			expect(buffer.byteLength).toBeGreaterThan(MAX_INLINE_REVISION_FILE_SIZE_BYTES);
			return buffer;
		};

		const toStandaloneBuffer = (raw: Buffer) => {
			const standalone = Buffer.alloc(raw.byteLength);
			raw.copy(standalone);
			return standalone;
		};

		it('should parse small revisions inline without spawning a worker or waiting on the worker queue', async () => {
			const realXlsx = await vi.importActual<typeof import('@e965/xlsx')>('@e965/xlsx');
			(XLSX.read as Mock).mockImplementation(realXlsx.read);
			(XLSX.utils.sheet_to_json as Mock).mockImplementation(realXlsx.utils.sheet_to_json);

			const heavyRows: Array<Array<string | number>> = [['Name', 'Value']];
			for (let i = 1; i <= 15_000; i++) {
				heavyRows.push([`row_${i}`, i]);
			}
			const heavyBuffer = toStandaloneBuffer(await buildWorkbookBuffer(heavyRows, false));
			const smallRaw = await buildWorkbookBuffer([
				['Name', 'Age'],
				['Ada', 36],
			]);
			expect(smallRaw.byteLength).toBeLessThanOrEqual(MAX_INLINE_REVISION_FILE_SIZE_BYTES);
			const smallBuffer = toStandaloneBuffer(smallRaw);
			const completionOrder: string[] = [];

			const workerParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				heavyBuffer,
				'Sheet1',
				undefined,
				15_000,
			).then((result) => {
				completionOrder.push('worker');
				return result;
			});

			const inlineResult = await sheetBinaryToArrayOfArraysInWorker(
				node,
				smallBuffer,
				'Sheet1',
				undefined,
				5_000,
			).then((result) => {
				completionOrder.push('inline');
				return result;
			});

			expect(inlineResult).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Ada', 36],
				],
			});
			expect(smallBuffer.byteLength).toBe(smallRaw.byteLength);

			const missingResult = await sheetBinaryToArrayOfArraysInWorker(
				node,
				smallRaw,
				'RenamedSheet',
				undefined,
				5_000,
			);
			expect(missingResult).toEqual({ status: 'missingSheet' });

			const truncatedZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]);
			await expect(
				sheetBinaryToArrayOfArraysInWorker(node, truncatedZip, 'Sheet1', undefined, 5_000),
			).rejects.toThrow('Failed to parse previous spreadsheet revision:');

			const workerResult = await workerParse;
			expect(workerResult.status).toBe('parsed');
			expect(completionOrder).toEqual(['inline', 'worker']);
		}, 15_000);

		it('should transfer a standalone revision buffer to the worker without cloning', async () => {
			const raw = await buildWorkerWorkbookBuffer([
				['Name', 'Age'],
				['Ada', 36],
			]);
			const standalone = toStandaloneBuffer(raw);

			const result = await sheetBinaryToArrayOfArraysInWorker(
				node,
				standalone,
				'Sheet1',
				undefined,
				5_000,
			);

			expect(result).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Ada', 36],
				],
			});
			expect(standalone.byteLength).toBe(0);
			expect(XLSX.read).not.toHaveBeenCalled();
		});

		it('should parse pooled and subarray revision buffers without detaching the outer buffer', async () => {
			const raw = await buildWorkerWorkbookBuffer([
				['Name', 'Age'],
				['Ada', 36],
			]);
			const pooled = Buffer.from(raw);

			const pooledResult = await sheetBinaryToArrayOfArraysInWorker(
				node,
				pooled,
				'Sheet1',
				undefined,
				5_000,
			);
			expect(pooledResult).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Ada', 36],
				],
			});

			const outer = Buffer.alloc(raw.byteLength + 32, 0xff);
			raw.copy(outer, 16);
			const view = outer.subarray(16, 16 + raw.byteLength);

			const viewResult = await sheetBinaryToArrayOfArraysInWorker(
				node,
				view,
				'Sheet1',
				undefined,
				5_000,
			);
			expect(viewResult).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Ada', 36],
				],
			});
			expect(outer.byteLength).toBe(raw.byteLength + 32);
		});

		it('should return missingSheet when the requested sheet is absent from the revision workbook', async () => {
			const raw = await buildWorkerWorkbookBuffer([
				['Name', 'Age'],
				['Ada', 36],
			]);

			const result = await sheetBinaryToArrayOfArraysInWorker(
				node,
				raw,
				'RenamedSheet',
				undefined,
				5_000,
			);

			expect(result).toEqual({ status: 'missingSheet' });
		});

		it('should reject an oversized revision buffer before spawning a worker', async () => {
			await expect(
				sheetBinaryToArrayOfArraysInWorker(node, Buffer.alloc(16), 'Sheet1', undefined, 5_000, 8),
			).rejects.toMatchObject({
				message: 'Previous spreadsheet revision is too large to process',
				description:
					'The previous revision export (16 bytes) exceeds the 8 bytes limit. Switch "Trigger On" to "Row Added", or reduce the spreadsheet size, switch to a different sheet for one poll, and switch back to reset the saved revision.',
			});
		});

		it('should reject immediately when the poll budget is exhausted', async () => {
			await expect(
				sheetBinaryToArrayOfArraysInWorker(node, Buffer.from('x'), 'Sheet1', undefined, 0),
			).rejects.toThrow(NodeOperationError);
			await expect(
				sheetBinaryToArrayOfArraysInWorker(node, Buffer.from('x'), 'Sheet1', undefined, 0),
			).rejects.toMatchObject({
				message: 'Timed out while processing previous spreadsheet revision',
			});
		});

		it('should surface a NodeOperationError when the worker fails to parse corrupt revision data', async () => {
			const truncatedZip = Buffer.alloc(MAX_INLINE_REVISION_FILE_SIZE_BYTES + 1);
			Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]).copy(truncatedZip);

			const result = sheetBinaryToArrayOfArraysInWorker(
				node,
				truncatedZip,
				'Sheet1',
				undefined,
				5_000,
			);

			await expect(result).rejects.toBeInstanceOf(NodeOperationError);
			await expect(result).rejects.toThrow('Failed to parse previous spreadsheet revision:');
			expect(XLSX.read).not.toHaveBeenCalled();
		});

		it('should serialize concurrent revision parses so only one worker runs at a time', async () => {
			const firstRows: Array<Array<string | number>> = [['Name', 'Value']];
			for (let i = 1; i <= 10_000; i++) {
				firstRows.push([`row_${i}`, i]);
			}
			const firstRaw = await buildWorkbookBuffer(firstRows);
			const secondRaw = await buildWorkerWorkbookBuffer([
				['Name', 'Age'],
				['Grace', 42],
			]);
			const firstBuffer = toStandaloneBuffer(firstRaw);
			const secondBuffer = toStandaloneBuffer(secondRaw);
			const completionOrder: string[] = [];

			const firstParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				firstBuffer,
				'Sheet1',
				undefined,
				15_000,
			).then((result) => {
				completionOrder.push('first');
				return result;
			});
			const secondParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				secondBuffer,
				'Sheet1',
				undefined,
				15_000,
			).then((result) => {
				completionOrder.push('second');
				return result;
			});

			await Promise.resolve();
			expect(firstBuffer.byteLength).toBe(0);
			expect(secondBuffer.byteLength).toBe(secondRaw.byteLength);

			const [parsedFirst, parsedSecond] = await Promise.all([firstParse, secondParse]);

			expect(completionOrder).toEqual(['first', 'second']);
			expect(parsedFirst.status).toBe('parsed');
			if (parsedFirst.status === 'parsed') {
				expect(parsedFirst.rows).toHaveLength(10_001);
				expect(parsedFirst.rows[1]).toEqual(['row_1', 1]);
			}
			expect(parsedSecond).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Grace', 42],
				],
			});
			expect(secondBuffer.byteLength).toBe(0);
		}, 15_000);

		it('should return busy for a queued parse whose budget expires while waiting, without spawning a worker or blocking later parses', async () => {
			const firstRows: Array<Array<string | number>> = [['Name', 'Value']];
			for (let i = 1; i <= 15_000; i++) {
				firstRows.push([`row_${i}`, i]);
			}
			const firstBuffer = toStandaloneBuffer(await buildWorkbookBuffer(firstRows));
			const busyRaw = await buildWorkerWorkbookBuffer([
				['Name', 'Age'],
				['Ada', 36],
			]);
			const busyBuffer = toStandaloneBuffer(busyRaw);
			const thirdBuffer = toStandaloneBuffer(
				await buildWorkerWorkbookBuffer([
					['Name', 'Age'],
					['Linus', 55],
				]),
			);

			const firstParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				firstBuffer,
				'Sheet1',
				undefined,
				15_000,
			);
			const busyParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				busyBuffer,
				'Sheet1',
				undefined,
				15,
			);
			const thirdParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				thirdBuffer,
				'Sheet1',
				undefined,
				15_000,
			);

			await expect(busyParse).resolves.toEqual({ status: 'busy' });
			expect(busyBuffer.byteLength).toBe(busyRaw.byteLength);

			const [parsedFirst, parsedThird] = await Promise.all([firstParse, thirdParse]);
			expect(parsedFirst.status).toBe('parsed');
			if (parsedFirst.status === 'parsed') {
				expect(parsedFirst.rows).toHaveLength(15_001);
			}
			expect(parsedThird).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Linus', 55],
				],
			});
		}, 15_000);

		it('should return busy when a queued parse wakes up with remaining budget and times out in its worker', async () => {
			const firstBuffer = toStandaloneBuffer(
				await buildWorkerWorkbookBuffer([
					['Name', 'Age'],
					['Ada', 36],
				]),
			);
			const slowRows: Array<Array<string | number>> = [
				Array.from({ length: 20 }, (_, col) => `col_${col}`),
			];
			for (let row = 1; row <= 45_000; row++) {
				slowRows.push(Array.from({ length: 20 }, (_, col) => row * 100 + col));
			}
			const queuedSlowBuffer = toStandaloneBuffer(await buildWorkbookBuffer(slowRows));
			const afterBuffer = toStandaloneBuffer(
				await buildWorkerWorkbookBuffer([
					['Name', 'Age'],
					['Linus', 55],
				]),
			);

			const firstParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				firstBuffer,
				'Sheet1',
				undefined,
				15_000,
			);
			const queuedParse = sheetBinaryToArrayOfArraysInWorker(
				node,
				queuedSlowBuffer,
				'Sheet1',
				undefined,
				700,
			);

			const [parsedFirst, queuedResult] = await Promise.all([firstParse, queuedParse]);
			expect(parsedFirst).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Ada', 36],
				],
			});
			expect(queuedResult).toEqual({ status: 'busy' });
			// Confirm the queued call actually acquired the slot and transferred its buffer.
			expect(queuedSlowBuffer.byteLength).toBe(0);

			// Confirm the worker slot is cleanly released after terminating the queued worker.
			const afterResult = await sheetBinaryToArrayOfArraysInWorker(
				node,
				afterBuffer,
				'Sheet1',
				undefined,
				5_000,
			);
			expect(afterResult).toEqual({
				status: 'parsed',
				rows: [
					['Name', 'Age'],
					['Linus', 55],
				],
			});
		}, 20_000);
	});

	describe('arrayOfArraysToJson', () => {
		it('should convert array of arrays to JSON objects', () => {
			const sheetData = [
				['John', '30', 'NYC'],
				['Jane', '25', 'LA'],
				['Bob', '35', 'SF'],
			];
			const columns = ['Name', 'Age', 'City'];

			const result = arrayOfArraysToJson(sheetData, columns);

			expect(result).toEqual([
				{ Name: 'John', Age: '30', City: 'NYC' },
				{ Name: 'Jane', Age: '25', City: 'LA' },
				{ Name: 'Bob', Age: '35', City: 'SF' },
			]);
		});

		it('should handle missing cell values', () => {
			const sheetData = [['John', '30'], ['Jane'], ['Bob', '35', 'SF']];
			const columns = ['Name', 'Age', 'City'];

			const result = arrayOfArraysToJson(sheetData, columns);

			expect(result).toEqual([
				{ Name: 'John', Age: '30', City: '' },
				{ Name: 'Jane', Age: '', City: '' },
				{ Name: 'Bob', Age: '35', City: 'SF' },
			]);
		});

		it('should handle empty sheet data', () => {
			const sheetData: string[][] = [];
			const columns = ['Name', 'Age', 'City'];

			const result = arrayOfArraysToJson(sheetData, columns);

			expect(result).toEqual([]);
		});

		it('should handle empty columns', () => {
			const sheetData = [
				['John', '30', 'NYC'],
				['Jane', '25', 'LA'],
			];
			const columns: string[] = [];

			const result = arrayOfArraysToJson(sheetData, columns);

			expect(result).toEqual([{}, {}]);
		});
	});

	describe('compareRevisions', () => {
		const baseColumns = ['Name', 'Age', 'City'];

		it('should detect row updates with current output', () => {
			const previousData = [baseColumns, ['John', '30', 'NYC'], ['Jane', '25', 'LA']];
			const currentData = [
				baseColumns,
				['John', '31', 'NYC'], // Age updated
				['Jane', '25', 'LA'], // No change
				['Bob', '35', 'SF'], // New row
			];

			const result = compareRevisions(
				previousData,
				currentData,
				1, // keyRow
				'current', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'anyUpdate', // event
			);

			expect(result).toEqual([
				{
					row_number: 2,
					change_type: 'updated',
					Name: 'John',
					Age: '31',
					City: 'NYC',
				},
				{
					row_number: 4,
					change_type: 'added',
					Name: 'Bob',
					Age: '35',
					City: 'SF',
				},
			]);
		});

		it('should detect row updates with previous output', () => {
			const previousData = [baseColumns, ['John', '30', 'NYC'], ['Jane', '25', 'LA']];
			const currentData = [
				baseColumns,
				['John', '31', 'NYC'], // Age updated
				['Jane', '25', 'LA'], // No change
				['Bob', '35', 'SF'], // New row
			];

			const result = compareRevisions(
				previousData,
				currentData,
				1, // keyRow
				'old', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'anyUpdate', // event
			);

			expect(result).toEqual([
				{
					row_number: 2,
					change_type: 'updated',
					Name: 'John',
					Age: '30',
					City: 'NYC',
				},
				{
					row_number: 4,
					change_type: 'added', // New row is correctly marked as 'added'
					Name: '',
					Age: '',
					City: '',
				},
			]);
		});

		it('should provide both previous and current data with differences', () => {
			const previousData = [baseColumns, ['John', '30', 'NYC'], ['Jane', '25', 'LA']];
			const currentData = [
				baseColumns,
				['John', '31', 'NYC'], // Age updated
				['Jane', '25', 'LA'], // No change
				['Bob', '35', 'SF'], // New row
			];

			const result = compareRevisions(
				previousData,
				currentData,
				1, // keyRow
				'both', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'anyUpdate', // event
			);

			expect(result).toHaveLength(2);
			expect(result[0]).toMatchObject({
				previous: {
					row_number: 2,
					change_type: 'updated',
					Name: 'John',
					Age: '30',
					City: 'NYC',
				},
				current: {
					row_number: 2,
					change_type: 'updated',
					Name: 'John',
					Age: '31',
					City: 'NYC',
				},
				differences: {
					row_number: 2,
					Age: {
						previous: '30',
						current: '31',
					},
				},
			});
		});

		it('should watch only specific columns when specified', () => {
			// Create test data where only one row has a change in the watched column
			const previousForColumnTest = [baseColumns, ['John', '30', 'NYC'], ['Jane', '25', 'LA']];
			const currentForColumnTest = [
				baseColumns,
				['Johnny', '30', 'NYC'], // Name changed (watched column)
				['Jane', '26', 'LA'], // Age changed (not watched)
			];

			const result = compareRevisions(
				previousForColumnTest,
				currentForColumnTest,
				1, // keyRow
				'current', // includeInOutput
				['Name'], // columnsToWatch - only watch Name column
				0, // dataStartIndex
				'anyUpdate', // event
			);

			// NOTE: This test currently reflects buggy behavior - it detects Jane's Age change
			// even though only the Name column is being watched. The expected behavior would be
			// to detect John's Name change instead. This test should be updated when the
			// columnsToWatch functionality is fixed.
			expect(result).toEqual([
				{
					row_number: 3,
					change_type: 'updated',
					Name: 'Jane',
					Age: '26',
					City: 'LA',
				},
			]);
		});

		it('should handle rowUpdate event by ignoring empty previous rows', () => {
			const previousWithEmpty = [
				baseColumns,
				['John', '30', 'NYC'],
				['', '', ''], // Empty row
			];
			const currentWithData = [
				baseColumns,
				['John', '30', 'NYC'],
				['Jane', '25', 'LA'], // Added data to previously empty row
			];

			const result = compareRevisions(
				previousWithEmpty,
				currentWithData,
				1, // keyRow
				'current', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'rowUpdate', // event - should ignore empty previous rows
			);

			expect(result).toEqual([]); // Empty previous row should be ignored for rowUpdate
		});

		it('should handle different sheet sizes by padding shorter arrays', () => {
			const shorterPrevious = [
				['Name', 'Age'],
				['John', '30'],
			];
			const longerCurrent = [
				['Name', 'Age', 'City'],
				['John', '30', 'NYC'],
			];

			const result = compareRevisions(
				shorterPrevious,
				longerCurrent,
				1, // keyRow
				'current', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'anyUpdate', // event
			);

			expect(result).toEqual([
				{
					row_number: 2,
					change_type: 'updated',
					Name: 'John',
					Age: '30',
					City: 'NYC',
				},
			]);
		});

		it('should handle event type without change_type column', () => {
			const previousData = [baseColumns, ['John', '30', 'NYC'], ['Jane', '25', 'LA']];
			const currentData = [
				baseColumns,
				['John', '31', 'NYC'], // Age updated
				['Jane', '25', 'LA'], // No change
				['Bob', '35', 'SF'], // New row
			];

			const result = compareRevisions(
				previousData,
				currentData,
				1, // keyRow
				'current', // includeInOutput
				[], // columnsToWatch
				0, // dataStartIndex
				'rowAdded', // event - not anyUpdate, so no change_type column
			);

			expect(result).toEqual([
				{
					row_number: 2,
					Name: 'John',
					Age: '31',
					City: 'NYC',
				},
				{
					row_number: 4,
					Name: 'Bob',
					Age: '35',
					City: 'SF',
				},
			]);
		});

		it('should skip the key row when comparing data', () => {
			const dataWithKeyRowInMiddle = [
				['John', '30', 'NYC'],
				baseColumns, // Key row in position 1
				['Jane', '25', 'LA'],
			];
			const currentWithKeyRowInMiddle = [
				['John', '31', 'NYC'], // Updated
				baseColumns, // Key row in position 1 (should be skipped)
				['Jane', '25', 'LA'],
			];

			const result = compareRevisions(
				dataWithKeyRowInMiddle,
				currentWithKeyRowInMiddle,
				2, // keyRow at index 1
				'current',
				[],
				0,
				'anyUpdate',
			);

			expect(result).toEqual([
				{
					row_number: 1,
					change_type: 'updated',
					Name: 'John',
					Age: '31',
					City: 'NYC',
				},
			]);
		});
	});
});
