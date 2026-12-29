import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createGit } from '../create-git';

describe('createGit', () => {
	let baseDir: string;

	beforeEach(async () => {
		baseDir = mkdtempSync(path.join(tmpdir(), 'create-git-'));
		await createGit({ baseDir }).init();
	});

	afterEach(() => rmSync(baseDir, { recursive: true, force: true }));

	it('returns the output of a command unchanged, with and without output', async () => {
		const git = createGit({ baseDir });

		await expect(git.raw(['tag'])).resolves.toBe('');
		await expect(git.raw(['rev-parse', '--is-bare-repository'])).resolves.toBe('false\n');
	});

	it('still rejects when a command fails', async () => {
		await expect(createGit({ baseDir }).raw(['checkout', 'missing'])).rejects.toThrow('missing');
	});
});
