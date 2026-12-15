import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { evaluatePolicy, parsePolicyConfig } from '../../actions/ci-filter/ci-filter.mjs';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SOURCE_DIRS = [
	'packages/frontend/@n8n/design-system/src',
	'packages/frontend/@n8n/storybook/.storybook',
];
/** Packages that the `visual` filter leaves out, because no screenshot depends on them. */
const LEFT_OUT = /['"`](@n8n\/(?:i18n|stores|chat))(?:\/[^'"`]*)?['"`]/;
/** `preview.ts` installs the i18n plugin. The design system reads its own locale. */
const ALLOWED = [
	{ file: 'packages/frontend/@n8n/storybook/.storybook/preview.ts', pkg: '@n8n/i18n' },
];
const SOURCE_FILE = /\.(ts|tsx|js|mjs|vue)$/;

/** Lists the files under `dirs` (relative to `root`) that import a left-out package. */
function findLeftOutImports(root, dirs) {
	const found = [];
	for (const dir of dirs) {
		for (const entry of readdirSync(path.join(root, dir), {
			recursive: true,
			withFileTypes: true,
		})) {
			if (!entry.isFile() || !SOURCE_FILE.test(entry.name)) continue;
			const file = path.relative(root, path.join(entry.parentPath, entry.name));
			const pkg = LEFT_OUT.exec(readFileSync(path.join(root, file), 'utf8'))?.[1];
			if (pkg && !ALLOWED.some((allowed) => allowed.file === file && allowed.pkg === pkg)) {
				found.push(`${file} imports ${pkg}`);
			}
		}
	}
	return found;
}

describe('visual inputs', () => {
	it('no design-system source or story imports a package that the visual filter leaves out', () => {
		const found = findLeftOutImports(ROOT, SOURCE_DIRS);
		assert.deepEqual(
			found,
			[],
			`Add the imported package's src/** to the \`visual\` filter in .github/ci-filters/pull-requests.yml: ${found.join('; ')}`,
		);
	});

	it('finds a new import of a left-out package', () => {
		const root = mkdtempSync(path.join(tmpdir(), 'visual-imports-'));
		try {
			const file = path.join(root, SOURCE_DIRS[0], 'components/N8nTest/Test.vue');
			mkdirSync(path.dirname(file), { recursive: true });
			mkdirSync(path.join(root, SOURCE_DIRS[1]), { recursive: true });
			writeFileSync(file, "<script setup>import { useI18n } from '@n8n/i18n';</script>");
			assert.deepEqual(findLeftOutImports(root, SOURCE_DIRS), [
				`${SOURCE_DIRS[0]}/components/N8nTest/Test.vue imports @n8n/i18n`,
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe('visual filter', () => {
	const policy = parsePolicyConfig(
		readFileSync(path.join(ROOT, '.github/ci-filters/pull-requests.yml'), 'utf8'),
	);
	const runsVisual = (file, context = {}) =>
		evaluatePolicy(policy, [file], {
			eventName: 'pull_request',
			repository: 'n8n-io/n8n',
			...context,
		}).results.visual;

	it('skips a PR that changes only en.json', () => {
		assert.equal(runsVisual('packages/frontend/@n8n/i18n/src/locales/en.json'), false);
	});

	it('runs for a change to a script that the job imports, or to its caller', () => {
		assert.equal(runsVisual('.github/scripts/github-helpers.mjs'), true);
		assert.equal(runsVisual('.github/workflows/ci-pull-requests.yml'), true);
	});

	it('runs for a design-system component, also on a fork PR', () => {
		const file = 'packages/frontend/@n8n/design-system/src/components/N8nButton/Button.vue';
		assert.equal(runsVisual(file), true);
		assert.equal(runsVisual(file, { isFork: true }), true);
	});
});
