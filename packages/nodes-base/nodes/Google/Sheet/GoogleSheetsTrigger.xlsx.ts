import * as XLSX from '@e965/xlsx';

const A1_RANGE_PATTERN = /^([A-Z]{1,4})([1-9]\d*)(?::([A-Z]{1,4})([1-9]\d*))?$/;

function decodeColumnNumber(column: string): number {
	let value = 0;
	for (let i = 0; i < column.length; i++) {
		value = value * 26 + (column.charCodeAt(i) - 64);
	}
	return value;
}

export function countA1RangeCells(range: string): number | undefined {
	const match = A1_RANGE_PATTERN.exec(range);
	if (!match) {
		return undefined;
	}

	const startCol = decodeColumnNumber(match[1]);
	const startRow = Number.parseInt(match[2], 10);
	const endCol = match[3] ? decodeColumnNumber(match[3]) : startCol;
	const endRow = match[4] ? Number.parseInt(match[4], 10) : startRow;

	if (
		!Number.isSafeInteger(startRow) ||
		!Number.isSafeInteger(endRow) ||
		endCol < startCol ||
		endRow < startRow
	) {
		return undefined;
	}

	const cellCount = (endCol - startCol + 1) * (endRow - startRow + 1);
	return Number.isSafeInteger(cellCount) ? cellCount : undefined;
}

function trimTrailingEmptyRows(sheetData: string[][]): string[][] {
	const lastDataRowIndex = sheetData.reduce((lastRowIndex, row, rowIndex) => {
		if (row.some((cell) => cell !== '')) {
			return rowIndex;
		}
		return lastRowIndex;
	}, 0);

	return sheetData.slice(0, lastDataRowIndex + 1);
}

export type InlineSheetParseResult =
	| { status: 'parsed'; rows: string[][] }
	| { status: 'missingSheet' }
	| { status: 'tooManyCells' };

export function trySheetBinaryToArrayOfArraysInline(
	data: Buffer,
	sheetName: string,
	range: string | undefined,
	maxCells: number,
): InlineSheetParseResult {
	const workbook = XLSX.read(data, { type: 'buffer', sheets: [sheetName] });
	const sheet = workbook.Sheets[sheetName];
	if (!sheet) {
		return { status: 'missingSheet' };
	}
	if (!sheet['!ref']) {
		return { status: 'parsed', rows: [] };
	}

	const effectiveRange = range ?? sheet['!ref'];
	const cellCount = countA1RangeCells(effectiveRange);
	if (cellCount === undefined || cellCount > maxCells) {
		return { status: 'tooManyCells' };
	}

	const sheetData: string[][] = XLSX.utils.sheet_to_json(sheet, {
		header: 1,
		defval: '',
		range,
	});

	return { status: 'parsed', rows: trimTrailingEmptyRows(sheetData) };
}

export function sheetBinaryToArrayOfArrays(
	data: Buffer,
	sheetName: string,
	range: string | undefined,
): string[][] | undefined {
	const workbook = XLSX.read(data, { type: 'buffer', sheets: [sheetName] });
	const sheet = workbook.Sheets[sheetName];
	if (!sheet) {
		return undefined;
	}
	const sheetData: string[][] = sheet['!ref']
		? XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', range })
		: [];

	return trimTrailingEmptyRows(sheetData);
}
