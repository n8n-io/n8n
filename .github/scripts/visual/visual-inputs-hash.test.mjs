import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parse } from 'yaml';

import { BASELINE_KEY_PREFIX, VISUAL_INPUTS, visualInputsKey } from './visual-inputs-hash.mjs';

const readYaml = (file) => parse(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));

describe('visualInputsKey', () => {
	let repo;
	const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
	const write = (file, content) => {
		mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
		writeFileSync(path.join(repo, file), content);
	};
	const commit = (file, content) => {
		write(file, content);
		git('add', '-A');
		git('commit', '-q', '-m', file);
		return git('rev-parse', 'HEAD');
	};

	before(() => {
		repo = mkdtempSync(path.join(tmpdir(), 'visual-inputs-'));
		git('init', '-q');
		git('config', 'user.email', 'test@example.com');
		git('config', 'user.name', 'Test');
		write('packages/frontend/@n8n/design-system/src/Button.vue', 'a');
		write('packages/frontend/@n8n/i18n/src/locales/en.json', '{}');
		write('packages/frontend/@n8n/frontend-utils/src/index.ts', 'a');
		commit('pnpm-lock.yaml', 'lock');
	});

	after(() => rmSync(repo, { recursive: true, force: true }));

	it('gives the same key for the same commit', () => {
		const head = git('rev-parse', 'HEAD');
		assert.equal(visualInputsKey(head, repo), visualInputsKey(head, repo));
		assert.ok(visualInputsKey(head, repo).startsWith(BASELINE_KEY_PREFIX));
	});

	it('does not reuse a baseline from a different rendering environment', () => {
		const head = git('rev-parse', 'HEAD');
		const key = visualInputsKey(head, repo, 'ubuntu-24/fonts-a');
		assert.notEqual(key, visualInputsKey(head, repo, 'ubuntu-24/fonts-b'));
		assert.notEqual(key, visualInputsKey(head, repo, 'ubuntu-26/fonts-a'));
	});

	it('changes the key when design-system or frontend-utils/src changes', () => {
		const first = visualInputsKey(git('rev-parse', 'HEAD'), repo);
		const second = visualInputsKey(
			commit('packages/frontend/@n8n/design-system/src/Button.vue', 'b'),
			repo,
		);
		const third = visualInputsKey(
			commit('packages/frontend/@n8n/frontend-utils/src/index.ts', 'b'),
			repo,
		);
		assert.notEqual(first, second);
		assert.notEqual(second, third);
	});

	it('keeps the key when only editor-ui or i18n/src changes', () => {
		const before = visualInputsKey(git('rev-parse', 'HEAD'), repo);
		const editor = visualInputsKey(commit('packages/frontend/editor-ui/src/App.vue', 'x'), repo);
		const i18n = visualInputsKey(
			commit('packages/frontend/@n8n/i18n/src/locales/en.json', '{"a":1}'),
			repo,
		);
		assert.equal(editor, before);
		assert.equal(i18n, before);
	});

	it('reads the commit, not the working tree', () => {
		const head = git('rev-parse', 'HEAD');
		const committed = visualInputsKey(head, repo);
		write('packages/frontend/@n8n/design-system/src/Button.vue', 'uncommitted');
		assert.equal(visualInputsKey(head, repo), committed);
		git('checkout', '--', '.');
	});

	it('fails for a commit that does not exist', () => {
		assert.throws(() => visualInputsKey('0'.repeat(40), repo));
	});
});

describe('visual inputs lists', () => {
	it('keeps the input list, the baseline paths and the visual filter equal', () => {
		// Files keep their name, and folders match everything in them.
		const globs = VISUAL_INPUTS.map((input) => (/\.[a-z]+$/.test(input) ? input : `${input}/**`));
		const baselinePaths = readYaml('workflows/test-visual-baseline.yml').on.push.paths;
		// The filter also runs the check for the `.github` files that the job uses.
		const filterInputs = readYaml('ci-filters/pull-requests.yml').filters.visual.paths.filter(
			(entry) => !entry.startsWith('.github/'),
		);
		assert.deepEqual(baselinePaths, globs);
		assert.deepEqual(filterInputs, globs);
	});
});
