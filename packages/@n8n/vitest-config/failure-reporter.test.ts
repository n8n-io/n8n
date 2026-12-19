import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestCase } from 'vitest/node';

import { failureReporter } from './failure-reporter.js';

const repo = 'https://api.github.com/repos/n8n-io/n8n';
const job = { id: 42, head_sha: 'commit', check_run_url: `${repo}/check-runs/123` };
const env = {
	CI: 'true',
	GITHUB_ACTIONS: 'true',
	GITHUB_EVENT_NAME: 'push',
	GITHUB_REPOSITORY: 'n8n-io/n8n',
	GITHUB_REF: 'refs/heads/master',
	GITHUB_WORKSPACE: '/repo',
	GITHUB_SHA: 'commit',
	GITHUB_RUN_ID: '81',
	GITHUB_RUN_ATTEMPT: '2',
	VITEST_CHECK_RUN_ID: '123',
	ACTIONS_ID_TOKEN_REQUEST_URL: 'https://issuer.test/token?api-version=2',
	ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
	npm_package_name: 'core',
};

function failure(message = 'last attempt', file = '/repo/packages/core/a.test.ts') {
	return {
		ok: () => false,
		module: { moduleId: '/repo/packages/core/a.test.ts' },
		fullName: 'queue > starts',
		result: () => ({
			state: 'failed',
			errors: [{ message: 'first attempt' }, { message, stacks: [{ file, line: 3, column: 4 }] }],
		}),
		diagnostic: () => ({
			startTime: Date.parse('2026-10-14T10:00:30.000Z'),
			duration: 12.8,
			retryCount: 1,
		}),
	} as unknown as TestCase;
}

async function run(test = failure()) {
	const reporter = failureReporter(env);
	await reporter?.onTestCaseResult?.(test);
	await reporter?.onTestRunEnd?.([], [], 'failed');
}

describe('CI failure reports', () => {
	const request = vi.fn<typeof fetch>();
	beforeEach(() => {
		vi.stubGlobal('fetch', request.mockReset());
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sends only the last error with the job ID for this matrix check and attempt', async () => {
		request
			.mockResolvedValueOnce(
				Response.json({
					total_count: 2,
					jobs: [{ ...job, id: 41, check_run_url: `${repo}/check-runs/122` }, job],
				}),
			)
			.mockResolvedValueOnce(Response.json({ value: 'id-token' }))
			.mockResolvedValueOnce(Response.json({ status: 'queued' }));
		await run();
		expect(request).toHaveBeenCalledTimes(3);
		const [lookup, oidc, report] = request.mock.calls;
		expect(String(lookup[0])).toBe(`${repo}/actions/runs/81/attempts/2/jobs?per_page=100`);
		expect(String(oidc[0])).toBe(
			'https://issuer.test/token?api-version=2&audience=devhub-ci-failures',
		);
		expect(new Headers(oidc[1]?.headers).get('authorization')).toBe('Bearer request-token');
		expect(report[0]).toBe('https://devhub.services.n8n.cloud/api/v1/ci/test-failures');
		expect(report[1]?.method).toBe('POST');
		expect(new Headers(report[1]?.headers).get('authorization')).toBe('Bearer id-token');
		expect(JSON.parse(String(report[1]?.body))).toEqual({
			jobId: 42,
			failedAt: '2026-10-14T10:00:30.013Z',
			framework: 'vitest',
			package: 'core',
			file: 'packages/core/a.test.ts',
			fullName: 'queue > starts',
			error: 'last attempt',
			frames: ['at packages/core/a.test.ts:3:4'],
			durationMs: 13,
			retries: 1,
		});
	});

	it('removes credentials before sending diagnostic text or frames', async () => {
		request
			.mockResolvedValueOnce(Response.json({ total_count: 1, jobs: [job] }))
			.mockResolvedValueOnce(Response.json({ value: 'id-token' }));
		await run(failure('Authorization: Bearer private', '/repo/token=private'));
		const payload = JSON.parse(String(request.mock.calls[2][1]?.body));
		expect(payload.error).toBe('[redacted]');
		expect(payload.frames).toEqual(['[redacted]']);
	});

	it('keeps the original result on a rejected upload', async () => {
		request
			.mockResolvedValueOnce(Response.json({ total_count: 1, jobs: [job] }))
			.mockResolvedValueOnce(Response.json({ value: 'id-token' }))
			.mockRejectedValueOnce(new Error('offline'));
		await expect(run()).resolves.toBeUndefined();
		expect(request).toHaveBeenCalledTimes(3);
	});

	it.each([
		{ GITHUB_EVENT_NAME: 'pull_request' },
		{ GITHUB_REPOSITORY: 'fork/n8n' },
		{ GITHUB_REF: 'refs/heads/dev' },
		{ ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' },
		{ VITEST_CHECK_RUN_ID: '' },
		{ CI: '' },
	])('disables the reporter outside a trusted job: %j', (change) => {
		expect(failureReporter({ ...env, ...change })).toBeUndefined();
	});

	it.each([
		{ total_count: 2, jobs: [job, { ...job, id: 43 }] },
		{ total_count: 2, jobs: [job] },
		{ total_count: 1, jobs: [{ ...job, head_sha: 'other' }] },
	])('does not request credentials for uncertain job identity: %j', async (attempt) => {
		request.mockResolvedValueOnce(Response.json(attempt));
		await run();
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('makes no requests for a test that passed after a retry', async () => {
		await run({
			...failure(),
			ok: () => true,
			result: () => ({ state: 'passed', errors: [{ message: 'first attempt' }] }),
		} as unknown as TestCase);
		expect(request).not.toHaveBeenCalled();
	});
});
