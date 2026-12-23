import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { readLocaleFile } from '../read-locale-file';

describe('readLocaleFile()', () => {
	let dir: string;

	beforeEach(() => {
		dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'n8n-read-locale-file-test-')));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it('reads a file that starts with a byte order mark', async () => {
		const file = path.join(dir, 'ui.json');
		writeFileSync(file, '﻿{"generic.save":"Guardar"}');

		const result = await readLocaleFile(file, dir, 1);

		expect(result).toEqual({ status: 'ok', content: { 'generic.save': 'Guardar' } });
	});
});
