import { appendFileSync, globSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, matchesGlob, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const WORKSPACES = [
	'packages/*/package.json',
	'packages/@n8n/*/package.json',
	'packages/{frontend,modules,extensions,quality}/**/package.json',
	'scripts/experimental/*/package.json',
];

function readWorkspaces(root = REPO_ROOT) {
	const manifests = globSync(WORKSPACES, {
		cwd: root,
		exclude: [
			'**/node_modules/**',
			'**/dist/**',
			'packages/quality/testing/playwright/fixtures/community-packages/packages/**',
		],
	});
	const directories = new Map();
	for (const manifest of manifests) {
		const path = join(root, manifest);
		if (!lstatSync(path).isFile()) return null;
		const { name } = JSON.parse(readFileSync(path, 'utf8'));
		if (typeof name !== 'string' || !name || /\s/.test(name) || directories.has(name)) return null;
		directories.set(name, dirname(manifest));
	}
	return directories;
}

function summarize({
	cli = true,
	frontend = true,
	nodes = true,
	fullIntegration = false,
	fallback = '',
}) {
	const jobs = [
		{ name: 'Backend', count: 2, keep: true, reason: 'always included' },
		{ name: 'CLI unit', count: 2, keep: cli },
		{
			name: 'CLI integration',
			count: 3,
			keep: cli || fullIntegration,
			reason: fullIntegration ? 'full SQLite suite required' : undefined,
		},
		{ name: 'Frontend', count: 4, keep: frontend },
		{ name: 'Nodes', count: 1, keep: nodes },
	];
	const total = jobs.reduce((sum, job) => sum + job.count, 0);
	const planned = jobs.reduce((sum, job) => sum + (job.keep ? job.count : 0), 0);
	const heading = `### Unit shard plan (advisory only): ${planned}/${total} jobs`;
	if (fallback) return `${heading}\n\nKeep all jobs: ${fallback}.`;

	const rows = jobs.map(({ name, keep, count, reason }) => {
		const why = reason ?? (keep ? 'affected' : 'not affected');
		return `- ${name}: ${keep ? count : 0}/${count} (${why})`;
	});
	return [heading, '', ...rows].join('\n');
}

export function planUnitShards(env = process.env, root = REPO_ROOT) {
	const files = env.CHANGED_FILES?.trim().split(/\r?\n/);
	const affected = new Set(env.AFFECTED_PACKAGES?.trim().split(/\s+/));
	const impact = env.LOCKFILE_IMPACTED_PACKAGES?.trim();
	if (!files?.[0] || !affected.size || affected.has('')) {
		return summarize({ fallback: 'missing change data' });
	}
	const fullIntegration = env.FULL_CLI_INTEGRATION;
	if (fullIntegration !== 'true' && fullIntegration !== 'false') {
		return summarize({ fallback: 'unknown CLI integration mode' });
	}
	if (!impact || impact === 'ALL') return summarize({ fallback: 'unknown lockfile impact' });
	if (
		impact !== 'NONE' &&
		(!files.includes('pnpm-lock.yaml') || impact.split(/\s+/).some((name) => !affected.has(name)))
	) {
		return summarize({ fallback: 'inconsistent lockfile impact' });
	}

	let directories;
	try {
		directories = readWorkspaces(root);
	} catch {
		return summarize({ fallback: 'cannot read workspace manifests' });
	}
	if (
		directories?.get('n8n') !== 'packages/cli' ||
		directories.get('n8n-nodes-base') !== 'packages/nodes-base'
	) {
		return summarize({ fallback: 'incomplete workspace data' });
	}
	if ([...affected].some((name) => !directories.has(name))) {
		return summarize({ fallback: 'unknown package' });
	}
	const frontend = [...directories].filter(([, directory]) =>
		directory.startsWith('packages/frontend/'),
	);
	const modules = [...directories].filter(([, directory]) =>
		matchesGlob(directory, 'packages/modules/*/frontend'),
	);
	if (!frontend.length || !modules.length) {
		return summarize({ fallback: 'missing frontend manifests' });
	}

	const paths = [...affected].map((name) => directories.get(name));
	for (const file of files) {
		if (file === 'pnpm-lock.yaml') continue;
		if (file.split('/').includes('..') || !paths.some((dir) => file.startsWith(`${dir}/`))) {
			return summarize({ fallback: 'change outside the affected packages' });
		}
	}
	return summarize({
		cli: affected.has('n8n'),
		fullIntegration: fullIntegration === 'true',
		frontend: [...frontend, ...modules].some(([name]) => affected.has(name)),
		nodes: affected.has('n8n-nodes-base'),
	});
}

if (process.argv[1] === import.meta.filename) {
	const summary = planUnitShards();
	console.log(summary);
	if (process.env.GITHUB_STEP_SUMMARY) {
		try {
			appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${summary}\n`);
		} catch {
			console.warn('Could not append the unit shard plan to the step summary.');
		}
	}
}
