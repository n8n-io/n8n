import { getKnowledgeMirrorPaths } from '../../files/storage-naming';
import {
	buildMirrorFinalizeCommand,
	buildReadKnowledgeFileCommand,
	buildSearchKnowledgeTextCommand,
	getSearchContextWindow,
	MIRROR_SYNC_TIMEOUT_SECONDS,
	parseReadKnowledgeFileOutput,
	parseRipgrepCountOutput,
	parseRipgrepContentOutput,
} from '../commands';
import { searchKnowledgeTextInputSchema, type KnowledgeFileReference } from '../retrieval-schemas';

const mobyDickFile: KnowledgeFileReference = {
	file: 'moby-dick.txt',
	fileId: 'file-1',
	storedAt: 'fs',
	storageKey: 'agents/agent-1/knowledge-files/file-1/content',
	displayName: 'moby-dick.txt',
	mimeType: 'text/plain',
	fileSizeBytes: 123,
	createdAt: '2026-01-01T00:00:00.000Z',
};

const filesByPath = new Map([[mobyDickFile.file, mobyDickFile]]);
const bearerSecret = 'Authorization: Bearer abc.def-ghi_jkl/mno=012345678901234567890123456789';
const knowledgePaths = getKnowledgeMirrorPaths('daytona');

/** A single-quoted argument as it appears inside the single-quoted `bash -c` script. */
function innerQuoted(value: string): string {
	return `'\\''${value}'\\''`;
}

function rgEvent(
	type: 'match' | 'context',
	lineNumber: number,
	text: string,
	filePath = `./${mobyDickFile.file}`,
) {
	return JSON.stringify({
		type,
		data: {
			path: { text: filePath },
			lines: { text: `${text}\n` },
			line_number: lineNumber,
		},
	});
}

describe('agent knowledge commands', () => {
	describe('searchKnowledgeTextInputSchema', () => {
		it('accepts rg-like searches scoped to exact file paths', () => {
			const parsed = searchKnowledgeTextInputSchema.safeParse({
				pattern: 'Moby Dick',
				path: ['moby-dick.txt', 'extracts.txt'],
				output_mode: 'content',
				head_limit: 5,
				context_lines: 3,
				case_insensitive: true,
			});

			expect(parsed.success).toBe(true);
			if (!parsed.success) throw new Error('Expected search input to parse');
			expect(parsed.data.path).toEqual(['moby-dick.txt', 'extracts.txt']);
		});

		it('allows an omitted path for global search', () => {
			const parsed = searchKnowledgeTextInputSchema.safeParse({ pattern: 'Kubernetes Pod' });

			expect(parsed.success).toBe(true);
			if (!parsed.success) throw new Error('Expected omitted path to parse');
			expect(parsed.data.path).toBeUndefined();
		});

		it('treats catch-all path placeholders as an omitted path', () => {
			for (const path of ['', ' ', '.', '/', '*', ' * ', [], ['.', '/'], ['*']]) {
				const parsed = searchKnowledgeTextInputSchema.safeParse({
					pattern: 'Kubernetes Pod',
					path,
				});

				expect(parsed.success).toBe(true);
				if (!parsed.success) throw new Error('Expected placeholder path to parse');
				expect(parsed.data.path).toBeUndefined();
			}
		});

		it('keeps exact paths while dropping placeholder entries from a mixed array', () => {
			const parsed = searchKnowledgeTextInputSchema.safeParse({
				pattern: 'Kubernetes Pod',
				path: ['moby-dick.txt', '*', '.'],
			});

			expect(parsed.success).toBe(true);
			if (!parsed.success) throw new Error('Expected mixed path array to parse');
			expect(parsed.data.path).toEqual(['moby-dick.txt']);
		});

		it('rejects stale search fields and removed context flags', () => {
			expect(
				searchKnowledgeTextInputSchema.safeParse({
					query: 'Moby Dick',
					mode: 'literal',
					limit: 5,
					contextLines: 3,
				}).success,
			).toBe(false);

			expect(
				searchKnowledgeTextInputSchema.safeParse({
					pattern: 'Moby Dick',
					file: 'moby-dick.txt',
				}).success,
			).toBe(false);

			expect(
				searchKnowledgeTextInputSchema.safeParse({
					pattern: 'Moby Dick',
					fileId: 'file-1',
				}).success,
			).toBe(false);

			expect(
				searchKnowledgeTextInputSchema.safeParse({
					pattern: 'Moby Dick',
					'-A': 1,
				}).success,
			).toBe(false);

			for (const flag of ['-C', 'C', '-i']) {
				expect(
					searchKnowledgeTextInputSchema.safeParse({ pattern: 'Moby Dick', [flag]: 1 }).success,
				).toBe(false);
			}
		});
	});

	describe('buildSearchKnowledgeTextCommand', () => {
		it('builds scoped rg commands with regex pattern and context', () => {
			const command = buildSearchKnowledgeTextCommand(
				{
					pattern: 'Moby Dick|white whale',
					path: ['moby-dick.txt', 'extracts.txt'],
					head_limit: 5,
					context_lines: 3,
				},
				['moby-dick.txt', 'extracts.txt'],
			);

			expect(command).toContain('rg --ignore-case --color=never --hidden --text --json');
			expect(command).toContain('--context 3');
			expect(command).toContain("-e 'Moby Dick|white whale' -- './moby-dick.txt' './extracts.txt'");
			expect(command).not.toContain('-- .');
			expect(command).not.toContain('--fixed-strings');
		});

		it('quotes scoped filenames safely', () => {
			const command = buildSearchKnowledgeTextCommand(
				{ pattern: 'clock', path: ["o'clock notes.txt"] },
				["o'clock notes.txt"],
			);

			expect(command).toContain("'./o'\\''clock notes.txt'");
		});

		it('uses the bounded awk pipeline for all output modes', () => {
			for (const outputMode of ['content', 'files_with_matches', 'count'] as const) {
				const command = buildSearchKnowledgeTextCommand(
					{ pattern: 'Moby Dick', path: [mobyDickFile.file], output_mode: outputMode },
					[mobyDickFile.file],
				);

				expect(command).toContain('set +o pipefail');
				expect(command).toContain(' | awk ');
				expect(command).toContain('command_status="$' + '{PIPESTATUS[0]}"');
				expect(command).toContain('if [ "$command_status" = 141 ]; then command_status=0; fi');
			}
		});

		it('limits content output by top-level ripgrep match events only', () => {
			const command = buildSearchKnowledgeTextCommand(
				{ pattern: 'Moby Dick', path: [mobyDickFile.file], context_lines: 1 },
				[mobyDickFile.file],
			);

			expect(command).toContain('/^\\{"type":"match"/ { matches += 1;');
			expect(command).not.toContain('/"type":"match"/ { matches += 1;');
		});

		it('targets the current directory for an unscoped global search', () => {
			const command = buildSearchKnowledgeTextCommand({ pattern: 'Moby Dick' }, []);

			expect(command).toContain("-e 'Moby Dick' -- .");
			expect(command).not.toContain("-- './");
		});
	});

	describe('buildReadKnowledgeFileCommand', () => {
		it('does not slice line text before parser redaction', () => {
			const command = buildReadKnowledgeFileCommand(mobyDickFile.file, {
				file: mobyDickFile.file,
				ranges: [{ startLine: 7, endLine: 7 }],
			});

			expect(command).not.toContain('substr($0');
		});
	});

	describe('buildMirrorFinalizeCommand', () => {
		it('moves per-sync staged files and manifest into place atomically', () => {
			const command = buildMirrorFinalizeCommand(
				['doc1.txt'],
				[],
				[{ file: 'doc1.txt', fileId: 'file-1' }],
				knowledgePaths,
				'sync-1',
			);

			expect(command).toContain(`mkdir -p ${knowledgePaths.filesDir}`);
			expect(command).toContain(`${knowledgePaths.stagingDir}/sync-1/doc1.txt`);
			expect(command).not.toContain(`${knowledgePaths.filesDir}/.tmp-`);
			expect(command).toContain(`${knowledgePaths.filesDir}/doc1.txt`);
			expect(command).toMatch(/mv\s+.*\.staging\/sync-1\/doc1\.txt.*doc1\.txt/);
			expect(command).toContain(`> ${knowledgePaths.manifestPath}.sync-1.tmp`);
			expect(command).toContain(
				`mv ${knowledgePaths.manifestPath}.sync-1.tmp ${knowledgePaths.manifestPath}`,
			);
			expect(command).toContain('file-1\tdoc1.txt');
			expect(command).toContain(`timeout ${MIRROR_SYNC_TIMEOUT_SECONDS}`);
		});

		it('removes deleted names with rm -f', () => {
			const command = buildMirrorFinalizeCommand([], ['stale.txt'], [], knowledgePaths, 'sync-1');

			expect(command).toContain('rm -f');
			expect(command).toContain(`${knowledgePaths.filesDir}/stale.txt`);
		});

		it('makes the directory of a collection before moving its files into it', () => {
			const command = buildMirrorFinalizeCommand(
				['handbook/leave.txt', 'handbook/expenses.txt', 'docs/api.txt', 'own.txt'],
				[],
				[
					{ file: 'handbook/leave.txt', fileId: 'file-1' },
					{ file: 'handbook/expenses.txt', fileId: 'file-2' },
					{ file: 'docs/api.txt', fileId: 'file-3' },
					{ file: 'own.txt', fileId: 'file-4' },
				],
				knowledgePaths,
				'sync-1',
			);

			expect(command).toContain(
				`mkdir -p ${knowledgePaths.filesDir} ${innerQuoted(`${knowledgePaths.filesDir}/handbook`)} ${innerQuoted(`${knowledgePaths.filesDir}/docs`)} &&`,
			);
			expect(command).toContain(
				`mv ${innerQuoted(`${knowledgePaths.stagingDir}/sync-1/handbook/leave.txt`)} ${innerQuoted(`${knowledgePaths.filesDir}/handbook/leave.txt`)}`,
			);
			expect(command).toContain('file-1\thandbook/leave.txt');
			expect(command).not.toContain('rmdir');
		});

		it('removes the directory of a collection once its last file is deleted', () => {
			const command = buildMirrorFinalizeCommand(
				[],
				['handbook/leave.txt', 'handbook/expenses.txt', 'own.txt'],
				[],
				knowledgePaths,
				'sync-1',
			);

			expect(command).toContain(`mkdir -p ${knowledgePaths.filesDir} &&`);
			expect(command).toContain(
				`rm -f ${innerQuoted(`${knowledgePaths.filesDir}/handbook/leave.txt`)} ${innerQuoted(`${knowledgePaths.filesDir}/handbook/expenses.txt`)} ${innerQuoted(`${knowledgePaths.filesDir}/own.txt`)}`,
			);
			expect(command).toContain(
				`&& { rmdir ${innerQuoted(`${knowledgePaths.filesDir}/handbook`)} 2>/dev/null || true; } &&`,
			);
		});

		it('rejects names that look like path traversal, and paths deeper than one collection directory', () => {
			const rejected = [
				'../secret',
				'handbook/../secret',
				'a/b/c.txt',
				'/handbook/a.txt',
				'handbook/',
			];
			for (const file of rejected) {
				expect(() =>
					buildMirrorFinalizeCommand(
						[file],
						[],
						[{ file, fileId: 'file-1' }],
						knowledgePaths,
						'sync-1',
					),
				).toThrow();
				expect(() =>
					buildMirrorFinalizeCommand([], [file], [], knowledgePaths, 'sync-1'),
				).toThrow();
			}
		});
	});

	describe('parseRipgrepContentOutput', () => {
		it('groups match and context events into compact match context', () => {
			const output = [
				rgEvent('context', 9, 'before the white whale'),
				rgEvent('match', 10, 'Moby Dick appeared'),
				rgEvent('context', 11, 'after the white whale'),
			].join('\n');

			const parsed = parseRipgrepContentOutput(
				output,
				filesByPath,
				getSearchContextWindow({ context_lines: 1 }),
			);

			expect(parsed.incomplete).toBe(false);
			expect(parsed.matches).toEqual([
				{
					file: 'moby-dick.txt',
					fileId: 'file-1',
					displayName: 'moby-dick.txt',
					lineNumber: 10,
					text: 'Moby Dick appeared',
					textTruncated: false,
					context: [
						{ lineNumber: 9, text: 'before the white whale', matched: false },
						{ lineNumber: 10, text: 'Moby Dick appeared', matched: true },
						{ lineNumber: 11, text: 'after the white whale', matched: false },
					],
				},
			]);
		});

		it('omits context when context_lines is zero', () => {
			const parsed = parseRipgrepContentOutput(
				rgEvent('match', 10, 'match'),
				filesByPath,
				getSearchContextWindow({ context_lines: 0 }),
			);

			expect(parsed.matches[0].context).toBeUndefined();
		});

		it('redacts search match and context lines before truncating', () => {
			const output = [
				rgEvent('context', 9, `${'x'.repeat(450)} ${bearerSecret}`),
				rgEvent('match', 10, `${'x'.repeat(450)} ${bearerSecret}`),
			].join('\n');

			const parsed = parseRipgrepContentOutput(
				output,
				filesByPath,
				getSearchContextWindow({ context_lines: 1 }),
			);
			const match = parsed.matches[0];

			expect(match.text).toContain('[REDACTED]');
			expect(match.text).not.toContain('Bearer');
			expect(match.text).not.toContain('abc.def');
			expect(match.textTruncated).toBe(false);
			expect(match.context?.[0]?.text).toContain('[REDACTED]');
			expect(match.context?.[0]?.text).not.toContain('Bearer');
			expect(match.context?.[0]?.text).not.toContain('abc.def');
		});
	});

	describe('count mode', () => {
		it('builds a count command without a custom field separator', () => {
			const command = buildSearchKnowledgeTextCommand(
				{ pattern: 'whale', path: ['moby-dick.txt'], output_mode: 'count' },
				['moby-dick.txt'],
			);

			expect(command).toContain('--count-matches --with-filename');
			expect(command).not.toContain('--field-match-separator');
		});

		it('parses the path:count lines rg emits for --count-matches', () => {
			const parsed = parseRipgrepCountOutput('./moby-dick.txt:97\n', filesByPath);

			expect(parsed.incomplete).toBe(false);
			expect(parsed.counts).toEqual([
				expect.objectContaining({ file: 'moby-dick.txt', count: 97 }),
			]);
		});
	});

	describe('parseReadKnowledgeFileOutput', () => {
		it('redacts read lines before truncating', () => {
			const output = `0\t7\t${'x'.repeat(1950)} ${bearerSecret}\n`;

			const parsed = parseReadKnowledgeFileOutput(output, mobyDickFile, {
				file: mobyDickFile.file,
				ranges: [{ startLine: 7, endLine: 7 }],
			});

			expect(parsed.ranges[0].text).toContain('[REDACTED]');
			expect(parsed.ranges[0].text).not.toContain('Bearer');
			expect(parsed.ranges[0].text).not.toContain('abc.def');
			expect(parsed.truncated).toBe(false);
		});
	});
});
