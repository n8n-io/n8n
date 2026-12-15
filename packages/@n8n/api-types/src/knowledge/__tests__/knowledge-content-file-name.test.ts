import { getKnowledgeContentFileName } from '../knowledge-content-file-name';

describe('getKnowledgeContentFileName', () => {
	it.each([
		['report.pdf', 'report.txt'],
		['report.PDF', 'report.txt'],
		['Report.pdf', 'Report.txt'],
		['notes.txt', 'notes.txt'],
		['x.pdf.pdf', 'x.pdf.txt'],
		['.hidden.pdf', '.hidden.txt'],
		// A leading dot does not start an extension.
		['.pdf', '.pdf'],
		['..pdf', '..txt'],
		['dir/report.pdf', 'report.txt'],
		['dir/', 'dir'],
		['a\\b.pdf', 'a_b.txt'],
		['a\nb.txt', 'a_b.txt'],
	])('stores %j as %j', (fileName, contentFileName) => {
		expect(getKnowledgeContentFileName(fileName)).toBe(contentFileName);
	});

	it.each(['', '.', '..', '/', 'dir/..'])('rejects %j', (fileName) => {
		expect(getKnowledgeContentFileName(fileName)).toBeUndefined();
	});
});
