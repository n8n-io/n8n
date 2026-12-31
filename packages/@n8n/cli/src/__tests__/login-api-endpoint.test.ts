import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import ConfigSetApiEndpoint from '../commands/config/set-api-endpoint';
import Login from '../commands/login';
import Logout from '../commands/logout';
import { readConfig, writeConfig, type CliConfig } from '../config';

vi.mock('../config', () => ({
	readConfig: vi.fn(),
	writeConfig: vi.fn(),
}));

vi.mock('../oauth/config-lock', () => ({
	withConfigLock: async (fn: () => Promise<unknown>) => await fn(),
}));

const answers: string[] = [];
const questions: string[] = [];

vi.mock('node:readline', () => ({
	createInterface: () => ({
		question: (question: string, onAnswer: (answer: string) => void) => {
			questions.push(question);
			onAnswer(answers.shift() ?? '');
		},
		once: vi.fn(),
		close: vi.fn(),
	}),
}));

const PACKAGE_ROOT = path.resolve(__dirname, '../..');

describe('login and logout with a public API endpoint', () => {
	const originalEnv = { ...process.env };
	const fetchMock = vi.fn();

	function givenConfig(config: CliConfig) {
		vi.mocked(readConfig).mockReturnValue(config);
	}

	function requestedUrls(): string[] {
		return fetchMock.mock.calls.map(([url]) => String(url));
	}

	beforeEach(() => {
		delete process.env.N8N_PUBLIC_API_ENDPOINT;
		delete process.env.N8N_URL;
		vi.clearAllMocks();
		answers.length = 0;
		questions.length = 0;
		givenConfig({});
		fetchMock.mockReset();
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			statusText: '',
			headers: new Headers([['content-type', 'application/json']]),
			json: vi.fn().mockResolvedValue({ data: [] }),
			text: vi.fn().mockResolvedValue('{"data":[]}'),
		});
		vi.stubGlobal('fetch', fetchMock);
		vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('shows the saved API endpoint in the login prompt and uses it by default', async () => {
		givenConfig({ url: 'https://a.example.com', apiKey: 'old-key', apiEndpoint: 'custom-api' });
		answers.push('', '', '');

		await Login.run(['--api-key'], PACKAGE_ROOT);

		expect(questions).toContain('API endpoint (custom-api): ');
		expect(requestedUrls()[0]).toMatch(/^https:\/\/a\.example\.com\/custom-api\/v1\/users/);
		expect(writeConfig).toHaveBeenCalledWith({
			url: 'https://a.example.com',
			apiKey: 'old-key',
			apiEndpoint: 'custom-api',
		});
	});

	it('lets the user change the saved API endpoint back to the default', async () => {
		givenConfig({ url: 'https://a.example.com', apiKey: 'old-key', apiEndpoint: 'custom-api' });
		answers.push('https://b.example.com', 'new-key', 'api');

		await Login.run(['--api-key'], PACKAGE_ROOT);

		expect(requestedUrls()[0]).toMatch(/^https:\/\/b\.example\.com\/api\/v1\/users/);
		expect(writeConfig).toHaveBeenCalledWith({
			url: 'https://b.example.com',
			apiKey: 'new-key',
			apiEndpoint: undefined,
		});
	});

	it('does not ask for the API endpoint when the flag is given', async () => {
		answers.push('https://b.example.com', 'new-key');

		await Login.run(['--api-key', '--api-endpoint=flag-api'], PACKAGE_ROOT);

		expect(questions).toHaveLength(2);
		expect(requestedUrls()[0]).toMatch(/^https:\/\/b\.example\.com\/flag-api\/v1\/users/);
	});

	it('normalizes slashes on the API endpoint before saving in login', async () => {
		answers.push('https://b.example.com', 'new-key');

		await Login.run(['--api-key', '--api-endpoint=/api/'], PACKAGE_ROOT);

		expect(requestedUrls()[0]).toMatch(/^https:\/\/b\.example\.com\/api\/v1\/users/);
		expect(writeConfig).toHaveBeenCalledWith({
			url: 'https://b.example.com',
			apiKey: 'new-key',
			apiEndpoint: undefined,
		});
	});

	it('normalizes slashes in config set-api-endpoint and clears the default', async () => {
		givenConfig({ url: 'https://a.example.com', apiKey: 'key' });

		await ConfigSetApiEndpoint.run(['/custom-api/'], PACKAGE_ROOT);

		expect(writeConfig).toHaveBeenLastCalledWith({
			url: 'https://a.example.com',
			apiKey: 'key',
			apiEndpoint: 'custom-api',
		});

		givenConfig({ url: 'https://a.example.com', apiKey: 'key', apiEndpoint: 'custom-api' });

		await ConfigSetApiEndpoint.run(['/api/'], PACKAGE_ROOT);

		expect(writeConfig).toHaveBeenLastCalledWith({
			url: 'https://a.example.com',
			apiKey: 'key',
		});
	});

	it('keeps the URL and the API endpoint on logout', async () => {
		givenConfig({ url: 'https://a.example.com', apiKey: 'key', apiEndpoint: 'custom-api' });

		await Logout.run([], PACKAGE_ROOT);

		expect(writeConfig).toHaveBeenCalledWith({
			url: 'https://a.example.com',
			apiEndpoint: 'custom-api',
		});
	});
});
