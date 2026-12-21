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
		const baseRepo = write(
			'packages/cli/src/modules/foo/foo.repository.ts',
			`import { BaseRepository } from '@n8n/db';
export class FooRepository extends BaseRepository<Foo> {}`,
		);
		const typeormRepo = write(
			'packages/cli/src/modules/foo/bar.repository.ts',
			`import { Repository } from '@n8n/typeorm';
export class BarRepository extends Repository<Bar> {}`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [baseRepo, typeormRepo] });
		expect(violations).toHaveLength(2);
		expect(violations.map((v) => v.message)).toEqual(
			expect.arrayContaining([
				expect.stringContaining('extends `BaseRepository`'),
				expect.stringContaining('extends `Repository`'),
			]),
		);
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

	it.each(['frontend/editor-ui', 'cli'])(
		'rejects fixed waits in new %s unit tests',
		async (pkg) => {
			const file = write(
				`packages/${pkg}/src/example.test.ts`,
				`import { sleep as pause } from '@n8n/utils/sleep';
await pause(100);
await new Promise((done) => setTimeout(done, 50));
await new Promise((done) => setTimeout(done, 0));`,
			);
			const violations = await rule.analyze({ rootDir, addedFiles: [file] });
			expect(violations.map((v) => v.line)).toEqual([2, 3]);
		},
	);

	it('rejects named/namespace withTransaction, QueryFailedError string-matching, and inline sleep Promises', async () => {
		const added = write(
			'packages/cli/src/modules/foo/foo.service.ts',
			`import * as db from '@n8n/db';
import { withTransaction } from '@n8n/db';
export async function run(error: Error) {
	await new Promise((resolve) => setTimeout(resolve, 100));
	if (error.name === 'QueryFailedError') return [withTransaction, db.withTransaction];
}`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [added] });
		expect(violations).toHaveLength(4);
		expect(violations.map((v) => v.message)).toEqual(
			expect.arrayContaining([
				expect.stringContaining('Deprecated `withTransaction` imported'),
				expect.stringContaining(
					'Deprecated `withTransaction` accessed through `@n8n/db` namespace',
				),
				expect.stringContaining('QueryFailedError'),
				expect.stringContaining('Hand-rolled'),
			]),
		);
	});

	it('rejects `as never` in added CLI tests and static/multiline/dynamic `../` imports in added editor-ui files', async () => {
		const cliTest = write(
			'packages/cli/src/modules/foo/__tests__/foo.test.ts',
			'const ctx = {} as never; void ctx;',
		);
		const feFile = write(
			'packages/frontend/editor-ui/src/features/agents/components/Foo.vue',
			`<script setup lang="ts">
import {
	x,
} from '../utils/x';
const lazy = () => import('../utils/y');
void x;
void lazy;
</script>
`,
		);

		const violations = await rule.analyze({ rootDir, addedFiles: [cliTest, feFile] });
		expect(violations).toHaveLength(3);
	});
});
