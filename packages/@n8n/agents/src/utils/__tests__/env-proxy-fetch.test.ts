import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { EnvHttpProxyAgent } from 'undici';

import { createEnvProxyFetch } from '../env-proxy-fetch';

const PROXY_ENV_VARS = [
	'HTTP_PROXY',
	'http_proxy',
	'HTTPS_PROXY',
	'https_proxy',
	'NO_PROXY',
	'no_proxy',
	'ALL_PROXY',
	'all_proxy',
];

async function listen(server: Server): Promise<string> {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('createEnvProxyFetch', () => {
	let proxy: Server;
	let target: Server;
	let proxyUrl: string;
	let targetUrl: string;
	let tunnelTargets: string[];
	const tunnelSockets = new Set<Socket>();

	beforeEach(async () => {
		for (const name of PROXY_ENV_VARS) vi.stubEnv(name, undefined);
		tunnelTargets = [];
		// A forward proxy that records each CONNECT target and relays the tunnel to it.
		proxy = createServer();
		proxy.on('connect', (req, clientSocket: Socket, head: Buffer) => {
			tunnelTargets.push(req.url ?? '');
			const [host, port] = (req.url ?? '').split(':');
			const upstream = connect(Number(port), host, () => {
				clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
				upstream.write(head);
				upstream.pipe(clientSocket);
				clientSocket.pipe(upstream);
			});
			upstream.on('error', () => clientSocket.destroy());
			clientSocket.on('error', () => upstream.destroy());
			tunnelSockets.add(clientSocket).add(upstream);
		});
		target = createServer((_req, res) => res.end('from-target'));
		proxyUrl = await listen(proxy);
		targetUrl = await listen(target);
	});

	afterEach(async () => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		for (const socket of tunnelSockets) socket.destroy();
		tunnelSockets.clear();
		for (const server of [proxy, target]) {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	});

	it('sends the request through HTTP_PROXY when it is set', async () => {
		vi.stubEnv('HTTP_PROXY', proxyUrl);

		const response = await createEnvProxyFetch()(`${targetUrl}/api.json`);

		expect(await response.text()).toBe('from-target');
		expect(tunnelTargets).toEqual([new URL(targetUrl).host]);
	});

	it('sends the request directly when NO_PROXY matches the host', async () => {
		vi.stubEnv('HTTP_PROXY', proxyUrl);
		vi.stubEnv('NO_PROXY', '127.0.0.1');

		const response = await createEnvProxyFetch()(`${targetUrl}/api.json`);

		expect(await response.text()).toBe('from-target');
		expect(tunnelTargets).toEqual([]);
	});

	it('uses the global fetch without a dispatcher when no proxy is set', async () => {
		const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
		const init = { method: 'GET' };

		await createEnvProxyFetch()('https://models.dev/api.json', init);

		expect(globalFetch).toHaveBeenCalledWith('https://models.dev/api.json', init);
	});

	it.each(['proxy:8080', ' '])(
		'returns a fetch that rejects when HTTPS_PROXY is %j',
		async (value) => {
			vi.stubEnv('HTTPS_PROXY', value);

			let proxyFetch: typeof fetch | undefined;
			expect(() => {
				proxyFetch = createEnvProxyFetch();
			}).not.toThrow();

			await expect(proxyFetch!(`${targetUrl}/api.json`)).rejects.toThrow();
		},
	);

	it('closes the old dispatcher when the proxy settings change and lets its request finish', async () => {
		const close = vi.spyOn(EnvHttpProxyAgent.prototype, 'close');
		let releaseResponse!: () => void;
		const responseHeld = new Promise<void>((resolve) => (releaseResponse = resolve));
		target.removeAllListeners('request');
		target.on('request', (_req, res) => {
			void responseHeld.then(() => res.end('slow-target'));
		});
		let requestReceived!: () => void;
		const requestSeen = new Promise<void>((resolve) => (requestReceived = resolve));
		target.once('request', () => requestReceived());

		vi.stubEnv('HTTP_PROXY', proxyUrl);
		const oldFetch = createEnvProxyFetch();
		const inFlight = oldFetch(`${targetUrl}/api.json`);
		await requestSeen;
		close.mockClear();

		vi.stubEnv('NO_PROXY', 'example.com');
		createEnvProxyFetch();

		// The inner agents share the same close(), and close() calls itself once more with a
		// callback. Count each closed EnvHttpProxyAgent once.
		const closedAgents = new Set(
			close.mock.contexts.filter((agent) => agent instanceof EnvHttpProxyAgent),
		);
		expect(closedAgents.size).toBe(1);
		releaseResponse();
		const response = await inFlight;
		expect(await response.text()).toBe('slow-target');
	});
});
