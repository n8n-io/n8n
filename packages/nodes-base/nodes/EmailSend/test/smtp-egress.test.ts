import { lookup } from 'node:dns';
import { readFileSync } from 'node:fs';
import { createServer, isIP, type AddressInfo, type LookupFunction, type Socket } from 'node:net';
import { join } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { mock } from 'vitest-mock-extended';
import type {
	ICredentialDataDecryptedObject,
	ICredentialTestFunctions,
	IDataObject,
	IExecuteFunctions,
	INodeCredentialTestResult,
	NodeEgressFilter,
} from 'n8n-workflow';

import { EmailSendV1 } from '../v1/EmailSendV1.node';
import { execute as sendV2 } from '../v2/send.operation';
import { smtpConnectionTest } from '../v2/utils';

const BLOCKED = 'Blocked by egress policy';

const loopbackTls = {
	key: readFileSync(join(__dirname, 'fixtures', 'loopback-test-key.pem')),
	cert: readFileSync(join(__dirname, 'fixtures', 'loopback-test-cert.pem')),
};

type TestServer = { port: number; connections: number; close: () => Promise<void> };

function answerSmtp(socket: Socket): void {
	let buffered = '';
	let inData = false;
	socket.write('220 ready\r\n');
	socket.on('data', (chunk) => {
		const lines = (buffered + chunk.toString()).split('\r\n');
		buffered = lines.pop() ?? '';
		for (const line of lines) {
			if (inData) {
				inData = line !== '.';
				if (!inData) socket.write('250 queued\r\n');
			} else if (line.startsWith('DATA')) {
				inData = true;
				socket.write('354 go\r\n');
			} else if (line.startsWith('QUIT')) {
				socket.end('221 bye\r\n');
			} else {
				socket.write('250 ok\r\n');
			}
		}
	});
}

async function startServer(
	onConnection: (socket: Socket) => void = answerSmtp,
	tls = false,
): Promise<TestServer> {
	const listener = (socket: Socket): void => {
		testServer.connections++;
		onConnection(socket);
	};
	const server = tls ? createTlsServer(loopbackTls, listener) : createServer(listener);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const testServer: TestServer = {
		port: (server.address() as AddressInfo).port,
		connections: 0,
		close: async () => await new Promise<void>((resolve) => server.close(() => resolve())),
	};
	return testServer;
}

function egressFilter(secureLookup: LookupFunction, blockIpLiterals = false): NodeEgressFilter {
	return mock<NodeEgressFilter>({
		createSecureLookup: () => secureLookup,
		validateConnectionHost: (host) =>
			blockIpLiterals && isIP(host)
				? { ok: false, error: new Error(BLOCKED) }
				: { ok: true, result: undefined },
	});
}

const allowAll = egressFilter(lookup);
const blockAll = egressFilter(
	(_hostname, options, callback) => callback(new Error(BLOCKED), options.all ? [] : '', undefined),
	true,
);

function smtpCredentials(
	host: string,
	port: number,
	secure = false,
): ICredentialDataDecryptedObject {
	return { host, port, secure, disableStartTls: false, user: '', password: '' };
}

async function testCredential(
	filter: NodeEgressFilter,
	data: ICredentialDataDecryptedObject,
): Promise<INodeCredentialTestResult> {
	const context = mock<ICredentialTestFunctions>({
		helpers: { getSecureEgressFilter: () => filter },
	});
	return await smtpConnectionTest.call(context, { id: 'smtp', name: 'SMTP', type: 'smtp', data });
}

function executeContext(
	filter: NodeEgressFilter,
	credentials: ICredentialDataDecryptedObject,
	typeVersion: number,
	options: IDataObject = {},
): IExecuteFunctions {
	const parameters: IDataObject = {
		fromEmail: 'from@example.com',
		toEmail: 'to@example.com',
		subject: 'Subject',
		emailFormat: 'text',
		text: 'Body',
		options,
	};
	return mock<IExecuteFunctions>({
		getInputData: () => [{ json: {} }],
		getNode: () => mock({ typeVersion }),
		getCredentials: (async () => credentials) as unknown as IExecuteFunctions['getCredentials'],
		getNodeParameter: ((name: string) => parameters[name]) as IExecuteFunctions['getNodeParameter'],
		continueOnFail: () => true,
		helpers: { getSecureEgressFilter: () => filter },
	});
}

describe('SMTP connections and the egress filter', () => {
	let server: TestServer;

	beforeEach(async () => {
		server = await startServer();
	});

	afterEach(async () => {
		await server.close();
	});

	describe('credential test', () => {
		it('connects to an allowed SMTP server', async () => {
			const result = await testCredential(allowAll, smtpCredentials('127.0.0.1', server.port));

			expect(result).toEqual({ status: 'OK', message: 'Connection successful!' });
		});

		it('reports a refused connection as an error', async () => {
			const closed = await startServer();
			await closed.close();

			const result = await testCredential(allowAll, smtpCredentials('127.0.0.1', closed.port));

			expect(result).toMatchObject({
				status: 'Error',
				message: expect.stringContaining('ECONNREFUSED'),
			});
		});

		it('reports every address when all addresses of a host fail to connect', async () => {
			const closed = await startServer();
			await closed.close();
			const twoAddresses = egressFilter((_hostname, _options, callback) =>
				callback(null, [
					{ address: '::1', family: 6 },
					{ address: '127.0.0.1', family: 4 },
				]),
			);

			const result = await testCredential(
				twoAddresses,
				smtpCredentials('smtp.example.com', closed.port),
			);

			expect(result).toMatchObject({
				status: 'Error',
				// The code for `::1` differs on hosts without IPv6
				message: expect.stringMatching(
					new RegExp(
						`^connect \\w+ ::1:${closed.port}.*; connect ECONNREFUSED 127\\.0\\.0\\.1:${closed.port}$`,
					),
				),
			});
		});

		it('reports a server that closes the connection as an error', async () => {
			const closing = await startServer((socket) => socket.destroy());

			const result = await testCredential(allowAll, smtpCredentials('127.0.0.1', closing.port));
			await closing.close();

			expect(result).toMatchObject({
				status: 'Error',
				message: expect.stringContaining('Connection closed'),
			});
		});

		it('rejects a self-signed certificate over implicit TLS', async () => {
			const tlsServer = await startServer(answerSmtp, true);

			const result = await testCredential(
				allowAll,
				smtpCredentials('127.0.0.1', tlsServer.port, true),
			);
			await tlsServer.close();

			expect(result).toMatchObject({
				status: 'Error',
				message: expect.stringMatching(/self[- ]signed certificate/),
			});
		});

		it('refuses a blocked host without connecting', async () => {
			const result = await testCredential(blockAll, smtpCredentials('127.0.0.1', server.port));

			expect(result).toMatchObject({
				status: 'Error',
				message: expect.stringContaining(BLOCKED),
			});
			expect(server.connections).toBe(0);
		});
	});

	describe('send', () => {
		it('v2 sends over implicit TLS when certificate checks are off', async () => {
			const tlsServer = await startServer(answerSmtp, true);
			const credentials = smtpCredentials('127.0.0.1', tlsServer.port, true);
			const context = executeContext(allowAll, credentials, 2.1, { allowUnauthorizedCerts: true });

			const [[item]] = await sendV2.call(context);
			await tlsServer.close();

			expect(item.json.response).toBe('250 queued');
		});

		it('v2 refuses a blocked host without connecting', async () => {
			const context = executeContext(blockAll, smtpCredentials('127.0.0.1', server.port), 2.1);

			const [[item]] = await sendV2.call(context);

			expect(item.json.error).toContain(BLOCKED);
			expect(server.connections).toBe(0);
		});

		it('v1 refuses a blocked host without connecting', async () => {
			const context = executeContext(blockAll, smtpCredentials('127.0.0.1', server.port), 1);

			const [[item]] = await new EmailSendV1(mock()).execute.call(context);

			expect(item.json.error).toContain(BLOCKED);
			expect(server.connections).toBe(0);
		});
	});
});
