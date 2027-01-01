import { createHash } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { connect } from 'node:net';
import * as path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import ConfigSetApiEndpoint from '../commands/config/set-api-endpoint';
import ConfigSetApiKey from '../commands/config/set-api-key';
import ConfigSetUrl from '../commands/config/set-url';
import Login from '../commands/login';
import Logout from '../commands/logout';
import TagList from '../commands/tag/list';
import { N8nClient } from '../client';
import { readConfig, writeConfig, type CliConfig, type OAuthSession } from '../config';
import { SavedOAuthSession } from '../oauth/session';

// The config path is read when the module loads, so the home folder must change before that.
const { home } = vi.hoisted(() => {
	const { mkdtempSync } = process.getBuiltinModule('node:fs');
	const { tmpdir } = process.getBuiltinModule('node:os');
	const { join } = process.getBuiltinModule('node:path');
	const folder = mkdtempSync(join(tmpdir(), 'n8n-cli-oauth-'));
	process.env.HOME = folder;
	process.env.USERPROFILE = folder;
	return { home: folder };
});

const terminal = vi.hoisted(() => ({
	questions: [] as string[],
	/** `null` cancels the question, as Ctrl+C and Ctrl+D do. */
	answer: (_question: string): string | null => '',
	openedUrls: [] as string[],
	onOpen: (_url: string): void | Promise<void> => {},
}));

const lock = vi.hoisted(() => ({ onWait: () => {} }));

vi.mock('node:timers/promises', async (importOriginal) => {
	const original = await importOriginal<typeof import('node:timers/promises')>();
	return {
		...original,
		setTimeout: async (delay: number) => {
			lock.onWait();
			await original.setTimeout(delay);
		},
	};
});

vi.mock('node:readline', () => ({
	createInterface: () => {
		let onClose = () => {};
		return {
			question: (question: string, onAnswer: (answer: string) => void) => {
				terminal.questions.push(question);
				const answer = terminal.answer(question);
				if (answer === null) onClose();
				else onAnswer(answer);
			},
			once: (_event: 'close', listener: () => void) => {
				onClose = listener;
			},
			close: vi.fn(),
		};
	},
}));

vi.mock('node:os', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:os')>()),
	hostname: () => 'work-laptop.local',
}));

vi.mock('../oauth/open-browser', () => ({
	openBrowser: (url: string) => {
		terminal.openedUrls.push(url);
		void terminal.onOpen(url);
	},
}));

const PACKAGE_ROOT = path.resolve(__dirname, '../..');
const CONFIG_FILE = path.join(home, '.n8n-cli/config.json');
const LOCK_FILE = path.join(home, '.n8n-cli/config.lock');
const INSTANCE = 'https://n8n.example.com';
const realFetch = globalThis.fetch;

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});

/** An in-memory n8n instance: discovery, the OAuth endpoints and the public API. */
class FakeInstance {
	requests: Array<{ url: string; params: URLSearchParams; headers: Headers }> = [];
	clients = new Set(['known-client']);
	validAccessTokens = new Set<string>();
	validRefreshTokens = new Set<string>();
	resource = `${INSTANCE}/api/v1`;
	supportsOAuth = true;
	revokeWorks = true;
	codeChallenge = '';
	registration: unknown;
	accessTokenFor = (issued: number) => `access-${issued}`;
	private issued = 0;

	to(suffix: string) {
		return this.requests.filter(({ url }) => url.endsWith(suffix));
	}

	private issueTokens() {
		this.issued++;
		const accessToken = this.accessTokenFor(this.issued);
		this.validAccessTokens.add(accessToken);
		this.validRefreshTokens.add(`refresh-${this.issued}`);
		return json(200, {
			access_token: accessToken,
			refresh_token: `refresh-${this.issued}`,
			expires_in: 3600,
		});
	}

	fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
		const params = init.body instanceof URLSearchParams ? init.body : new URLSearchParams();
		const headers = new Headers(init.headers);
		this.requests.push({ url, params, headers });
		const { pathname } = new URL(url);

		if (pathname.startsWith('/.well-known/')) {
			if (!this.supportsOAuth) {
				return new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } });
			}
			if (pathname === '/.well-known/oauth-protected-resource/api/v1') {
				return json(200, {
					resource: this.resource,
					authorization_servers: ['https://idp.example.com', INSTANCE],
				});
			}
			return json(200, {
				issuer: INSTANCE,
				authorization_endpoint: `${INSTANCE}/mcp-oauth/authorize`,
				token_endpoint: `${INSTANCE}/mcp-oauth/token`,
				registration_endpoint: `${INSTANCE}/mcp-oauth/register`,
				revocation_endpoint: `${INSTANCE}/mcp-oauth/revoke`,
			});
		}

		if (pathname === '/mcp-oauth/register') {
			this.clients.add('new-client');
			this.registration = await new Response(init.body).json();
			return json(201, { client_id: 'new-client' });
		}

		if (pathname.startsWith('/mcp-oauth/')) {
			if (!this.clients.has(params.get('client_id') ?? '')) {
				return json(400, { error: 'invalid_client' });
			}
			if (pathname === '/mcp-oauth/revoke') {
				if (!this.revokeWorks) return json(500, { error: 'server_error' });
				this.validRefreshTokens.delete(params.get('token') ?? '');
				// An access token does not know its sign-in, so n8n deletes all of the client.
				this.validAccessTokens.clear();
				return json(200, {});
			}
			if (params.get('grant_type') === 'refresh_token') {
				// No grace period: a second use of one refresh token fails here.
				if (!this.validRefreshTokens.delete(params.get('refresh_token') ?? '')) {
					return json(400, { error: 'invalid_grant' });
				}
				return this.issueTokens();
			}
			const challenge = createHash('sha256')
				.update(params.get('code_verifier') ?? '')
				.digest('base64url');
			if (params.get('code') !== 'good-code' || challenge !== this.codeChallenge) {
				return json(400, { error: 'invalid_grant' });
			}
			return this.issueTokens();
		}

		const token = headers.get('Authorization')?.replace('Bearer ', '');
		if (headers.get('X-N8N-API-KEY') === 'good-key' || this.validAccessTokens.has(token ?? '')) {
			return json(200, { data: [] });
		}
		return json(401, { message: 'unauthorized' });
	};
}

function session(overrides: Partial<OAuthSession> = {}): OAuthSession {
	return {
		resource: `${INSTANCE}/api/v1`,
		issuer: INSTANCE,
		clientId: 'known-client',
		tokenEndpoint: `${INSTANCE}/mcp-oauth/token`,
		revocationEndpoint: `${INSTANCE}/mcp-oauth/revoke`,
		accessToken: 'old-access',
		refreshToken: 'old-refresh',
		expiresAt: Date.now() + 3_600_000,
		...overrides,
	};
}

/** The redirect that n8n sends to the browser after the user approves access. */
function approvedRedirect(authorizationUrl: string, instance: FakeInstance): URL {
	const request = new URL(authorizationUrl).searchParams;
	instance.codeChallenge = request.get('code_challenge') ?? '';
	const redirect = new URL(request.get('redirect_uri') ?? '');
	redirect.searchParams.set('code', 'good-code');
	redirect.searchParams.set('state', request.get('state') ?? '');
	redirect.searchParams.set('iss', INSTANCE);
	return redirect;
}

describe('browser sign-in', () => {
	const originalEnv = { ...process.env };
	let instance: FakeInstance;
	let output: string;

	const givenConfig = (config: CliConfig) => writeConfig(config);
	const login = async (...args: string[]) =>
		await Login.run([`--url=${INSTANCE}`, ...args], PACKAGE_ROOT);
	const listTags = async (...args: string[]) => await TagList.run(args, PACKAGE_ROOT);

	function setInteractive(isTTY: boolean) {
		Object.defineProperty(process.stdin, 'isTTY', { value: isTTY, configurable: true });
	}

	beforeEach(() => {
		fs.rmSync(path.join(home, '.n8n-cli'), { recursive: true, force: true });
		delete process.env.N8N_URL;
		delete process.env.N8N_API_KEY;
		delete process.env.N8N_PUBLIC_API_ENDPOINT;
		setInteractive(true);

		instance = new FakeInstance();
		vi.stubGlobal('fetch', instance.fetch);

		terminal.questions.length = 0;
		terminal.openedUrls.length = 0;
		terminal.answer = () => '';
		lock.onWait = () => {};
		terminal.onOpen = async (url) => {
			await realFetch(approvedRedirect(url, instance));
		};

		output = '';
		const capture = (chunk: unknown) => {
			output += String(chunk);
			return true;
		};
		vi.spyOn(process.stdout, 'write').mockImplementation(capture);
		vi.spyOn(process.stderr, 'write').mockImplementation(capture);
		vi.spyOn(console, 'log').mockImplementation(capture);
		vi.spyOn(console, 'error').mockImplementation(capture);
	});

	afterEach(() => {
		process.env = { ...originalEnv };
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

	describe('login', () => {
		it('signs in through the browser and uses the token for the next command', async () => {
			givenConfig({ url: 'https://old.example.com', apiKey: 'old-key' });

			await login();
			await listTags();

			const request = new URL(terminal.openedUrls[0]);
			expect(request.searchParams.get('resource')).toBe('https://n8n.example.com/api/v1');
			expect(request.searchParams.get('code_challenge_method')).toBe('S256');
			expect(request.searchParams.has('scope')).toBe(false);
			expect(request.searchParams.get('redirect_uri')).toMatch(
				/^http:\/\/127\.0\.0\.1:\d+\/callback$/,
			);

			const config = readConfig();
			expect(config.url).toBe('https://n8n.example.com');
			expect(config.apiKey).toBeUndefined();
			expect(config.oauth).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1' });
			expect(config.oauthClients).toEqual({ 'https://n8n.example.com': 'new-client' });

			const [tagRequest] = instance.to('/tags');
			expect(tagRequest.headers.get('Authorization')).toBe('Bearer access-1');
			expect(tagRequest.headers.has('X-N8N-API-KEY')).toBe(false);
		});

		it('registers with the computer name, so a user can tell two computers apart', async () => {
			await login();

			expect(instance.registration).toMatchObject({ client_name: 'n8n CLI (work-laptop)' });
		});

		it('keeps the config private when an older file had a wider mode', async () => {
			givenConfig({ url: INSTANCE });
			fs.chmodSync(CONFIG_FILE, 0o644);

			await login();

			expect(fs.statSync(CONFIG_FILE).mode & 0o777).toBe(0o600);
		});

		it('ignores a callback with a different state and still accepts the correct one', async () => {
			let browser: Promise<number[]> | undefined;
			terminal.onOpen = (url) => {
				const redirect = approvedRedirect(url, instance);
				const forged = new URL(redirect);
				forged.searchParams.set('state', 'forged');
				forged.searchParams.set('code', 'forged-code');
				browser = (async () => [
					(await realFetch(forged)).status,
					(await realFetch(redirect)).status,
				])();
			};

			await login();

			expect(await browser).toEqual([400, 200]);
			expect(instance.to('/token').map(({ params }) => params.get('code'))).toEqual(['good-code']);
		});

		it('closes a connection that the browser opened but did not use', async () => {
			let closed: Promise<unknown> | undefined;
			terminal.onOpen = async (url) => {
				const redirect = approvedRedirect(url, instance);
				const unused = connect(Number(redirect.port), redirect.hostname);
				closed = once(unused, 'close');
				await once(unused, 'connect');
				await realFetch(redirect);
			};

			await login();

			// An open connection keeps the CLI process running.
			await closed;
		});

		it('replaces a session of the same client and ends the old one', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({
				url: INSTANCE,
				oauth: session(),
				oauthClients: { [INSTANCE]: 'known-client' },
			});

			await login();

			expect(instance.validRefreshTokens.has('old-refresh')).toBe(false);
			const { accessToken = '', refreshToken = '' } = readConfig().oauth ?? {};
			expect(instance.validAccessTokens.has(accessToken)).toBe(true);
			expect(instance.validRefreshTokens.has(refreshToken)).toBe(true);
		});

		it('keeps the current session when a new sign-in fails', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({ url: INSTANCE, oauth: session() });
			terminal.onOpen = async (url) => {
				const redirect = approvedRedirect(url, instance);
				redirect.searchParams.set('code', 'expired-code');
				await realFetch(redirect);
			};

			await expect(login()).rejects.toThrow('Sign-in failed');

			expect(instance.validRefreshTokens.has('old-refresh')).toBe(true);
			expect(readConfig().oauth?.refreshToken).toBe('old-refresh');
		});

		it('reuses a known client and replaces one that the server deleted', async () => {
			givenConfig({ oauthClients: { [INSTANCE]: 'known-client' } });
			await login();
			expect(instance.to('/register')).toHaveLength(0);

			instance.clients.clear();
			await login();
			expect(instance.to('/register')).toHaveLength(1);
			expect(readConfig().oauth?.clientId).toBe('new-client');
			// The sessions of a deleted client are gone, so there is nothing to warn about.
			expect(output).not.toContain('did not confirm');
		});

		it('refuses an instance that names a different instance as the target of the token', async () => {
			instance.resource = 'https://victim.example.com/api/v1';

			await expect(login()).rejects.toThrow('https://victim.example.com/api/v1');

			expect(terminal.openedUrls).toEqual([]);
			expect(readConfig().oauth).toBeUndefined();
		});

		it('accepts a pasted redirect URL with --no-browser', async () => {
			terminal.answer = () => {
				const url = /https:\/\/n8n\.example\.com\/mcp-oauth\/authorize\S+/.exec(output)?.[0] ?? '';
				return approvedRedirect(url, instance).href;
			};

			await login('--no-browser');

			expect(terminal.openedUrls).toEqual([]);
			expect(readConfig().oauth?.accessToken).toBe('access-1');
		});

		it('rejects a pasted URL from a different sign-in', async () => {
			terminal.answer = () => 'http://127.0.0.1/callback?code=good-code&state=other';

			await expect(login('--no-browser')).rejects.toThrow('does not belong to this sign-in');

			expect(instance.to('/token')).toHaveLength(0);
		});

		it('lets the user choose an API key instead of the browser', async () => {
			terminal.answer = (question) => {
				if (question.startsWith('How do you want to sign in?')) return '2';
				return question.startsWith('API key') ? 'good-key' : '';
			};

			await login();

			expect(terminal.openedUrls).toEqual([]);
			expect(readConfig()).toEqual({ url: 'https://n8n.example.com', apiKey: 'good-key' });
		});

		it('asks again after an answer that is not one of the methods', async () => {
			const answers = ['oauth', '1'];
			terminal.answer = () => answers.shift() ?? '';

			await login();

			expect(terminal.questions).toHaveLength(2);
			expect(readConfig().oauth?.accessToken).toBe('access-1');
		});

		it('does not ask for the method when a flag selects it', async () => {
			terminal.answer = (question) => (question.startsWith('API key') ? 'good-key' : '');

			await login('--api-key');

			expect(terminal.questions).not.toContainEqual(expect.stringContaining('How do you want'));
			expect(readConfig().apiKey).toBe('good-key');
		});

		it('opens the browser without a question in a non-interactive shell', async () => {
			setInteractive(false);

			await login();

			expect(terminal.questions).toEqual([]);
			expect(readConfig().oauth?.accessToken).toBe('access-1');
		});

		it('asks for an API key when the instance has no browser sign-in', async () => {
			instance.supportsOAuth = false;
			terminal.answer = (question) => (question.startsWith('API key') ? 'good-key' : '');

			await login();

			expect(terminal.openedUrls).toEqual([]);
			expect(readConfig()).toEqual({ url: 'https://n8n.example.com', apiKey: 'good-key' });
		});

		it.each([
			{ prompt: 'n8n instance URL', args: [] },
			{ prompt: 'How do you want to sign in?', args: [`--url=${INSTANCE}`] },
			{ prompt: 'API key', args: [`--url=${INSTANCE}`, '--api-key'] },
			{ prompt: 'API endpoint', args: [`--url=${INSTANCE}`, '--api-key'] },
			{ prompt: 'Paste the URL here', args: [`--url=${INSTANCE}`, '--no-browser'] },
		])('stops when the user cancels the question "$prompt"', async ({ prompt, args }) => {
			const saved = { url: INSTANCE, apiKey: 'good-key' };
			givenConfig(saved);
			terminal.answer = (question) => (question.startsWith(prompt) ? null : '');

			await expect(Login.run(args, PACKAGE_ROOT)).rejects.toMatchObject({
				message: 'Login cancelled',
				oclif: { exit: 130 },
			});

			expect(terminal.questions.at(-1)).toContain(prompt);
			expect(terminal.openedUrls).toEqual([]);
			expect(readConfig()).toMatchObject(saved);
			expect(readConfig().oauth).toBeUndefined();
		});

		it('stops with a hint, not a question, in a non-interactive shell', async () => {
			instance.supportsOAuth = false;
			setInteractive(false);

			await expect(login()).rejects.toMatchObject({
				message: expect.stringMatching(/N8N_API_KEY.*--api-key/),
				oclif: { exit: 2 },
			});

			expect(terminal.questions).toEqual([]);
		});
	});

	describe('saved session', () => {
		it('refreshes a token that is about to expire and saves the new tokens', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({ url: INSTANCE, oauth: session({ expiresAt: Date.now() + 30_000 }) });

			await listTags();

			expect(instance.to('/tags')).toHaveLength(1);
			expect(instance.to('/tags')[0].headers.get('Authorization')).toBe('Bearer access-1');
			expect(readConfig().oauth).toMatchObject({
				accessToken: 'access-1',
				refreshToken: 'refresh-1',
				clientId: 'known-client',
			});
			expect(fs.existsSync(LOCK_FILE)).toBe(false);
		});

		it('refreshes and repeats the request when the API rejects the token', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({ url: INSTANCE, oauth: session() });

			await listTags();

			expect(instance.to('/tags').map(({ headers }) => headers.get('Authorization'))).toEqual([
				'Bearer old-access',
				'Bearer access-1',
			]);
		});

		it('refreshes once for parallel commands', async () => {
			instance.validRefreshTokens.add('old-refresh');
			const expired = session({ expiresAt: 0 });
			givenConfig({ url: INSTANCE, oauth: expired });

			// Each command read the config before the first one refreshed the session.
			const commands = Array.from({ length: 5 }, () => new SavedOAuthSession(expired));
			const tokens = await Promise.all(
				commands.map(async (command) => await command.getAccessToken()),
			);

			expect(tokens).toEqual(['access-1', 'access-1', 'access-1', 'access-1', 'access-1']);
			expect(instance.to('/token')).toHaveLength(1);
		});

		it.each([
			{
				command: 'set-url',
				run: async () => await ConfigSetUrl.run(['https://new.example.com'], PACKAGE_ROOT),
				saved: { url: 'https://new.example.com' },
			},
			{
				command: 'set-api-endpoint',
				run: async () => await ConfigSetApiEndpoint.run(['custom-api'], PACKAGE_ROOT),
				saved: { url: 'https://n8n.example.com', apiEndpoint: 'custom-api' },
			},
		])('keeps the new tokens and the change of a parallel config $command', async (testCase) => {
			instance.validRefreshTokens.add('old-refresh');
			const expired = session({ expiresAt: 0 });
			givenConfig({ url: INSTANCE, oauth: expired });
			let answerRefresh = () => {};
			const refreshAnswered = new Promise<void>((resolve) => {
				answerRefresh = resolve;
			});
			vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
				await refreshAnswered;
				return await instance.fetch(url, init);
			});
			const waitsForLock = new Promise<void>((resolve) => {
				lock.onWait = resolve;
			});

			const refresh = new SavedOAuthSession(expired).getAccessToken();
			const change = testCase.run();
			await Promise.race([change, waitsForLock]);
			answerRefresh();
			await Promise.all([refresh, change]);

			expect(readConfig()).toMatchObject({
				...testCase.saved,
				oauth: { accessToken: 'access-1', refreshToken: 'refresh-1' },
			});
		});

		describe('when a new sign-in ends the session of a running command', () => {
			const tokenOf = (userId: string) => (issued: number) =>
				`header.${Buffer.from(JSON.stringify({ sub: userId, jti: issued })).toString('base64url')}.signature`;

			async function createTagAfterLoginAs(userId: string) {
				const running = session({ userId: 'user-a' });
				instance.validRefreshTokens.add('old-refresh');
				givenConfig({
					url: INSTANCE,
					oauth: running,
					oauthClients: { [INSTANCE]: 'known-client' },
				});
				const client = new N8nClient({
					baseUrl: INSTANCE,
					accessTokens: new SavedOAuthSession(running),
				});
				instance.accessTokenFor = tokenOf(userId);
				await login();
				return await client.createTag('release');
			}

			it('stops the command if the user is different', async () => {
				await expect(createTagAfterLoginAs('user-b')).rejects.toMatchObject({
					message: 'You signed in as a different user',
					statusCode: 401,
					hint: 'Run the command again.',
				});

				expect(instance.to('/tags').map(({ headers }) => headers.get('Authorization'))).toEqual([
					'Bearer old-access',
				]);
				expect(readConfig().oauth?.userId).toBe('user-b');
			});

			it('continues the command if the user is the same', async () => {
				await createTagAfterLoginAs('user-a');

				expect(instance.to('/tags')).toHaveLength(2);
			});
		});

		it('takes over the lock of a process that stopped', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({ url: INSTANCE, oauth: session({ expiresAt: 0 }) });
			fs.writeFileSync(LOCK_FILE, 'stopped-process');
			const longAgo = new Date(Date.now() - 60_000);
			fs.utimesSync(LOCK_FILE, longAgo, longAgo);

			await listTags();

			expect(readConfig().oauth?.accessToken).toBe('access-1');
			expect(fs.existsSync(LOCK_FILE)).toBe(false);
		});

		it('asks the user to log in again when the session ended', async () => {
			givenConfig({ url: INSTANCE, oauth: session({ expiresAt: 0 }) });

			await expect(listTags()).rejects.toMatchObject({
				message: expect.stringMatching(/session for https:\/\/n8n\.example\.com has expired/),
				oclif: { exit: 2 },
			});

			expect(readConfig()).toEqual({ url: 'https://n8n.example.com' });
		});

		it('keeps the session when the refresh fails for a temporary reason', async () => {
			givenConfig({ url: INSTANCE, oauth: session({ expiresAt: 0 }) });
			vi.stubGlobal('fetch', async () => json(429, { error: 'too_many_requests' }));

			await expect(listTags()).rejects.toThrow('Could not refresh your session');

			expect(readConfig().oauth?.refreshToken).toBe('old-refresh');
		});

		it('never sends the token to a different instance', async () => {
			givenConfig({ url: INSTANCE, oauth: session() });

			await expect(listTags('--url=https://other.example.com')).rejects.toThrow(
				'You are not logged in to https://other.example.com',
			);

			expect(instance.requests).toEqual([]);
		});

		it.each([
			['the flag', ['--api-key=good-key'], undefined],
			['N8N_API_KEY', [], 'good-key'],
		])('prefers an API key from %s', async (_source, args, envKey) => {
			if (envKey) process.env.N8N_API_KEY = envKey;
			givenConfig({ url: INSTANCE, oauth: session() });

			await listTags(...args);

			const [{ headers }] = instance.to('/tags');
			expect(headers.get('X-N8N-API-KEY')).toBe('good-key');
			expect(headers.has('Authorization')).toBe(false);
		});
	});

	describe('ending a session', () => {
		it('revokes the session on logout and keeps the URL and the client', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({
				url: INSTANCE,
				oauth: session(),
				oauthClients: { [INSTANCE]: 'known-client' },
			});

			await Logout.run([], PACKAGE_ROOT);

			expect(instance.validRefreshTokens.size).toBe(0);
			expect(readConfig()).toEqual({
				url: 'https://n8n.example.com',
				oauthClients: { 'https://n8n.example.com': 'known-client' },
			});
		});

		it('logs out locally and warns when the instance does not confirm', async () => {
			instance.revokeWorks = false;
			givenConfig({ url: INSTANCE, oauth: session() });

			await Logout.run([], PACKAGE_ROOT);

			expect(output).toContain('did not confirm the logout');
			expect(readConfig().oauth).toBeUndefined();
		});

		it('ends the session when the user saves an API key', async () => {
			instance.validRefreshTokens.add('old-refresh');
			givenConfig({ url: INSTANCE, oauth: session() });

			await ConfigSetApiKey.run(['good-key'], PACKAGE_ROOT);

			expect(instance.validRefreshTokens.size).toBe(0);
			expect(readConfig()).toEqual({ url: 'https://n8n.example.com', apiKey: 'good-key' });
			expect(output).not.toContain('did not confirm');
		});

		it.each([
			{
				command: 'config set-api-key',
				run: async () => await ConfigSetApiKey.run(['good-key'], PACKAGE_ROOT),
				saved: { apiKey: 'good-key' },
			},
			{
				command: 'login --api-key',
				run: async () => await login('--api-key'),
				saved: { apiKey: 'good-key' },
			},
			{
				command: 'login',
				run: async () => await login(),
				saved: { oauth: { accessToken: 'access-1' } },
			},
		])('warns when $command cannot end the previous session', async ({ run, saved }) => {
			instance.revokeWorks = false;
			terminal.answer = (question) => (question.startsWith('API key') ? 'good-key' : '');
			givenConfig({ url: INSTANCE, oauth: session() });

			await run();

			expect(output).toContain('did not confirm');
			expect(readConfig()).toMatchObject(saved);
		});
	});
});
