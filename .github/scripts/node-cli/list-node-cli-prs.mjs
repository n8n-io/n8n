/**
 * Lists the n8n PRs that changed `@n8n/node-cli` between two published versions.
 *
 * npm does not record the source commit of a `@n8n/node-cli` version. Each
 * release commit bumps the version in the package.json of the CLI and gets an
 * `n8n@x.y.z` tag, so the script finds the tagged commit that sets each
 * version and lists the commits between them that touch the CLI directory.
 *
 * The checkout must have the full history and the tags (`fetch-depth: 0`).
 *
 * Usage:
 *   node list-node-cli-prs.mjs --from <version> --to <version>
 *
 * Writes a markdown list to the `prs` output in `GITHUB_OUTPUT`, or to stdout
 * when `GITHUB_OUTPUT` is not set.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// The list goes into a PR body on n8n-nodes-starter, so references must name
// this repository.
const REPO = 'n8n-io/n8n';
export const NODE_CLI_DIR = 'packages/@n8n/node-cli';
const PACKAGE_JSON = `${NODE_CLI_DIR}/package.json`;

// Every release bumps the CLI version. These commits carry no CLI change.
const RELEASE_COMMIT = /^:rocket: Release /;
const PR_REF = /\(#(\d+)\)$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export const NO_LIST_FALLBACK =
	'The list of n8n PRs is not available for this run. Compare the release notes of n8n.';

/**
 * Returns a function that runs git in `cwd` and returns the trimmed stdout.
 *
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {(args: string[]) => string}
 */
export const createGit =
	({ cwd, env } = {}) =>
	(args) =>
		execFileSync('git', args, {
			cwd,
			env,
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
		}).trim();

const runGit = createGit();

/**
 * Returns the SHA of the tagged commit that sets the CLI to `version`, or null.
 *
 * @param {string} version
 * @param {(args: string[]) => string} [git]
 */
export function findReleaseCommit(version, git = runGit) {
	if (!VERSION.test(version)) throw new Error(`Not a version: ${JSON.stringify(version)}`);

	const pattern = `"version": "${version.replaceAll('.', '\\.')}"`;
	const shas = git(['log', '--tags', '--format=%H', '-G', pattern, '--', PACKAGE_JSON])
		.split('\n')
		.filter(Boolean);

	// `-G` also matches the next release, which removes the line. Keep the
	// commit where the file has the version.
	for (const sha of shas) {
		const pkg = JSON.parse(git(['show', `${sha}:${PACKAGE_JSON}`]));
		if (pkg.version === version) return sha;
	}
	return null;
}

/**
 * Parses `git log --format=%H%x09%s` output. Drops the release commits.
 *
 * @param {string} log
 * @returns {{ sha: string, subject: string, pr: number | null }[]}
 */
export function parseCommits(log) {
	return log
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const tab = line.indexOf('\t');
			const sha = line.slice(0, tab);
			const subject = line.slice(tab + 1);
			const match = subject.match(PR_REF);
			return { sha, subject, pr: match ? Number(match[1]) : null };
		})
		.filter(({ subject }) => !RELEASE_COMMIT.test(subject));
}

/**
 * Renders the commits as markdown for the PR body on n8n-nodes-starter.
 *
 * @param {{ sha: string, subject: string, pr: number | null }[]} commits newest first
 * @returns {string}
 */
export function formatPrList(commits) {
	return commits
		.map(({ sha, subject, pr }) => {
			// Code spans stop mentions and markdown in the subject. A backtick in the
			// subject would end the span early.
			const title = subject.replace(PR_REF, '').trim().replaceAll('`', "'");
			const ref = pr === null ? `${REPO}@${sha}` : `${REPO}#${pr}`;
			return `- \`${title}\` ${ref}`;
		})
		.join('\n');
}

/** @param {string} from */
export const sectionHeading = (from) =>
	`### n8n PRs that changed \`@n8n/node-cli\` since \`${from}\``;

/**
 * Returns the PR body section, or an empty string when no PR changed the CLI.
 *
 * @param {{ from: string, to: string, git?: (args: string[]) => string }} options
 * @returns {string} markdown
 */
export function listNodeCliPrs({ from, to, git = runGit }) {
	const fromSha = findReleaseCommit(from, git);
	const toSha = findReleaseCommit(to, git);
	if (!fromSha || !toSha) {
		throw new Error(`No release commit for @n8n/node-cli@${fromSha ? to : from}`);
	}

	// When `from` is on an older release branch, the range also has the master
	// commits that were backported to that branch. That is acceptable for a list
	// that a reviewer reads.
	const log = git(['log', '--format=%H%x09%s', `${fromSha}..${toSha}`, '--', NODE_CLI_DIR]);
	const commits = parseCommits(log);
	// A release that only bumps dependencies has no CLI commits. Leave the
	// section out of the PR body.
	if (commits.length === 0) return '';
	return `${sectionHeading(from)}\n\n${formatPrList(commits)}`;
}

/**
 * Writes a multiline value to `GITHUB_OUTPUT` with a random delimiter, so a
 * commit subject can never end the value early.
 *
 * @param {string} name
 * @param {string} value
 */
function writeOutput(name, value) {
	const file = process.env.GITHUB_OUTPUT;
	if (!file) {
		console.log(value);
		return;
	}
	const delimiter = `EOF_${randomUUID()}`;
	fs.appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

export function main(argv = process.argv.slice(2)) {
	const { values } = parseArgs({
		args: argv,
		options: { from: { type: 'string' }, to: { type: 'string' } },
		strict: true,
	});

	// The list is extra context for the reviewer. A failure here must not stop
	// the refresh, so it becomes a warning and a fallback text.
	let markdown;
	try {
		if (!values.from || !values.to) throw new Error('--from and --to are required');
		markdown = listNodeCliPrs({ from: values.from, to: values.to });
	} catch (error) {
		console.log(`::warning::${error instanceof Error ? error.message : String(error)}`);
		markdown = `${sectionHeading(values.from || 'unknown')}\n\n${NO_LIST_FALLBACK}`;
	}
	writeOutput('prs', markdown);
}

// Only run when executed directly, not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	main();
}
