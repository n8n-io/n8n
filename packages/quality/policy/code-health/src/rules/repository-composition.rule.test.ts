import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RepositoryCompositionRule } from './repository-composition.rule.js';

describe('RepositoryCompositionRule', () => {
	let rootDir: string;
	let rule: RepositoryCompositionRule;

	function write(rel: string, content: string): string {
		const fullPath = path.join(rootDir, rel);
		fs.mkdirSync(path.dirname(fullPath), { recursive: true });
		fs.writeFileSync(fullPath, content);
		return rel;
	}

	beforeEach(() => {
		rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repo-composition-')));
		rule = new RepositoryCompositionRule();
	});

	afterEach(() => fs.rmSync(rootDir, { recursive: true, force: true }));

	it('rejects exported BaseRepository and Repository subclasses in added files', async () => {
		const added = write(
			'packages/cli/src/modules/foo/foo.repository.ts',
			`import { BaseRepository } from '@n8n/db';
export class FooRepository extends BaseRepository<Foo> {}`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [added] });
		expect(violations).toHaveLength(1);
		expect(violations[0].message).toContain('extends `BaseRepository`');
	});

	it('allows a file-private BaseRepository table composed inside an exported repository', async () => {
		const added = write(
			'packages/cli/src/modules/foo/foo.repository.ts',
			`import { BaseRepository } from '@n8n/db';
class FooTable extends BaseRepository<Foo> {}
export class FooRepository { private readonly table: FooTable; }`,
		);

		expect(await rule.analyze({ rootDir, addedFiles: [added] })).toEqual([]);
	});

	it('rejects deprecated withTransaction import and QueryFailedError string-matching', async () => {
		const added = write(
			'packages/cli/src/modules/foo/foo.service.ts',
			`import { withTransaction } from '@n8n/db';
export function run(error: Error) {
	if (error.name === 'QueryFailedError') return withTransaction;
}`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [added] });
		expect(violations).toHaveLength(2);
		expect(violations.map((v) => v.message)).toEqual(
			expect.arrayContaining([
				expect.stringContaining('withTransaction'),
				expect.stringContaining('QueryFailedError'),
			]),
		);
	});

	it('rejects `as never` in added CLI tests and `../` imports in added editor-ui files', async () => {
		const cliTest = write(
			'packages/cli/src/modules/foo/__tests__/foo.test.ts',
			'const ctx = {} as never; void ctx;',
		);
		const feFile = write(
			'packages/frontend/editor-ui/src/features/agents/components/Foo.vue',
			'<script setup lang="ts">\nimport { x } from \'../utils/x\';\n</script>\n',
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [cliTest, feFile] });
		expect(violations).toHaveLength(2);
		expect(violations.map((v) => v.message)).toEqual(
			expect.arrayContaining([
				expect.stringContaining('`as never`'),
				expect.stringContaining('Parent-relative `../`'),
			]),
		);
	});
});
