import type { NodeEgressFilter } from 'n8n-workflow';
import { connect, type Socket } from 'node:net';

export type EgressFilteredSocketOptions = { host: string; port: number; timeoutMs: number };

/** Opens a TCP socket to a host that the egress filter allows, resolved through its secure lookup. */
export async function egressFilteredSocket(
	egressFilter: NodeEgressFilter,
	{ host, port, timeoutMs }: EgressFilteredSocketOptions,
): Promise<Socket> {
	const hostCheck = egressFilter.validateConnectionHost(host);
	return await new Promise<Socket>((resolve, reject) => {
		if (hostCheck.ok) {
			const socket = connect({
				host,
				port,
				lookup: egressFilter.createSecureLookup(),
				autoSelectFamily: true,
			});
			const onTimeout = (): void => {
				socket.destroy(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));
			};
			socket.setTimeout(timeoutMs, onTimeout);
			socket.once('error', reject);
			socket.once('connect', () => {
				socket.setTimeout(0);
				socket.removeListener('timeout', onTimeout);
				socket.removeListener('error', reject);
				resolve(socket);
			});
		} else {
			reject(hostCheck.error);
		}
	});
}
