import fg from 'fast-glob';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = path.resolve(__dirname, '..');

describe('code-health memory guard', () => {
	it('forbids bulk ts-morph addSourceFilesAtPaths calls in analyzer source', () => {
		const sourceFiles = fg.sync(['**/*.ts', '!**/*.test.ts'], {
			cwd: SRC_DIR,
			absolute: true,
		});

		const offenders = sourceFiles
			.filter((filePath) => /\baddSourceFilesAtPaths\s*\(/.test(fs.readFileSync(filePath, 'utf8')))
			.map((filePath) => path.relative(SRC_DIR, filePath));

		expect(
			offenders,
			'Stream files one at a time with parseSourceFile() instead of loading whole packages via ts-morph addSourceFilesAtPaths().',
		).toEqual([]);
	});
});
