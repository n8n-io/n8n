import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { writeJsonArrayFile } from '../write-json-array-file';

describe('writeJsonArrayFile()', () => {
	let dir: string;
	let file: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), 'n8n-write-json-array-test-'));
		file = path.join(dir, 'out.json');
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it.each([[[]], [[{ a: 1 }]], [[{ a: 1 }, 'two', 3]]])('writes %j as JSON', async (data) => {
		await writeJsonArrayFile(file, data);

		expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual(data);
	});

	it('writes the result of the transform', async () => {
		await writeJsonArrayFile(file, [1, 2], (entry) => entry * 2);

		expect(JSON.parse(readFileSync(file, 'utf-8'))).toEqual([2, 4]);
	});

	it('rejects with the error of an entry that throws', async () => {
		const error = new Error('bad entry');

		const write = writeJsonArrayFile(file, [1, 2], (entry) => {
			if (entry === 2) throw error;
			return entry;
		});

		await expect(write).rejects.toBe(error);
	});
});
