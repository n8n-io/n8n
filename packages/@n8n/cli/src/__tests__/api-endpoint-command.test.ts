import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import WorkflowGet from '../commands/workflow/get';

vi.mock('node:fs', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:fs')>();
	return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

const PACKAGE_ROOT = path.resolve(__dirname, '../..');
const CONFIG_FILE_SUFFIX = path.join('.n8n-cli', 'config.json');

const mockedReadFileSync = vi.mocked(fs.readFileSync);

// CONTEXT-699: commands must reach instances that set a custom N8N_PUBLIC_API_ENDPOINT.
describe('public API endpoint in commands', () => {
	const originalEnv = { ...process.env };
	const fetchMock = vi.fn();
	let savedConfig: Record<string, string> | undefined;

	beforeEach(() => {
		delete process.env.N8N_URL;
		delete process.env.N8N_API_KEY;
		delete process.env.N8N_PUBLIC_API_ENDPOINT;
		savedConfig = undefined;

		const actualReadFileSync = mockedReadFileSync.getMockImplementation();
		mockedReadFileSync.mockImplementation(((file: fs.PathOrFileDescriptor, options: unknown) => {
			if (typeof file === 'string' && file.endsWith(CONFIG_FILE_SUFFIX)) {
				if (!savedConfig) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
				return JSON.stringify(savedConfig);
			}
			return actualReadFileSync?.(file, options as BufferEncoding);
		}) as typeof fs.readFileSync);

		fetchMock.mockReset();
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			statusText: '',
			headers: new Headers([['content-type', 'application/json']]),
			json: vi.fn().mockResolvedValue({ id: 'workflow-1' }),
			text: vi.fn().mockResolvedValue('{"id":"workflow-1"}'),
		});
		vi.stubGlobal('fetch', fetchMock);
		vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function requestedUrls(): string[] {
		return fetchMock.mock.calls.map(([url]) => String(url));
	}

	async function runWorkflowGet(...flags: string[]) {
		await WorkflowGet.run(
			['workflow-1', '--url=http://localhost:5678', '--api-key=test-key', '--json', ...flags],
			PACKAGE_ROOT,
		);
	}

	it('uses /api/v1 by default', async () => {
		await runWorkflowGet();

		expect(requestedUrls()).toEqual(['http://localhost:5678/api/v1/workflows/workflow-1']);
	});

	it('uses the --api-endpoint flag', async () => {
		await runWorkflowGet('--api-endpoint=custom-api');

		expect(requestedUrls()).toEqual(['http://localhost:5678/custom-api/v1/workflows/workflow-1']);
	});

	it('uses the N8N_PUBLIC_API_ENDPOINT env var', async () => {
		process.env.N8N_PUBLIC_API_ENDPOINT = 'custom-api';

		await runWorkflowGet();

		expect(requestedUrls()).toEqual(['http://localhost:5678/custom-api/v1/workflows/workflow-1']);
	});

	it('uses the API endpoint from the config file', async () => {
		savedConfig = { apiEndpoint: 'custom-api' };

		await runWorkflowGet();

		expect(requestedUrls()).toEqual(['http://localhost:5678/custom-api/v1/workflows/workflow-1']);
	});

	it('prefers the flag over the env var', async () => {
		process.env.N8N_PUBLIC_API_ENDPOINT = 'env-api';

		await runWorkflowGet('--api-endpoint=flag-api');

		expect(requestedUrls()).toEqual(['http://localhost:5678/flag-api/v1/workflows/workflow-1']);
	});
});
