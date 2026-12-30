import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';

// Use Git trees, not working files. Test shards can have generated files or a
// partial install, and the producer runs before dependencies are installed.
export function runnersKey(cwd) {
	const projects = JSON.parse(
		execFileSync(
			'pnpm',
			['--silent', '--filter', '@n8n/task-runner...', 'list', '--depth', '-1', '--json'],
			{
				cwd,
				encoding: 'utf8',
			},
		),
	);
	if (!projects.some(({ name }) => name === '@n8n/task-runner')) {
		throw new Error('Cannot resolve the task runner workspace');
	}
	const inputs = [
		...projects.map(({ path }) => relative(cwd, path)),
		'packages/@n8n/task-runner-python',
		'docker/images/runners',
		'docker/docker-bake.hcl',
		'.dockerignore',
		'package.json',
		'pnpm-lock.yaml',
		'pnpm-workspace.yaml',
		'patches',
		'turbo.json',
		'tsconfig.configs.json',
		'scripts/build-n8n.mjs',
		'scripts/production-closure.mjs',
		'scripts/dockerize-n8n.mjs',
		'.github/actions/build-n8n-docker',
	];
	const trees = execFileSync('git', ['ls-tree', '-z', 'HEAD', '--', ...inputs], { cwd });
	return createHash('sha256').update(trees).digest('hex');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const variant = process.env.VARIANT === 'coverage' ? 'coverage' : 'standard';
	const key = `n8n-runners-v1-${process.env.RUNNER_ARCH}-${variant}-${runnersKey(process.cwd())}`;
	appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\n`);
}
