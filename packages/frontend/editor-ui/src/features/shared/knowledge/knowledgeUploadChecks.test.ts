import { describe, expect, it } from 'vitest';

import {
	checkKnowledgeUpload,
	findDuplicateKnowledgeFiles,
	uploadRejectionReports,
	type KnowledgeUploadCheck,
	type KnowledgeUploadLimits,
} from './knowledgeUploadChecks';

const MB = 1024 * 1024;

const limits: KnowledgeUploadLimits = {
	maxFileSizeBytes: 5 * MB,
	maxFilesPerUpload: 2,
	maxTotalSizeBytes: 10 * MB,
};

function makeFile(name: string, size = 1) {
	const file = new File(['x'], name);
	Object.defineProperty(file, 'size', { value: size });
	return file;
}

describe('findDuplicateKnowledgeFiles', () => {
	const existing = [
		{ id: 'f1', fileName: 'Refunds.pdf' },
		{ id: 'f2', fileName: 'Prices.txt' },
	];

	it('matches files by the name under which they are stored', () => {
		const refunds = makeFile('Refunds.txt');
		const prices = makeFile('Prices.PDF');
		const shipping = makeFile('Shipping.pdf');

		expect(findDuplicateKnowledgeFiles([refunds, shipping, prices], existing)).toEqual({
			newFiles: [shipping],
			duplicates: [
				{ file: refunds, existingFile: existing[0] },
				{ file: prices, existingFile: existing[1] },
			],
		});
	});

	it('treats names that differ only in case as different files', () => {
		const refunds = makeFile('refunds.pdf');

		expect(findDuplicateKnowledgeFiles([refunds], existing)).toEqual({
			newFiles: [refunds],
			duplicates: [],
		});
	});
});

describe('checkKnowledgeUpload', () => {
	it('accepts files within every limit', () => {
		const files = [makeFile('a.pdf', 5 * MB), makeFile('b.txt', 1 * MB)];

		expect(checkKnowledgeUpload(files, limits, { existingSizeBytes: 4 * MB })).toEqual({
			accepted: files,
			acceptedBytes: 6 * MB,
			wrongType: [],
			tooLarge: [],
		});
	});

	it.each(['setup.exe', 'README', '.md', 'notes.'])('rejects %s by its extension', (name) => {
		const wrong = makeFile(name);

		expect(checkKnowledgeUpload([wrong], limits, { existingSizeBytes: 0 })).toEqual({
			accepted: [],
			acceptedBytes: 0,
			wrongType: [wrong],
			tooLarge: [],
		});
	});

	it.each(['a.csv', 'a.md', 'a.markdown', 'a.pdf', 'a.txt', 'Report.Final.PDF'])(
		'accepts %s by its extension',
		(name) => {
			expect(
				checkKnowledgeUpload([makeFile(name)], limits, { existingSizeBytes: 0 }).accepted,
			).toHaveLength(1);
		},
	);

	it('rejects a file over the size limit and keeps the others', () => {
		const big = makeFile('big.pdf', 5 * MB + 1);
		const small = makeFile('small.pdf');

		expect(checkKnowledgeUpload([big, small], limits, { existingSizeBytes: 0 })).toEqual({
			accepted: [small],
			acceptedBytes: 1,
			wrongType: [],
			tooLarge: [big],
		});
	});

	it('reports a file with a wrong extension only as a wrong type, also when it is too large', () => {
		const wrong = makeFile('big.exe', 5 * MB + 1);

		expect(checkKnowledgeUpload([wrong], limits, { existingSizeBytes: 0 })).toMatchObject({
			wrongType: [wrong],
			tooLarge: [],
		});
	});

	it('counts only the files that pass the per-file checks against the count limit', () => {
		const files = [makeFile('a.pdf'), makeFile('b.pdf')];

		const result = checkKnowledgeUpload([makeFile('c.exe'), ...files], limits, {
			existingSizeBytes: 0,
		});

		expect(result.rejection).toBeUndefined();
		expect(result.accepted).toEqual(files);
	});

	it('refuses the selection when more files than the count limit pass the per-file checks', () => {
		const result = checkKnowledgeUpload(
			[makeFile('a.pdf'), makeFile('b.pdf'), makeFile('c.pdf')],
			limits,
			{ existingSizeBytes: 0 },
		);

		expect(result.rejection).toBe('too_many_files');
		expect(result.accepted).toHaveLength(3);
	});

	it('refuses the selection when it takes the total over the limit', () => {
		const result = checkKnowledgeUpload([makeFile('a.pdf', 4 * MB + 1)], limits, {
			existingSizeBytes: 6 * MB,
		});

		expect(result.rejection).toBe('total_limit');
	});

	it('accepts a selection that takes the total exactly to the limit', () => {
		const result = checkKnowledgeUpload([makeFile('a.pdf', 4 * MB)], limits, {
			existingSizeBytes: 6 * MB,
		});

		expect(result.rejection).toBeUndefined();
	});

	it('leaves the rejected files out of the total', () => {
		const result = checkKnowledgeUpload(
			[makeFile('a.pdf', 4 * MB), makeFile('b.exe', 4 * MB), makeFile('c.pdf', 5 * MB + 1)],
			limits,
			{ existingSizeBytes: 6 * MB },
		);

		expect(result.rejection).toBeUndefined();
	});

	it('accepts a replace that does not grow, also when the total is over the limit', () => {
		const result = checkKnowledgeUpload([makeFile('a.pdf', 2 * MB)], limits, {
			existingSizeBytes: 12 * MB,
			replacedSizeBytes: 2 * MB,
		});

		expect(result.rejection).toBeUndefined();
	});

	it('counts only the growth of a replace against the total', () => {
		const fits = checkKnowledgeUpload([makeFile('a.pdf', 3 * MB)], limits, {
			existingSizeBytes: 9 * MB,
			replacedSizeBytes: 2 * MB,
		});
		const over = checkKnowledgeUpload([makeFile('a.pdf', 3 * MB + 1)], limits, {
			existingSizeBytes: 9 * MB,
			replacedSizeBytes: 2 * MB,
		});

		expect(fits.rejection).toBeUndefined();
		expect(over.rejection).toBe('total_limit');
	});

	it('refuses nothing as a whole when no file passes the per-file checks, also above the total', () => {
		const result = checkKnowledgeUpload([makeFile('a.exe')], limits, {
			existingSizeBytes: 11 * MB,
		});

		expect(result.rejection).toBeUndefined();
		expect(result.accepted).toEqual([]);
	});
});

describe('uploadRejectionReports', () => {
	const accepted = [makeFile('a.pdf'), makeFile('b.pdf')];
	const wrongType = [makeFile('c.exe')];
	const tooLarge = [
		makeFile('d.pdf', 9 * MB),
		makeFile('e.pdf', 9 * MB),
		makeFile('f.pdf', 9 * MB),
	];

	it('reports only the rejection, with the accepted count', () => {
		const check: KnowledgeUploadCheck = {
			accepted,
			acceptedBytes: 0,
			wrongType,
			tooLarge,
			rejection: 'too_many_files',
		};

		expect(uploadRejectionReports(check)).toEqual([{ reason: 'too_many_files', fileCount: 2 }]);
	});

	it('reports the files of the wrong type', () => {
		expect(uploadRejectionReports({ accepted, acceptedBytes: 0, wrongType, tooLarge: [] })).toEqual(
			[{ reason: 'file_type', fileCount: 1 }],
		);
	});

	it('reports the files that are too large', () => {
		expect(uploadRejectionReports({ accepted, acceptedBytes: 0, wrongType: [], tooLarge })).toEqual(
			[{ reason: 'file_size', fileCount: 3 }],
		);
	});

	it('reports the wrong type before the size', () => {
		expect(uploadRejectionReports({ accepted, acceptedBytes: 0, wrongType, tooLarge })).toEqual([
			{ reason: 'file_type', fileCount: 1 },
			{ reason: 'file_size', fileCount: 3 },
		]);
	});

	it('reports nothing for a clean selection', () => {
		expect(
			uploadRejectionReports({ accepted, acceptedBytes: 0, wrongType: [], tooLarge: [] }),
		).toEqual([]);
	});
});
