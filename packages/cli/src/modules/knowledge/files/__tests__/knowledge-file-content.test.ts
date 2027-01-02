import { KNOWLEDGE_FILE_CONTENT_MAX_BYTES } from '@n8n/api-types';

import { toKnowledgeFileContentDto } from '../knowledge-file-content';

const MAX = KNOWLEDGE_FILE_CONTENT_MAX_BYTES;

describe('toKnowledgeFileContentDto', () => {
	it('returns a text of exactly the limit in full', () => {
		const text = 'Grüße\n' + 'a'.repeat(MAX - Buffer.byteLength('Grüße\n'));

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: text,
			truncated: false,
		});
	});

	it('cuts a longer text at its last line break', () => {
		const lines = 'a'.repeat(MAX - 10) + '\n' + 'bbbbb';
		const text = lines + '\n' + 'c'.repeat(20);

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: lines,
			truncated: true,
		});
	});

	it('keeps a whole line that ends at the limit', () => {
		const lines = 'a'.repeat(MAX - 10) + '\n' + 'b'.repeat(9);
		const text = lines + '\n' + 'c';

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: lines,
			truncated: true,
		});
	});

	it('cuts at a line break that keeps half of the limit', () => {
		const text = 'a'.repeat(MAX / 2) + '\n' + 'b'.repeat(MAX);

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: 'a'.repeat(MAX / 2),
			truncated: true,
		});
	});

	it('cuts at the limit when the last line break would keep less than half of it', () => {
		const text = 'Title\n' + 'a'.repeat(2 * MAX);

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: 'Title\n' + 'a'.repeat(MAX - 6),
			truncated: true,
		});
	});

	it('cuts a longer text without line breaks at the limit', () => {
		expect(toKnowledgeFileContentDto(Buffer.from('a'.repeat(MAX + 10)))).toEqual({
			content: 'a'.repeat(MAX),
			truncated: true,
		});
	});

	it('cuts a longer text without line breaks before the character that the limit splits', () => {
		const text = 'a'.repeat(MAX - 1) + 'é' + 'zzz';

		expect(toKnowledgeFileContentDto(Buffer.from(text))).toEqual({
			content: 'a'.repeat(MAX - 1),
			truncated: true,
		});
	});

	it('shows bytes that are not UTF-8 as replacement characters', () => {
		expect(toKnowledgeFileContentDto(Buffer.from([0x68, 0x69, 0xff]))).toEqual({
			content: 'hi\uFFFD',
			truncated: false,
		});
	});
});
