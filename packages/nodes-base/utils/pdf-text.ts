import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api';

const RTL_SCRIPTS =
	'\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}';
const RTL_LETTER = new RegExp(`(?!\\p{Nd})[${RTL_SCRIPTS}]`, 'u');
const LTR_LETTER = new RegExp(`(?![${RTL_SCRIPTS}])\\p{L}`, 'u');
const ARABIC = /\p{Script=Arabic}/u;
const DIGIT = /\p{Nd}/u;
const ONLY_MARKS = /^[\p{Mn}\s]*\p{Mn}[\p{Mn}\s]*$/u;
const NUMBER_SIGN = /^[%$€£#°]$/;
/** Arabic text also swaps the parts around "-" and "+", Hebrew text does not. */
const ARABIC_NUMBER_SEPARATOR = /^[.,:/]$/;
const NUMBER_SEPARATOR = /^[-+.,:/]$/;

const MIRRORED: Record<string, string> = {
	'(': ')',
	')': '(',
	'[': ']',
	']': '[',
	'{': '}',
	'}': '{',
	'«': '»',
	'»': '«',
};

/** Smallest gap between two pieces that counts as a space, relative to the text height. */
const WORD_GAP = 0.15;
/** Smallest gap that separates two table cells, relative to the text height. */
const CELL_GAP = 2;

type Direction = 'rtl' | 'ltr' | 'number' | 'neutral';
type Piece = { text: string; left: number; right: number; direction: Direction };

const leftOf = (item: TextItem): number => item.transform[4];
const rightOf = (item: TextItem): number => item.transform[4] + item.width;
const baselineOf = (item: TextItem): number => item.transform[5];
const isBlank = (item: TextItem) => item.str.trim() === '';
const isMark = (item: TextItem) => ONLY_MARKS.test(item.str);
const heightOf = (line: TextItem[]) => Math.max(...line.map((item) => item.height));

function directionOf(text: string): Direction {
	if (RTL_LETTER.test(text)) return 'rtl';
	if (LTR_LETTER.test(text)) return 'ltr';
	return DIGIT.test(text) ? 'number' : 'neutral';
}

/** Joins the text of a page, one line per baseline. */
export function pdfTextContentToString(textContent: TextContent): string {
	const items = textContent.items.filter((item): item is TextItem => 'str' in item);
	const pageText = items.map((item) => item.str).join('');

	if (!RTL_LETTER.test(pageText)) return joinLeftToRight(items);

	let rtlLetters = 0;
	let ltrLetters = 0;
	for (const char of pageText) {
		if (RTL_LETTER.test(char)) rtlLetters++;
		else if (LTR_LETTER.test(char)) ltrLetters++;
	}

	return groupIntoLines(items)
		.map((line) => readLine(line, rtlLetters > ltrLetters))
		.join('\n');
}

function joinLeftToRight(items: TextItem[]): string {
	let lastY: number | undefined;
	let text = '';
	for (const item of items) {
		if (lastY && lastY !== baselineOf(item)) text += '\n';
		text += item.str;
		lastY = baselineOf(item);
	}
	return text;
}

/** Vowel marks can sit slightly above or below the baseline of the line they belong to. */
function groupIntoLines(items: TextItem[]): TextItem[][] {
	const lines: TextItem[][] = [];
	for (const item of items) {
		const line = lines.at(-1);
		const reference = line?.find((other) => !isBlank(other) && !isMark(other)) ?? line?.[0];
		const tolerance = reference ? Math.max(reference.height, item.height) / 2 : 0;
		if (line && reference && Math.abs(baselineOf(reference) - baselineOf(item)) <= tolerance) {
			line.push(item);
		} else {
			lines.push([item]);
		}
	}
	return lines;
}

function readLine(line: TextItem[], isRtlPage: boolean): string {
	const isRotated = line.some((item) => !isBlank(item) && (item.transform[1] || item.transform[2]));
	if (isRotated || !line.some((item) => RTL_LETTER.test(item.str))) {
		return line.map((item) => item.str).join('');
	}

	const text = isStoredInReadingOrder(line) ? joinWithGaps(line) : reorder(line, isRtlPage);
	return text
		.normalize('NFKC')
		.replace(/ {2,}/g, ' ')
		.replace(/ +(?=\p{Mn})/gu, '')
		.trim();
}

/** Word stores right-to-left lines from right to left. Browsers store them from left to right. */
function isStoredInReadingOrder(line: TextItem[]): boolean {
	const items = line.filter((item) => !isBlank(item) && !isMark(item));
	let steps = 0;
	for (let i = 1; i < items.length; i++) {
		if (!RTL_LETTER.test(items[i - 1].str) && !RTL_LETTER.test(items[i].str)) continue;
		steps += leftOf(items[i]) < leftOf(items[i - 1]) ? 1 : -1;
	}
	return steps > 0 || items.length === 1;
}

function joinWithGaps(line: TextItem[]): string {
	const minGap = WORD_GAP * heightOf(line);
	let previous: TextItem | undefined;
	let text = '';
	for (const item of line) {
		if (isBlank(item)) continue;
		if (previous && !isMark(item)) {
			const gap = Math.max(leftOf(item) - rightOf(previous), leftOf(previous) - rightOf(item));
			if (gap > minGap) text += ' ';
		}
		text += item.str;
		if (!isMark(item)) previous = item;
	}
	return text;
}

/** Rebuilds the reading order of a line from the positions of its pieces. */
function reorder(line: TextItem[], isRtlPage: boolean): string {
	const pieces = toPieces(line);
	joinNumbers(pieces);

	const letters = pieces.filter(({ direction }) => direction === 'rtl' || direction === 'ltr');
	const startsAndEndsRtl = letters[0]?.direction === 'rtl' && letters.at(-1)?.direction === 'rtl';
	const endsLikeLtrSentence = /[.,:;!?]$/.test(pieces.at(-1)?.text ?? '');
	if (startsAndEndsRtl || (isRtlPage && !endsLikeLtrSentence)) return readRightToLeft(pieces);

	// A left-to-right line: only the right-to-left phrases inside it have to be turned around.
	let text = '';
	for (let start = 0; start < pieces.length; ) {
		let end = start + 1;
		if (pieces[start].direction === 'rtl') {
			for (let i = end; i < pieces.length && pieces[i].direction !== 'ltr'; i++) {
				if (pieces[i].direction === 'rtl') end = i + 1;
			}
			text += readRightToLeft(pieces.slice(start, end));
		} else {
			text += pieces[start].text;
		}
		start = end;
	}
	return text;
}

/** Splits a line into pieces, from left to right, with the spaces that its gaps stand for. */
function toPieces(line: TextItem[]): Piece[] {
	const height = heightOf(line);
	const pieces: Piece[] = [];

	for (const item of line) {
		if (isBlank(item) || isMark(item)) continue;
		// pdf.js already returns the letters of a right-to-left item in reading order.
		const chars = RTL_LETTER.test(item.str) ? [item.str] : [...item.str];
		const width = item.width / chars.length;
		chars.forEach((char, index) => {
			const left = leftOf(item) + index * width;
			const text = char.normalize('NFKC');
			pieces.push({ text, left, right: left + width, direction: directionOf(text) });
		});
	}
	pieces.sort((a, b) => a.left + a.right - (b.left + b.right));

	for (const mark of line.filter(isMark)) {
		attachMark(pieces, mark.str.replace(/\s/g, ''), (leftOf(mark) + rightOf(mark)) / 2);
	}

	return pieces.flatMap((piece, index) => {
		const previous = pieces[index - 1];
		const gap = previous ? piece.left - previous.right : 0;
		if (gap <= WORD_GAP * height) return [piece];
		// Table cells are read one by one, so nothing may be joined across the gap between them.
		const direction = gap > CELL_GAP * height ? 'rtl' : 'neutral';
		return [{ text: ' ', left: previous.right, right: piece.left, direction }, piece];
	});
}

function attachMark(pieces: Piece[], mark: string, center: number) {
	const distance = ({ left, right }: Piece) =>
		Math.max(left - center, center - right, 0) + Math.abs((left + right) / 2 - center) / 1000;

	let nearest: Piece | undefined;
	for (const piece of pieces) {
		if (piece.direction !== 'rtl') continue;
		if (!nearest || distance(piece) < distance(nearest)) nearest = piece;
	}
	if (nearest) nearest.text += mark;
}

/** Marks separators and signs as part of the number they belong to, as in "1,250.50" or "5%". */
function joinNumbers(pieces: Piece[]) {
	const isArabic = pieces.some(({ text }) => ARABIC.test(text));
	const separator = isArabic ? ARABIC_NUMBER_SEPARATOR : NUMBER_SEPARATOR;
	const isNumber = (index: number) => pieces[index]?.direction === 'number';

	pieces.forEach((piece, index) => {
		if (separator.test(piece.text) && isNumber(index - 1) && isNumber(index + 1)) {
			piece.direction = 'number';
		}
	});
	pieces.forEach((piece, index) => {
		if (!NUMBER_SIGN.test(piece.text)) return;
		if (isNumber(index - 1) || (!isArabic && isNumber(index + 1))) piece.direction = 'number';
	});
}

/** Reads pieces from right to left, and keeps numbers and left-to-right phrases as they are. */
function readRightToLeft(pieces: Piece[]): string {
	let text = '';
	for (let end = pieces.length; end > 0; ) {
		const start = startOfPhrase(pieces, end - 1);
		const phrase = pieces.slice(start, end).map((piece) => piece.text);
		text += phrase.length === 1 ? (MIRRORED[phrase[0]] ?? phrase[0]) : phrase.join('');
		end = start;
	}
	return text;
}

function startOfPhrase(pieces: Piece[], last: number): number {
	let start = last;
	let hasLetter = pieces[last].direction === 'ltr';
	if (!hasLetter && pieces[last].direction !== 'number') return start;

	for (let i = last - 1; i >= 0 && pieces[i].direction !== 'rtl'; i--) {
		if (pieces[i].direction === 'ltr') hasLetter = true;
		const continuesNumber = pieces[i].direction === 'number' && (hasLetter || i === start - 1);
		if (pieces[i].direction === 'ltr' || continuesNumber) start = i;
	}
	return start;
}
