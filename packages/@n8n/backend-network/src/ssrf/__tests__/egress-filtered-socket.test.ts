import { createResultError, createResultOk } from '@n8n/utils/result';
import type { NodeEgressFilter } from 'n8n-workflow';
import {
	createServer,
	getDefaultAutoSelectFamily,
	setDefaultAutoSelectFamily,
	type AddressInfo,
	type LookupFunction,
	type Server,
} from 'node:net';

import { egressFilteredSocket } from '../egress-filtered-socket';
import { makeDenyingLookup } from './mock-ssrf-bridge';

const BLOCKED = new Error('Blocked by egress policy');

function egressFilter(
	secureLookup: LookupFunction,
	hostCheck: ReturnType<NodeEgressFilter['validateConnectionHost']> = createResultOk(undefined),
): NodeEgressFilter {
	return {
		validateUrl: vi.fn(),
		validateRedirectSync: vi.fn(),
		validateConnectionHost: vi.fn().mockReturnValue(hostCheck),
		createSecureLookup: () => secureLookup,
	};
}

describe('egressFilteredSocket', () => {
	const processAutoSelectFamily = getDefaultAutoSelectFamily();
	let server: Server;
	let port: number;
	let connections: number;

	beforeAll(() => setDefaultAutoSelectFamily(false));
	afterAll(() => setDefaultAutoSelectFamily(processAutoSelectFamily));

	beforeEach(async () => {
		connections = 0;
		server = createServer((socket) => {
			connections++;
			socket.destroy();
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = (server.address() as AddressInfo).port;
	});

	afterEach(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});

	it('falls back to the next resolved address when the first one fails', async () => {
		const ipv6ThenIpv4: LookupFunction = (_hostname, options, onResult) => {
			const addresses = [
				{ address: '::1', family: 6 },
				{ address: '127.0.0.1', family: 4 },
			];
			if (options.all) onResult(null, addresses);
			else onResult(null, addresses[0].address, addresses[0].family);
		};

		const socket = await egressFilteredSocket(egressFilter(ipv6ThenIpv4), {
			host: 'smtp.test',
			port,
			timeoutMs: 5_000,
		});
		const remoteAddress = socket.remoteAddress;
		socket.destroy();

		expect(remoteAddress).toBe('127.0.0.1');
	});

	it('refuses a host the filter blocks without connecting', async () => {
		const filter = egressFilter(makeDenyingLookup(BLOCKED), createResultError(BLOCKED));

		await expect(
			egressFilteredSocket(filter, { host: '127.0.0.1', port, timeoutMs: 5_000 }),
		).rejects.toBe(BLOCKED);
		expect(connections).toBe(0);
	});

	it('refuses a hostname the secure lookup blocks without connecting', async () => {
		const filter = egressFilter(makeDenyingLookup(BLOCKED));

		await expect(
			egressFilteredSocket(filter, { host: 'localhost', port, timeoutMs: 5_000 }),
		).rejects.toBe(BLOCKED);
		expect(connections).toBe(0);
	});

	it('rejects with ETIMEDOUT when the connection does not open in time', async () => {
		const neverResolves: LookupFunction = () => {};

		await expect(
			egressFilteredSocket(egressFilter(neverResolves), {
				host: 'smtp.test',
				port: 25,
				timeoutMs: 50,
			}),
		).rejects.toMatchObject({ code: 'ETIMEDOUT' });
	});
});
