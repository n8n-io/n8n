import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { parse } from 'yaml';

import { evaluateFilter, parseFilters } from '../../actions/ci-filter/ci-filter.mjs';
import { BASELINE_KEY_PREFIX, VISUAL_INPUTS, visualInputsKey } from './visual-inputs-hash.mjs';

const workflowFile = (name) =>
	parse(readFileSync(new URL(`../../workflows/${name}`, import.meta.url), 'utf8'));

const visualFilter = () => {
	const job = workflowFile('ci-pull-requests.yml').jobs['install-and-build'];
	const step = job.steps.find((candidate) => candidate.name === 'Check for relevant changes');
	return parseFilters(step.with.filters).get('visual');
};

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
		commit('pnpm-lock.yaml', 'lock');
	});

	after(() => rmSync(repo, { recursive: true, force: true }));

	it('gives the same key for the same commit', () => {
		const head = git('rev-parse', 'HEAD');
		assert.equal(visualInputsKey(head, repo), visualInputsKey(head, repo));
		assert.ok(visualInputsKey(head, repo).startsWith(BASELINE_KEY_PREFIX));
	});

	it('changes the key when design-system or i18n/src changes', () => {
		const first = visualInputsKey(git('rev-parse', 'HEAD'), repo);
		const second = visualInputsKey(
			commit('packages/frontend/@n8n/design-system/src/Button.vue', 'b'),
			repo,
		);
		const third = visualInputsKey(
			commit('packages/frontend/@n8n/i18n/src/locales/en.json', '{"a":1}'),
			repo,
		);
		assert.notEqual(first, second);
		assert.notEqual(second, third);
	});

	it('keeps the key when only editor-ui changes', () => {
		const before = visualInputsKey(git('rev-parse', 'HEAD'), repo);
		const after = visualInputsKey(commit('packages/frontend/editor-ui/src/App.vue', 'x'), repo);
		assert.equal(after, before);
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
	it('keeps the input list, the baseline paths and the PR filter equal', () => {
		// Files keep their name, and folders match everything in them.
		const globs = VISUAL_INPUTS.map((input) => (/\.[a-z]+$/.test(input) ? input : `${input}/**`));
		const baselinePaths = workflowFile('test-visual-baseline.yml').on.push.paths;
		assert.deepEqual(baselinePaths, globs);
		assert.deepEqual(visualFilter().slice(0, VISUAL_INPUTS.length), globs);
	});

	it('runs Visual tests for a PR that changes only en.json', () => {
		assert.equal(
			evaluateFilter(['packages/frontend/@n8n/i18n/src/locales/en.json'], visualFilter()),
			true,
		);
	});

	it('does not run Visual tests for an editor-ui change', () => {
		assert.equal(
			evaluateFilter(['packages/frontend/editor-ui/src/App.vue'], visualFilter()),
			false,
		);
	});
});
