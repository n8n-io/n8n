import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Reporter, TestCase } from 'vitest/node';

const repo = 'https://api.github.com/repos/n8n-io/n8n';
const intake = 'https://devhub.services.n8n.cloud/api/v1/ci/test-failures';

type Job = { id: number; check_run_url: string; head_sha: string };

// Each matrix leg has its own check run. Neither its ID nor GITHUB_JOB is the job ID.
async function resolveJob(env: NodeJS.ProcessEnv, signal: AbortSignal) {
	const url = `${repo}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
	const response = await fetch(`${url}/jobs?per_page=100`, { signal, redirect: 'error' });
	if (!response.ok) return;
	const { total_count, jobs }: { total_count: number; jobs: Job[] } = await response.json();
	if (total_count !== jobs.length) return;
	const matches = jobs.filter(
		(job) => job.check_run_url === `${repo}/check-runs/${env.VITEST_CHECK_RUN_ID}`,
	);
	if (matches.length !== 1 || matches[0].head_sha !== env.GITHUB_SHA) return;
	const { id } = matches[0];
	return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

async function getToken(url: string, token: string, signal: AbortSignal) {
	const issuer = new URL(url);
	issuer.searchParams.set('audience', 'devhub-ci-failures');
	const response = await fetch(issuer, {
		headers: { Authorization: `Bearer ${token}` },
		redirect: 'error',
		signal,
	});
	if (!response.ok) return;
	const { value } = await response.json();
	return typeof value === 'string' && value ? value : undefined;
}

// Apply the DevHub credential filter before any text leaves the runner.
const credential =
	/(?:authorization|cookie|token|password|passwd|secret|api[-_ ]?key|\bsig(?:nature)?)['"]?\s*[:=]\s*\S|:\/\/[^\s/]+@|\bBearer\s+\S|gh[pousr]_|github_pat_|xox[baprs]-|lin_api_|\beyJ[\w-]+\.[\w-]+\./i;

function redact(text: string, token: string) {
	const clean = stripVTControlCharacters(text).replace(/\p{C}/gu, ' ').trim();
	return credential.test(clean) || clean.includes(token) ? '[redacted]' : clean;
}

export function failureReporter(env = process.env): Reporter | undefined {
	const {
		ACTIONS_ID_TOKEN_REQUEST_URL: url,
		ACTIONS_ID_TOKEN_REQUEST_TOKEN: token,
		GITHUB_WORKSPACE: root,
	} = env;
	if (
		env.CI !== 'true' ||
		env.GITHUB_ACTIONS !== 'true' ||
		env.GITHUB_REPOSITORY !== 'n8n-io/n8n' ||
		env.GITHUB_EVENT_NAME !== 'push' ||
		env.GITHUB_REF !== 'refs/heads/master' ||
		!env.GITHUB_RUN_ID ||
		!env.GITHUB_RUN_ATTEMPT ||
		!env.GITHUB_SHA ||
		!env.VITEST_CHECK_RUN_ID ||
		!root ||
		!url ||
		!token
	)
		return;

	let job: Promise<number | undefined> | undefined;
	const pending: Array<Promise<void>> = [];

	const send = async (test: TestCase) => {
		const diagnostic = test.diagnostic();
		const errors = test.result().errors;
		const error = errors?.[errors.length - 1];
		const durationMs = Math.round(diagnostic?.duration ?? 0);
		const failedAt = new Date(
			diagnostic ? diagnostic.startTime + durationMs : Date.now(),
		).toISOString();
		const file = relative(root, test.module.moduleId);
		if (
			!file ||
			/[\\:]/.test(file) ||
			!test.fullName.trim() ||
			file.startsWith('../') ||
			file.length > 512 ||
			test.fullName.length > 2048 ||
			redact(file, token) !== file ||
			redact(test.fullName, token) === '[redacted]'
		)
			return;
		const signal = AbortSignal.timeout(4000);
		job ??= resolveJob(env, signal);
		const jobId = await job;
		if (!jobId) return;
		const body = JSON.stringify({
			jobId,
			failedAt,
			framework: 'vitest',
			package: env.npm_package_name,
			file,
			fullName: test.fullName,
			error: redact(error?.message ?? '', token).slice(0, 2048) || 'Test failed',
			frames: (error?.stacks ?? []).slice(0, 8).map(({ file, line, column }) => {
				const frame = `at ${relative(root, file)}:${line}:${column}`;
				return redact(frame, token).slice(0, 512);
			}),
			durationMs,
			retries: diagnostic?.retryCount ?? 0,
		});
		if (Buffer.byteLength(body) > 32 * 1024) return;
		const bearer = await getToken(url, token, signal);
		if (!bearer) return;
		const response = await fetch(intake, {
			method: 'POST',
			body,
			signal,
			redirect: 'error',
			headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
		});
		await response.body?.cancel();
	};

	return {
		onTestCaseResult(test) {
			if (test.ok()) return;
			// Start now, not at run end. GitHub job completion covers any missing reports.
			pending.push(send(test).catch(() => {}));
		},
		async onTestRunEnd() {
			if (pending.length) await Promise.all(pending.splice(0));
		},
	};
}
