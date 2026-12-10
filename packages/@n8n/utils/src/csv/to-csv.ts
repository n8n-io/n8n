export type CsvValue = string | number | undefined;

/**
 * RFC 4180: a field with a comma, a quote, or a line break is quoted, and quotes are doubled.
 * Text that a spreadsheet reads as a formula, such as a workflow name, gets a leading quote.
 */
function toCsvField(value: CsvValue): string {
	if (value === undefined) return '';
	const text =
		typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
	return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsvLine(values: readonly CsvValue[]): string {
	return values.map(toCsvField).join(',');
}

/** The rows as CSV text, with CRLF line breaks and a line break after the last row. */
export function toCsv(rows: ReadonlyArray<readonly CsvValue[]>): string {
	return rows.map(toCsvLine).join('\r\n') + '\r\n';
}
