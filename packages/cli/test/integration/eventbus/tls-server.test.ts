import * as fs from 'fs';
import * as path from 'path';
import * as tls from 'tls';

import { TlsSyslogServer } from './tls-server';

describe('TlsSyslogServer', () => {
	const ca = fs.readFileSync(path.join(__dirname, 'support', 'certificate.pem'), 'utf8');

	test('stop() waits for tls.Server.close() to complete before resolving', async () => {
		const tlsServer = new TlsSyslogServer();
		await tlsServer.start();

		const internalServer = (tlsServer as unknown as { server: tls.Server }).server;
		let closeEventFired = false;
		internalServer.once('close', () => {
			closeEventFired = true;
		});

		const originalClose = internalServer.close.bind(internalServer);
		let closeCallbackInvoked = false;
		vi.spyOn(internalServer, 'close').mockImplementation((callback?: (err?: Error) => void) => {
			return originalClose((err) => {
				setTimeout(() => {
					closeCallbackInvoked = true;
					callback?.(err);
				}, 25);
			});
		});

		await tlsServer.stop();

		expect(closeCallbackInvoked).toBe(true);
		expect(closeEventFired).toBe(true);
		expect(internalServer.listening).toBe(false);
	});

	test('stop() destroys active client sockets so server.close() does not hang', async () => {
		const tlsServer = new TlsSyslogServer();
		const port = await tlsServer.start();

		const client = await new Promise<tls.TLSSocket>((resolve, reject) => {
			const socket = tls.connect({ port, host: 'localhost', ca }, () => {
				resolve(socket);
			});
			socket.once('error', reject);
		});

		const clientClosed = new Promise<void>((resolve) => {
			client.once('close', () => resolve());
		});

		await tlsServer.stop();
		await clientClosed;

		expect(client.destroyed).toBe(true);
	});

	test('stop() resolves cleanly when called before start() or called twice', async () => {
		const tlsServer = new TlsSyslogServer();

		await expect(tlsServer.stop()).resolves.toBeUndefined();

		await tlsServer.start();
		await expect(tlsServer.stop()).resolves.toBeUndefined();
		await expect(tlsServer.stop()).resolves.toBeUndefined();
	});
});
