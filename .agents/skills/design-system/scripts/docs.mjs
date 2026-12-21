#!/usr/bin/env node
/**
 * Gets @n8n/design-system documentation as Markdown.
 * Uses the local source inside the n8n monorepo. Everywhere else it fetches the
 * site at the N8N_DS_DOCS_URL environment variable.
 *
 * Usage: docs.mjs index | design | component <name> | pattern <name> | </path.md>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const DOCS_URL = process.env.N8N_DS_DOCS_URL;
const LOCAL_DOCS = 'packages/frontend/@n8n/design-system-docs';
const USAGE = 'Usage: docs.mjs index | design | component <name> | pattern <name> | </path.md>';

/**
 * Returns the git repo root, or null when not in a repo.
 */
function findRepoRoot() {
	try {
		return execFileSync('git', ['rev-parse', '--show-toplevel'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim();
	} catch {
		return null;
	}
}

/**
 * Converts CLI arguments to a public site path.
 */
function toRemotePath([command, name]) {
	if (command === 'index') return '/index.md';
	if (command === 'design') return '/design.md';
	if (command?.startsWith('/')) return command;
	if ((command === 'component' || command === 'pattern') && name) {
		return `/${command}s/${name}.md`;
	}
	return null;
}

/**
 * Runs the local docs:md command and exits with its status.
 */
function runLocal(localDocs, args) {
	const result = spawnSync('pnpm', ['--silent', '--dir', localDocs, 'run', 'docs:md', ...args], {
		stdio: 'inherit',
	});
	if (result.error) console.error(`Could not run pnpm: ${result.error.message}`);
	process.exit(result.status ?? 1);
}

/**
 * Fetches the page from the public site and prints it.
 */
async function runRemote(args) {
	if (!DOCS_URL) {
		console.error('Set N8N_DS_DOCS_URL to the address of the design system docs site.');
		process.exit(1);
	}
	const path = toRemotePath(args);
	if (!path) {
		console.error(USAGE);
		process.exit(1);
	}
	const response = await fetch(`${DOCS_URL}${path}`);
	if (!response.ok) {
		console.error(`${response.status} ${response.statusText}: ${DOCS_URL}${path}`);
		process.exit(1);
	}
	process.stdout.write(await response.text());
}

const args = process.argv.slice(2);
const root = findRepoRoot();
const localDocs = root ? join(root, LOCAL_DOCS) : null;

if (localDocs && existsSync(localDocs)) {
	runLocal(localDocs, args);
} else {
	await runRemote(args);
}
