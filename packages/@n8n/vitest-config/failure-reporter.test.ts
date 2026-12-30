import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestCase } from 'vitest/node';

import { failureReporter } from './failure-reporter.js';

const env = {
	CI: 'true',
	GITHUB_ACTIONS: 'true',
	GITHUB_EVENT_NAME: 'push',
	GITHUB_REPOSITORY: 'n8n-io/n8n',
	GITHUB_REF: 'refs/heads/master',
	GITHUB_WORKSPACE: '/repo',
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
		request.mockReset().mockResolvedValueOnce(Response.json({ value: 'id-token' }));
		vi.stubGlobal('fetch', request);
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sends the final failure directly to DevHub without job metadata', async () => {
		request.mockResolvedValueOnce(Response.json({ status: 'queued' }));
		await run();
		expect(request).toHaveBeenCalledTimes(2);
		const [oidc, report] = request.mock.calls;
		expect(String(oidc[0])).toBe(
			'https://issuer.test/token?api-version=2&audience=devhub-ci-failures',
		);
		expect(new Headers(oidc[1]?.headers).get('authorization')).toBe('Bearer request-token');
		expect(report[0]).toBe('https://devhub.services.n8n.cloud/api/v1/ci/test-failures');
		expect(report[1]?.method).toBe('POST');
		expect(new Headers(report[1]?.headers).get('authorization')).toBe('Bearer id-token');
		expect(JSON.parse(String(report[1]?.body))).toEqual({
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
		request.mockResolvedValueOnce(Response.json({ status: 'queued' }));
		await run(failure('Authorization: Bearer private', '/repo/token=private'));
		const payload = JSON.parse(String(request.mock.calls[1][1]?.body));
		expect(payload.error).toBe('[redacted]');
		expect(payload.frames).toEqual(['[redacted]']);
	});

	it('keeps the original result on a rejected upload', async () => {
		request.mockRejectedValueOnce(new Error('offline'));
		await expect(run()).resolves.toBeUndefined();
		expect(request).toHaveBeenCalledTimes(2);
	});

	it.each([
		{ GITHUB_EVENT_NAME: 'pull_request' },
		{ GITHUB_REPOSITORY: 'fork/n8n' },
		{ GITHUB_REF: 'refs/heads/dev' },
		{ ACTIONS_ID_TOKEN_REQUEST_TOKEN: '' },
		{ CI: '' },
	])('disables the reporter outside a trusted job: %j', (change) => {
		expect(failureReporter({ ...env, ...change })).toBeUndefined();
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
