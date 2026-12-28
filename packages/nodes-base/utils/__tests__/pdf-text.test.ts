import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api';

import { pdfTextContentToString } from '../pdf-text';

const LETTER_WIDTH = 6;
const HEIGHT = 12;

const item = (str: string, x: number, y = 700, width = str.length * LETTER_WIDTH): TextItem => ({
	str,
	dir: 'ltr',
	transform: [HEIGHT, 0, 0, HEIGHT, x, y],
	width,
	height: HEIGHT,
	fontName: 'f1',
	hasEOL: false,
});

/** Browsers save one item per letter, ordered from the left edge of the line to the right. */
const browserLine = (visualText: string, y?: number) =>
	[...visualText].map((char, index) => item(char, 100 + index * LETTER_WIDTH, y));

/** Word saves one item per phrase, ordered from the right edge of the line to the left. */
const wordLine = (phrases: string[], y?: number) => {
	let right = 500;
	return phrases.map((phrase) => {
		const left = right - phrase.length * LETTER_WIDTH;
		right = left - LETTER_WIDTH / 2;
		return item(phrase, left, y);
	});
};

const read = (...items: TextItem[]) =>
	pdfTextContentToString({ items, styles: {}, lang: null } as TextContent);

describe('pdfTextContentToString', () => {
	describe('left-to-right pages', () => {
		it('should join items and start a new line when the baseline changes', () => {
			const text = read(item('Hello ', 10), item('world', 46), item('Next', 10, 680));

			expect(text).toBe('Hello world\nNext');
		});

		it('should not normalize or trim the text', () => {
			expect(read(item('  ﬁle  ½ ', 10))).toBe('  ﬁle  ½ ');
		});

		it('should return an empty string for a page without text', () => {
			expect(read()).toBe('');
		});
	});

	describe('lines stored from left to right', () => {
		it.each([
			['Arabic letters in their contextual forms', 'ﺪﻘﻌﻟا طوﺮﺷ', 'شروط العقد'],
			['Hebrew', 'םלוע םולש', 'שלום עולם'],
			['a number', 'ﺎﻣﻮﻳ 30 ﺪﻌﺑ', 'بعد 30 يوما'],
			['a decimal number', 'ﻢﻫرد 1,250.50 ﻎﻠﺒﻣ', 'مبلغ 1,250.50 درهم'],
			['a percentage', 'ﺔﻤﻴﻘﻟا ﻦﻣ 5% ﺔﺒﺴﻧ', 'نسبة 5% من القيمة'],
			['an English phrase', 'ةءاﺮﻘﻟ Microsoft Word ﺞﻣﺎﻧﺮﺑ', 'برنامج Microsoft Word لقراءة'],
			['brackets', 'ﺎﻀﻳأ (PDF) تﺎﻔﻠﻣ', 'ملفات (PDF) أيضا'],
			['a full stop at the end', '.ﻊﻴﻗﻮﺘﻟا', 'التوقيع.'],
		])('should read %s', (_, visualText, expected) => {
			expect(read(...browserLine(visualText))).toBe(expected);
		});

		it('should keep a left-to-right sentence and turn around only the phrase inside it', () => {
			const text = read(...browserLine('The word ﺪﻳﺪﺟ مﻼﺳ means new peace.'));

			expect(text).toBe('The word سلام جديد means new peace.');
		});

		it('should attach a vowel mark on its own baseline to the nearest letter', () => {
			const [first, second, third] = browserLine('ﺪﻤﺣ');
			const mark = item('\u064E', second.transform[4] + LETTER_WIDTH / 2, 703, 0);

			expect(read(first, second, mark, third)).toBe('حم\u064Eد');
		});

		it('should read table cells from right to left', () => {
			const cells = [item('مﺎﻳأ', 100), item('3', 130), item('500', 250), item('ﺔﻣﺪﺧ', 400)];
			// pdf.js returns the letters of one item in reading order.
			cells[0].str = 'أيام';
			cells[3].str = 'خدمة';

			expect(read(...cells)).toBe('خدمة 500 3 أيام');
		});
	});

	describe('lines stored from right to left', () => {
		it('should add the spaces that Word leaves out', () => {
			const text = read(...wordLine(['يبدأ في', '15', 'يناير', '2026', 'وينتهي']));

			expect(text).toBe('يبدأ في 15 يناير 2026 وينتهي');
		});

		it('should keep each line on its own row', () => {
			const text = read(...wordLine(['المادة', '7'], 700), ...wordLine(['المادة', '8'], 680));

			expect(text).toBe('المادة 7\nالمادة 8');
		});
	});
});
