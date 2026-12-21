import { relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Reporter, TestCase } from 'vitest/node';

const intake = 'https://devhub.services.n8n.cloud/api/v1/ci/test-failures';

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
		!root ||
		!url ||
		!token
	)
		return;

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
		const body = JSON.stringify({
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
		const signal = AbortSignal.timeout(4000);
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
