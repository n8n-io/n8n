import {
	formatKnowledgeFileSize,
	getKnowledgeFileKind,
	getKnowledgeFileTypeLabel,
} from './knowledgeFile';

describe('getKnowledgeFileKind', () => {
	it.each([
		['rows.csv', '', 'csv'],
		['export', 'text/csv', 'csv'],
		['Guide.PDF', '', 'pdf'],
		['scan', 'application/pdf', 'pdf'],
		['README.md', '', 'markdown'],
		['notes.markdown', '', 'markdown'],
		['notes', 'text/markdown', 'markdown'],
		['notes.txt', '', 'txt'],
		['notes', 'text/plain', 'txt'],
		['archive.zip', 'application/zip', 'other'],
	])('reads %s with the type "%s" as %s', (fileName, mimeType, kind) => {
		expect(getKnowledgeFileKind({ fileName, mimeType })).toBe(kind);
	});
});

describe('formatKnowledgeFileSize', () => {
	it.each([
		[1023, '1023 B'],
		[1024, '1.0 KB'],
		[1331, '1.3 KB'],
		[1_048_576, '1.0 MB'],
		[2_621_440, '2.5 MB'],
	])('shows %i bytes as %s', (bytes, text) => {
		expect(formatKnowledgeFileSize(bytes)).toBe(text);
	});
});

describe('getKnowledgeFileTypeLabel', () => {
	it.each([
		['README.md', 'text/markdown', 'Markdown'],
		['Guide.pdf', 'application/pdf', 'PDF'],
		['archive.zip', 'application/zip', 'File'],
	])('labels %s as %s', (fileName, mimeType, label) => {
		expect(getKnowledgeFileTypeLabel({ fileName, mimeType })).toBe(label);
	});
});
