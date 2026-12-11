import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { ClientOAuth2 } from '@/client-oauth2';

const PROXY_ENV_VARS = [
	'HTTP_PROXY',
	'http_proxy',
	'HTTPS_PROXY',
	'https_proxy',
	'NO_PROXY',
	'no_proxy',
	'ALL_PROXY',
	'all_proxy',
] as const;

const listen = async (server: Server) =>
	await new Promise<number>((resolve) => {
		server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
	});

const close = async (server: Server) =>
	await new Promise<void>((resolve) => server.close(() => resolve()));

const refreshVia = async (accessTokenUri: string) =>
	await new ClientOAuth2({
		clientId: 'client-id',
		clientSecret: 'client-secret',
		accessTokenUri,
		authentication: 'header',
	})
		.createToken({ access_token: 'expired', refresh_token: 'refresh-1' })
		.refresh();

describe('token refresh proxy routing', () => {
	let savedProxyEnv: Record<string, string | undefined>;
	const servers: Server[] = [];

	beforeEach(() => {
		savedProxyEnv = {};
		for (const key of PROXY_ENV_VARS) {
			savedProxyEnv[key] = process.env[key];
			delete process.env[key];
		}
	});

	afterEach(async () => {
		for (const key of PROXY_ENV_VARS) {
			if (savedProxyEnv[key] === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = savedProxyEnv[key];
			}
		}
		await Promise.all(servers.splice(0).map(close));
	});

	it('should route an http token refresh through HTTP_PROXY', async () => {
		const seen: Array<{ url?: string; host?: string }> = [];
		const proxy = createServer((req, res) => {
			seen.push({ url: req.url, host: req.headers.host });
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ access_token: 'proxied-access', refresh_token: 'refresh-2' }));
		});
		servers.push(proxy);
		process.env.HTTP_PROXY = `http://127.0.0.1:${await listen(proxy)}`;

		const refreshed = await refreshVia('http://token.host.invalid/oauth/token');

		expect(refreshed.accessToken).toBe('proxied-access');
		expect(seen).toEqual([
			{ url: 'http://token.host.invalid/oauth/token', host: 'token.host.invalid' },
		]);
	});

	it('should send an https token refresh to HTTPS_PROXY as a CONNECT to the token host', async () => {
		const connects: string[] = [];
		const proxy = createServer();
		proxy.on('connect', (req, socket) => {
			connects.push(req.url ?? '');
			socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
		});
		servers.push(proxy);
		process.env.HTTPS_PROXY = `http://127.0.0.1:${await listen(proxy)}`;

		await expect(refreshVia('https://token.host.invalid/oauth/token')).rejects.toThrow();

		expect(connects).toEqual(['token.host.invalid:443']);
	});

	it('should send a token refresh through the proxy option, with no proxy environment', async () => {
		const connects: string[] = [];
		const proxy = createServer();
		proxy.on('connect', (req, socket) => {
			connects.push(req.url ?? '');
			socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
		});
		servers.push(proxy);
		const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;

		await expect(
			new ClientOAuth2({
				clientId: 'client-id',
				clientSecret: 'client-secret',
				accessTokenUri: 'https://token.host.invalid/oauth/token',
				authentication: 'header',
				proxy: proxyUrl,
			})
				.createToken({ access_token: 'expired', refresh_token: 'refresh-1' })
				.refresh(),
		).rejects.toThrow();

		expect(connects).toEqual(['token.host.invalid:443']);
	});

	it('should connect directly when NO_PROXY excludes the token host', async () => {
		const proxiedRequests: string[] = [];
		const proxy = createServer((req, res) => {
			proxiedRequests.push(req.url ?? '');
			res.end();
		});
		servers.push(proxy);

		const tokenServer = createServer((_req, res) => {
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ access_token: 'direct-access' }));
		});
		servers.push(tokenServer);

		process.env.HTTP_PROXY = `http://127.0.0.1:${await listen(proxy)}`;
		process.env.NO_PROXY = '127.0.0.1';

		const refreshed = await refreshVia(`http://127.0.0.1:${await listen(tokenServer)}/oauth/token`);

		expect(refreshed.accessToken).toBe('direct-access');
		expect(proxiedRequests).toEqual([]);
	});

	it('should route through HTTP_PROXY when a NO_PROXY token endpoint redirects to a proxied http target', async () => {
		const seen: Array<{ url?: string; host?: string }> = [];
		const proxy = createServer((req, res) => {
			seen.push({ url: req.url, host: req.headers.host });
			res.setHeader('Content-Type', 'application/json');
			res.end(
				JSON.stringify({ access_token: 'redirected-proxied-access', refresh_token: 'refresh-2' }),
			);
		});
		servers.push(proxy);

		const directServer = createServer((_req, res) => {
			res.writeHead(307, { Location: 'http://token.host.invalid/oauth/token' });
			res.end();
		});
		servers.push(directServer);

		process.env.HTTP_PROXY = `http://127.0.0.1:${await listen(proxy)}`;
		process.env.NO_PROXY = '127.0.0.1';

		const refreshed = await refreshVia(
			`http://127.0.0.1:${await listen(directServer)}/oauth/token`,
		);

		expect(refreshed.accessToken).toBe('redirected-proxied-access');
		expect(seen).toEqual([
			{ url: 'http://token.host.invalid/oauth/token', host: 'token.host.invalid' },
		]);
	});

	it('should route through HTTPS_PROXY when a NO_PROXY token endpoint redirects to a proxied https target', async () => {
		const connects: string[] = [];
		const proxy = createServer();
		proxy.on('connect', (req, socket) => {
			connects.push(req.url ?? '');
			socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
		});
		servers.push(proxy);

		const directServer = createServer((_req, res) => {
			res.writeHead(307, { Location: 'https://token.host.invalid/oauth/token' });
			res.end();
		});
		servers.push(directServer);

		process.env.HTTPS_PROXY = `http://127.0.0.1:${await listen(proxy)}`;
		process.env.NO_PROXY = '127.0.0.1';

		await expect(
			refreshVia(`http://127.0.0.1:${await listen(directServer)}/oauth/token`),
		).rejects.toThrow();

		expect(connects).toEqual(['token.host.invalid:443']);
	});

	it('should connect directly when a proxied token endpoint redirects to a NO_PROXY target', async () => {
		const proxiedRequests: string[] = [];
		let directHits = 0;

		const directServer = createServer((_req, res) => {
			directHits++;
			res.setHeader('Content-Type', 'application/json');
			res.end(JSON.stringify({ access_token: 'redirected-direct-access' }));
		});
		servers.push(directServer);
		const directPort = await listen(directServer);

		const proxy = createServer((req, res) => {
			proxiedRequests.push(req.url ?? '');
			if (req.url === 'http://token.host.invalid/oauth/token') {
				res.writeHead(307, { Location: `http://127.0.0.1:${directPort}/oauth/token` });
				res.end();
				return;
			}
			res.writeHead(500);
			res.end('unexpected proxied redirect');
		});
		servers.push(proxy);

		process.env.HTTP_PROXY = `http://127.0.0.1:${await listen(proxy)}`;
		process.env.NO_PROXY = '127.0.0.1';

		const refreshed = await refreshVia('http://token.host.invalid/oauth/token');

		expect(refreshed.accessToken).toBe('redirected-direct-access');
		expect(directHits).toBe(1);
		expect(proxiedRequests).toEqual(['http://token.host.invalid/oauth/token']);
	});
});
