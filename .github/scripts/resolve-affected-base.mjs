#!/usr/bin/env node
// Publishes the base and head commits for `turbo --affected` and lockfile
// comparison to `$GITHUB_OUTPUT`. Node builtins only: it runs before setup-node.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * @param {string} ref
 * @returns {string}
 */
function gitRevParse(ref) {
	return execFileSync('git', ['rev-parse', ref], { encoding: 'utf8' }).trim();
}

/**
 * Resolve the commit range that lint, typecheck, and lockfile checks compare.
 *
 * - `merge_group`: compare `diffBase` (the merge base with the target branch)
 *   to `HEAD` so every queued entry checks the whole stack. Do not use
 *   `merge_group.base_sha`, which points to the previous queue entry instead.
 * - incremental `pull_request`: compare the last green PR commit (`diffBase`)
 *   to `HEAD^2` (the PR head) so intervening base-branch commits stay excluded.
 * - full `pull_request`: compare `HEAD^1` (the base parent of the test-merge
 *   commit) to `HEAD` so a stale PR does not pull in base-branch drift.
 *
 * @param {object} [options]
 * @param {string} [options.eventName]
 * @param {boolean} [options.incremental]
 * @param {string} [options.diffBase]
 * @param {(ref: string) => string} [options.revParse]
 * @returns {{ sha: string, head: string, lockfileBase: string }}
 */
export function resolveAffectedBase({
	eventName = process.env.EVENT_NAME ?? '',
	incremental = process.env.INCREMENTAL === 'true',
	diffBase = process.env.DIFF_BASE ?? '',
	revParse = gitRevParse,
} = {}) {
	if (eventName === 'merge_group') {
		if (!diffBase) {
			throw new Error('DIFF_BASE is required on merge_group events');
		}
		return {
			sha: diffBase,
			head: 'HEAD',
			lockfileBase: diffBase,
		};
	}

	const firstParent = revParse('HEAD^1');

	if (incremental) {
		if (!diffBase) {
			throw new Error('DIFF_BASE is required on incremental runs');
		}
		return {
			sha: diffBase,
			head: revParse('HEAD^2'),
			lockfileBase: firstParent,
		};
	}

	return {
		sha: firstParent,
		head: 'HEAD',
		lockfileBase: firstParent,
	};
}

/**
 * @param {{ sha: string, head: string, lockfileBase: string }} result
 * @param {NodeJS.ProcessEnv} [env]
 */
export function writeAffectedBaseOutputs(result, env = process.env) {
	if (!env.GITHUB_OUTPUT) return;
	appendFileSync(
		env.GITHUB_OUTPUT,
		`lockfile-base=${result.lockfileBase}\nsha=${result.sha}\nhead=${result.head}\n`,
		'utf8',
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	try {
		const result = resolveAffectedBase();
		writeAffectedBaseOutputs(result);
		console.log(
			`Affected range: ${result.sha}..${result.head} (lockfile base: ${result.lockfileBase})`,
		);
	} catch (error) {
		console.error(`::error::${error.message}`);
		process.exit(1);
	}
}
