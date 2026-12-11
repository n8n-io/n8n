/** A range in A1 notation. `0` is an open end: a whole row or a whole column. */
export interface Range {
	sheet: string;
	hasSheet: boolean;
	rowStart: number;
	rowEnd: number;
	colStart: number;
	colEnd: number;
	/** `false` when a cell of the range does not parse. Google then answers 400. */
	valid: boolean;
}

/** Column `ZZZ`, the last one that Google Sheets has. */
const MAX_COLUMN = 18_278;
/** Google Sheets has at most 10 million cells, so no row is past this. */
const MAX_ROW = 10_000_000;

export function parseA1(raw: string): Range {
	const range: Range = {
		valid: true,
		sheet: '',
		hasSheet: false,
		rowStart: 0,
		rowEnd: 0,
		colStart: 0,
		colEnd: 0,
	};
	const trimmed = raw.trim();
	if (trimmed === '') return range;
	let sheetPart = trimmed;
	let cellPart = '';
	// A cell never holds `!`, so the last one ends the sheet title, which can hold `!` itself.
	const bang = trimmed.lastIndexOf('!');
	if (bang >= 0) {
		sheetPart = trimmed.slice(0, bang);
		cellPart = trimmed.slice(bang + 1).trim();
		range.hasSheet = true;
	}
	if (cellPart === '') {
		if (range.hasSheet) {
			range.sheet = unquote(sheetPart.trim());
			return range;
		}
		if (!looksLikeCell(sheetPart)) {
			range.sheet = unquote(sheetPart);
			range.hasSheet = true;
			return range;
		}
		cellPart = sheetPart;
	} else {
		range.sheet = unquote(sheetPart.trim());
	}
	const colon = cellPart.indexOf(':');
	const start = parseCell(colon >= 0 ? cellPart.slice(0, colon) : cellPart);
	const end = parseCell(colon >= 0 ? cellPart.slice(colon + 1) : cellPart);
	if (!start || !end) return { ...range, valid: false };
	range.rowStart = start.row;
	range.colStart = start.col;
	range.rowEnd = end.row;
	range.colEnd = end.col;
	return range;
}

function parseCell(raw: string): { row: number; col: number } | undefined {
	const match = /^\$*([A-Za-z]{0,3})\$*(\d{0,8})$/.exec(raw.trim());
	if (!match) return undefined;
	let col = 0;
	for (const letter of match[1].toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
	const row = match[2] ? Number(match[2]) : 0;
	return col > MAX_COLUMN || row > MAX_ROW ? undefined : { row, col };
}

function looksLikeCell(text: string): boolean {
	const parts = text.split(':');
	if (parts.length > 4) return false;
	return parts.every((part) => {
		const match = /^\$*([A-Za-z]*)\$*(\d*)$/.exec(part.trim());
		return match !== null && (match[1] !== '' || match[2] !== '') && match[1].length <= 3;
	});
}

function unquote(raw: string): string {
	if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) {
		return raw.slice(1, -1).replaceAll("''", "'");
	}
	return raw;
}

function columnLetters(col: number): string {
	let out = '';
	for (let rest = col; rest > 0; rest = Math.floor((rest - 1) / 26)) {
		out = String.fromCharCode(65 + ((rest - 1) % 26)) + out;
	}
	return out;
}

export function quoteSheet(title: string): string {
	if (!/[ !'\-#@$%^&*()[\]{}+=;:,"]/.test(title)) return title;
	return `'${title.replaceAll("'", "''")}'`;
}

export function formatRange(title: string, range: Range): string {
	const sheet = quoteSheet(title);
	if (range.rowStart === 0 && range.colStart === 0) return sheet;
	const start = `${columnLetters(range.colStart)}${range.rowStart > 0 ? range.rowStart : ''}`;
	const end = `${columnLetters(range.colEnd)}${range.rowEnd > 0 ? range.rowEnd : ''}`;
	return `${sheet}!${start}${end !== '' && end !== start ? `:${end}` : ''}`;
}

/** Percent-decoding of a path, as the reference Gym reads it: `+` stays, a bad escape stays. */
export function decodePath(raw: string): string {
	return raw.replace(/(%[0-9a-fA-F]{2})+/g, (run) => {
		try {
			return decodeURIComponent(run);
		} catch {
			return run;
		}
	});
}
