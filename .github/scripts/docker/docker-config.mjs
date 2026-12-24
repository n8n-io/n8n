#!/usr/bin/env node

import { appendFileSync } from 'node:fs';

function sanitizeBranch(branch) {
	if (!branch) return 'unknown';
	return branch
		.replace(/^refs\/heads\//, '')
		.toLowerCase()
		.replace(/[^a-z0-9._-]/g, '-')
		.replace(/^[.-]/, '')
		.replace(/[.-]$/, '')
		.substring(0, 128);
}

function context(event, branch, version, type) {
	if (version && type) return { version, release_type: type, push_to_docker: true };
	switch (event) {
		case 'schedule':
			return { version: 'nightly', release_type: 'nightly', push_to_docker: true };
		case 'pull_request':
			return {
				version: `pr-${arg('pr') || process.env.GITHUB_PR_NUMBER}`,
				release_type: 'dev',
				push_to_docker: false,
			};
		case 'push':
		case 'workflow_dispatch':
			if (event === 'push' && branch === 'master')
				return { version: 'dev', release_type: 'dev', push_to_docker: true };
			return {
				version: `branch-${sanitizeBranch(branch)}`,
				release_type: 'branch',
				push_to_docker: false,
			};
		case 'workflow_call':
		case 'release':
			if (!version) throw new Error('Version required for release');
			return { version, release_type: type || 'stable', push_to_docker: true };
		default:
			throw new Error(`Unknown event: ${event}`);
	}
}

function arg(name) {
	const index = process.argv.indexOf(`--${name}`);
	const value = index === -1 ? undefined : process.argv[index + 1];
	return value && value !== 'null' ? value : undefined;
}

const event = arg('event') || process.env.GITHUB_EVENT_NAME;
const release = context(
	event,
	arg('branch') || process.env.GITHUB_REF_NAME,
	arg('version'),
	arg('release-type'),
);
const dual =
	release.push_to_docker || (event === 'workflow_dispatch' && arg('include-arm64') === 'true');
const platform = dual ? ['amd64', 'arm64'] : ['amd64'];
const include = platform.map((arch) => ({
	platform: arch,
	runner: arch === 'arm64' ? 'blacksmith-8vcpu-ubuntu-2204-arm' : 'blacksmith-8vcpu-ubuntu-2204',
	docker_platform: `linux/${arch}`,
}));
const plan = {
	...release,
	platforms: include.map((entry) => entry.docker_platform),
	push_to_ghcr: true,
	push_enabled: arg('push-enabled') !== 'false',
	build_matrix: { platform, include },
};
if (process.env.GITHUB_OUTPUT) {
	const lines = Object.entries(plan).map(
		([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`,
	);
	appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
} else console.log(JSON.stringify(plan, null, 2));
