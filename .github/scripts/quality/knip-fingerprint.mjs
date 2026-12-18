import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { appendStepSummary, getEventFromGithubEventPath, sh } from '../github-helpers.mjs';

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {ReturnType<typeof getEventFromGithubEventPath>} event
 * @param {Record<string, string | undefined>} local
 */
export function knipFingerprint(env, event, local) {
	const queue = env.GITHUB_EVENT_NAME === 'merge_group';
	const pr = event.pull_request;
	const revisions = {
		commit: local.commit,
		tree: local.tree,
		workflow: env.GITHUB_WORKFLOW_SHA,
		head: queue ? event.merge_group?.head_sha : pr?.head?.sha,
	};
	const hashes = {
		lockfile: local.lockfile,
		knipConfig: local.knipConfig,
		manifest: local.manifest,
		workspace: local.workspace,
		turboConfig: local.turboConfig,
	};
	const tools = { node: local.node, pnpm: local.pnpm, knip: local.knip, turbo: local.turbo };
	const repo = pr?.head?.repo;
	const context = {
		os: env.RUNNER_OS,
		arch: env.RUNNER_ARCH,
		runner: env.RUNNER_ENVIRONMENT,
		image: env.ImageOS,
		imageVersion: env.ImageVersion,
		repository: env.GITHUB_REPOSITORY,
		event: env.GITHUB_EVENT_NAME,
		action: event.action,
		...(queue
			? {}
			: {
					headRepository: repo?.full_name,
					fork: typeof repo?.fork === 'boolean' ? String(repo.fork) : undefined,
					authorAssociation: pr?.author_association,
				}),
	};
	const runId = env.GITHUB_RUN_ID;
	const attempt = env.GITHUB_RUN_ATTEMPT;
	/** @type {string[]} */
	const invalid = [];
	/** @param {Record<string, unknown>} fields @param {RegExp} pattern */
	function check(fields, pattern) {
		for (const [name, value] of Object.entries(fields)) {
			if (typeof value !== 'string' || !pattern.test(value)) invalid.push(name);
		}
	}
	check(revisions, /^[a-f0-9]{40}$/);
	check(hashes, /^[a-f0-9]{64}$/);
	check(tools, /^\d+\.\d+\.\d+$/);
	check(context, /^[-\w./]+$/);
	check({ runId, attempt }, /^\d+$/);
	if (!queue && (context.event !== 'pull_request' || !Number.isInteger(pr?.number))) {
		invalid.push('pull_request');
	}
	if (invalid.length) return { eligible: false, comparisonKey: null, invalid };

	// Run identifiers let us join job timings without making each execution unique.
	const inputs = { ...revisions, ...hashes, ...tools, ...context };
	return {
		runId,
		attempt,
		pr: pr?.number,
		inputs,
		eligible: true,
		comparisonKey: hash('sha256', JSON.stringify(inputs)),
	};
}

function collectFingerprint() {
	const event = getEventFromGithubEventPath();
	const [commit, tree] = sh('git', ['rev-parse', 'HEAD', 'HEAD^{tree}']).split('\n');
	/** @param {string} path */
	const digest = (path) => hash('sha256', readFileSync(path));
	/** @param {string} name */
	const version = (name) =>
		JSON.parse(readFileSync(`node_modules/${name}/package.json`, 'utf8')).version;
	return knipFingerprint(process.env, event, {
		commit,
		tree,
		lockfile: digest('pnpm-lock.yaml'),
		knipConfig: digest('knip.ts'),
		manifest: digest('package.json'),
		workspace: digest('pnpm-workspace.yaml'),
		turboConfig: digest('turbo.json'),
		node: process.versions.node,
		pnpm: sh('pnpm', ['--version'], { timeout: 5000 }),
		knip: version('knip'),
		turbo: version('turbo'),
	});
}

if (import.meta.main) {
	let result;
	try {
		result = collectFingerprint();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			`Could not collect the Knip fingerprint: ${message}\n` +
				'Run node .github/scripts/quality/knip-fingerprint.mjs in the same checkout and environment.',
		);
		result = { eligible: false, comparisonKey: null, invalid: [message] };
	}
	appendStepSummary(
		[
			'## Knip execution fingerprint (v1)',
			'',
			'```json',
			JSON.stringify(result, null, 2),
			'```',
		].join('\n'),
	);
}
