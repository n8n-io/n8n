import { toCsv, toCsvLine } from './to-csv';

describe('toCsvLine', () => {
	it('joins plain values with commas and leaves undefined values empty', () => {
		expect(toCsvLine(['a', 1, undefined, 'b'])).toBe('a,1,,b');
	});

	it('quotes a field with a comma, a quote, or a line break, and doubles the quotes', () => {
		expect(toCsvLine(['a,b', 'say "hi"', 'one\ntwo'])).toBe('"a,b","say ""hi""","one\ntwo"');
	});

	it('puts a leading quote before text that a spreadsheet reads as a formula', () => {
		expect(toCsvLine(['=SUM(A1)', '+1', '-1', '@cmd'])).toBe("'=SUM(A1),'+1,'-1,'@cmd");
	});

	it('does not change a negative number', () => {
		expect(toCsvLine([-1])).toBe('-1');
	});
});

describe('toCsv', () => {
	it('ends each row with CRLF', () => {
		expect(
			toCsv([
				['a', 'b'],
				[1, 2],
			]),
		).toBe('a,b\r\n1,2\r\n');
	});
});
