import type { Logger } from '@n8n/backend-common';
import { DatabaseConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import { generateTlsCerts, type TlsCertFiles } from 'n8n-containers/helpers/tls-certs';
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	watch,
	writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TLSSocket, type TlsOptions } from 'node:tls';
import { mock } from 'vitest-mock-extended';

import { PostgresTls } from '../postgres-tls';

vi.mock('node:fs', async (importOriginal) => {
	// eslint-disable-next-line @typescript-eslint/consistent-type-imports
	const actual = await importOriginal<typeof import('node:fs')>();
	return { ...actual, watch: vi.fn() };
});

const LOOPBACK = ['DNS:localhost', 'IP:127.0.0.1'];

/** The environment variables the tests set, by short name. */
const ENV = {
	enabled: 'DB_POSTGRESDB_SSL_ENABLED',
	rejectUnauthorized: 'DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED',
	ca: 'DB_POSTGRESDB_SSL_CA',
	cert: 'DB_POSTGRESDB_SSL_CERT',
	key: 'DB_POSTGRESDB_SSL_KEY',
	caFile: 'DB_POSTGRESDB_SSL_CA_FILE',
	certFile: 'DB_POSTGRESDB_SSL_CERT_FILE',
	keyFile: 'DB_POSTGRESDB_SSL_KEY_FILE',
} as const;

interface PgClient {
	connect(): Promise<void>;
	query(text: string): Promise<unknown>;
	end(): Promise<void>;
}

// The real `pg` that TypeORM loads; `@n8n/db` does not depend on it directly.
const pg = createRequire(require.resolve('@n8n/typeorm'))('pg') as {
	Client: new (config: Record<string, unknown>) => PgClient;
};

const read = (file: string) => readFileSync(file, 'utf8').trim();

describe('PostgresTls', () => {
	let certsDir: string;
	let otherCertsDir: string;
	let certs: TlsCertFiles;
	let otherCaFile: string;
	let mountDir: string;
	let generation = 0;
	let postgresTls: PostgresTls;
	const logger = mock<Logger>();

	beforeAll(async () => {
		certsDir = mkdtempSync(join(tmpdir(), 'postgres-tls-'));
		otherCertsDir = mkdtempSync(join(tmpdir(), 'postgres-tls-other-'));
		certs = generateTlsCerts(certsDir, { server: LOOPBACK, client: LOOPBACK, other: LOOPBACK });
		otherCaFile = generateTlsCerts(otherCertsDir, {}).caFile;

		const { watch: actualWatch } = await vi.importActual<typeof import('node:fs')>('node:fs');
		vi.mocked(watch).mockImplementation(actualWatch);
	});

	afterAll(() => {
		rmSync(certsDir, { recursive: true, force: true });
		rmSync(otherCertsDir, { recursive: true, force: true });
	});

	const caFile = () => join(mountDir, 'ca.crt');
	const certFile = () => join(mountDir, 'tls.crt');
	const keyFile = () => join(mountDir, 'tls.key');

	/**
	 * Updates the files the way the kubelet updates a mounted Secret: it
	 * writes a new timestamped directory, then swaps the `..data` symlink.
	 */
	const publish = (files: { ca: string; cert: string; key: string }) => {
		const dataDir = `..gen_${++generation}`;
		mkdirSync(join(mountDir, dataDir));
		writeFileSync(join(mountDir, dataDir, 'ca.crt'), files.ca);
		writeFileSync(join(mountDir, dataDir, 'tls.crt'), files.cert);
		writeFileSync(join(mountDir, dataDir, 'tls.key'), files.key);
		symlinkSync(dataDir, join(mountDir, '..data_tmp'));
		renameSync(join(mountDir, '..data_tmp'), join(mountDir, '..data'));
	};

	const material = (ca: string, leaf: string) => ({
		ca: readFileSync(ca, 'utf8'),
		cert: readFileSync(certs.leaves[leaf].certFile, 'utf8'),
		key: readFileSync(certs.leaves[leaf].keyFile, 'utf8'),
	});

	/** Sets the environment variables and loads the real config from them, as n8n does at start. */
	const open = (env: Partial<Record<keyof typeof ENV, string | boolean>>) => {
		for (const name of Object.values(ENV)) delete process.env[name];
		for (const [short, value] of Object.entries(env)) {
			process.env[ENV[short as keyof typeof ENV]] = String(value);
		}

		Container.reset();
		postgresTls = new PostgresTls(Container.get(DatabaseConfig), logger);
		postgresTls.debounceMs = 20;
		return postgresTls.ssl;
	};

	const originalEnv = { ...process.env };

	beforeEach(() => {
		vi.clearAllMocks();
		mountDir = mkdtempSync(join(tmpdir(), 'postgres-tls-mount-'));
		publish(material(certs.caFile, 'server'));
		for (const name of ['ca.crt', 'tls.crt', 'tls.key']) {
			symlinkSync(join('..data', name), join(mountDir, name));
		}
	});

	afterEach(() => {
		postgresTls?.close();
		rmSync(mountDir, { recursive: true, force: true });
		process.env = { ...originalEnv };
		Container.reset();
	});

	describe('without files', () => {
		it('returns the enabled flag when no TLS material is set', () => {
			expect(open({})).toBe(false);
			expect(open({ enabled: true })).toBe(true);
			expect(watch).not.toHaveBeenCalled();
		});

		it('returns PEM content unchanged and does not watch', () => {
			const ssl = open({ ca: read(certs.caFile), rejectUnauthorized: false });

			expect(ssl).toEqual({
				ca: read(certs.caFile),
				cert: undefined,
				key: undefined,
				rejectUnauthorized: false,
			});
			expect(watch).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('reads PEM content from a _FILE variable once and does not watch', () => {
			const ssl = open({ caFile: caFile(), certFile: certFile(), keyFile: keyFile() });

			expect(ssl).toMatchObject({
				ca: read(certs.caFile),
				cert: read(certs.leaves.server.certFile),
				key: read(certs.leaves.server.keyFile),
			});
			expect(watch).not.toHaveBeenCalled();
		});

		it('returns the same object on every call', () => {
			const ssl = open({ ca: read(certs.caFile) });

			expect(postgresTls.ssl).toBe(ssl);
		});
	});

	describe('with file paths', () => {
		it('loads the files and watches their directory', () => {
			const ssl = open({ ca: caFile(), cert: certFile(), key: keyFile() });

			expect(ssl).toEqual({
				ca: read(certs.caFile),
				cert: read(certs.leaves.server.certFile),
				key: read(certs.leaves.server.keyFile),
				rejectUnauthorized: true,
			});
			expect(watch).toHaveBeenCalledOnce();
			expect(vi.mocked(watch).mock.calls[0][0]).toBe(mountDir);
		});

		it('reconciles a file change before the watcher is registered', () => {
			const actualWatch = vi.mocked(watch).getMockImplementation()!;
			vi.mocked(watch).mockImplementationOnce((...args) => {
				publish(material(otherCaFile, 'server'));
				return actualWatch(...args);
			});

			const ssl = open({ ca: caFile() }) as TlsOptions;

			expect(ssl.ca).toBe(read(otherCaFile));
		});

		it.each([
			[
				'does not exist',
				() => join(mountDir, 'missing.crt'),
				/DB_POSTGRESDB_SSL_CA: .*missing\.crt: ENOENT/,
			],
			[
				'is empty',
				() => (writeFileSync(join(mountDir, 'empty.crt'), ''), join(mountDir, 'empty.crt')),
				/DB_POSTGRESDB_SSL_CA: .*empty\.crt is empty/,
			],
			[
				'is not PEM',
				() => (writeFileSync(join(mountDir, 'bad.crt'), 'not pem'), join(mountDir, 'bad.crt')),
				/DB_POSTGRESDB_SSL_CA: .*bad\.crt: /,
			],
		])('fails the start when the file %s', (_, path, message) => {
			expect(() => open({ ca: path() })).toThrow(message);
			expect(watch).not.toHaveBeenCalled();
		});

		it('fails the start when the certificate and key files do not match', () => {
			expect(() => open({ cert: certFile(), key: certs.leaves.other.keyFile })).toThrow(
				/DB_POSTGRESDB_SSL_KEY: /,
			);
		});

		it('names the watched certificate path when it does not match an inline key', () => {
			expect(() => open({ cert: certFile(), key: read(certs.leaves.other.keyFile) })).toThrow(
				/DB_POSTGRESDB_SSL_CERT: .*tls\.crt:/,
			);
		});

		it.each([
			['cert', certFile, /DB_POSTGRESDB_SSL_CERT: .*tls\.crt: .*both required/],
			['key', keyFile, /DB_POSTGRESDB_SSL_KEY: .*tls\.key: .*both required/],
		] as const)('fails the start when the %s file has no matching pair', (part, path, message) => {
			expect(() => open({ [part]: path() })).toThrow(message);
			expect(watch).not.toHaveBeenCalled();
		});

		it('updates the shared object in place after a Kubernetes Secret update', async () => {
			const ssl = open({ ca: caFile() }) as TlsOptions;

			publish(material(otherCaFile, 'server'));

			await vi.waitFor(() => expect(ssl.ca).toBe(read(otherCaFile)));
			expect(postgresTls.ssl).toBe(ssl);
			expect(logger.info).toHaveBeenCalledExactlyOnceWith('Reloaded the Postgres TLS files', {
				changed: ['DB_POSTGRESDB_SSL_CA'],
			});
		});

		it('reloads the client certificate and key together', async () => {
			const ssl = open({ cert: certFile(), key: keyFile() }) as TlsOptions;

			publish(material(certs.caFile, 'client'));

			await vi.waitFor(() => expect(ssl.cert).toBe(read(certs.leaves.client.certFile)));
			expect(ssl.key).toBe(read(certs.leaves.client.keyFile));
			expect(ssl.ca).toBeUndefined();
		});

		it('keeps the current CA and logs an error when the new file is not PEM, then applies the next valid one', async () => {
			const ssl = open({ ca: caFile() }) as TlsOptions;

			publish({ ...material(certs.caFile, 'server'), ca: 'half written' });

			await vi.waitFor(() => expect(logger.error).toHaveBeenCalledOnce());
			expect(logger.error.mock.calls[0][0]).toMatch(/keeping the current TLS material/i);
			expect(ssl.ca).toBe(read(certs.caFile));

			publish(material(otherCaFile, 'server'));

			await vi.waitFor(() => expect(ssl.ca).toBe(read(otherCaFile)));
		});

		it('keeps the current certificate and key and logs an error when they do not match', async () => {
			const ssl = open({ cert: certFile(), key: keyFile() }) as TlsOptions;

			publish({
				...material(certs.caFile, 'client'),
				key: readFileSync(certs.leaves.other.keyFile, 'utf8'),
			});

			await vi.waitFor(() => expect(logger.error).toHaveBeenCalledOnce());
			expect(ssl.cert).toBe(read(certs.leaves.server.certFile));
			expect(ssl.key).toBe(read(certs.leaves.server.keyFile));
		});

		it('keeps the current certificate and key and logs an error when the key file is empty', async () => {
			const ssl = open({ cert: certFile(), key: keyFile() }) as TlsOptions;

			publish({ ...material(certs.caFile, 'client'), key: '' });

			await vi.waitFor(() => expect(logger.error).toHaveBeenCalledOnce());
			expect(ssl.cert).toBe(read(certs.leaves.server.certFile));
			expect(ssl.key).toBe(read(certs.leaves.server.keyFile));
		});

		it('neither applies nor logs anything when the files did not change', async () => {
			open({ ca: caFile() });

			writeFileSync(join(mountDir, 'unrelated.txt'), 'x');
			publish(material(certs.caFile, 'server'));

			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(logger.info).not.toHaveBeenCalled();
			expect(logger.error).not.toHaveBeenCalled();
		});

		it('keeps the loaded files and warns when the directory cannot be watched', () => {
			vi.mocked(watch).mockImplementationOnce(() => {
				throw new Error('ENOSPC');
			});

			const ssl = open({ ca: caFile() });

			expect(ssl).toMatchObject({ ca: read(certs.caFile) });
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				expect.stringContaining('Cannot watch the Postgres TLS files'),
				expect.objectContaining({ directories: [mountDir] }),
			);
		});

		it('stops reloading once closed', async () => {
			const ssl = open({ ca: caFile() }) as TlsOptions;

			postgresTls.close();
			publish(material(otherCaFile, 'server'));

			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(ssl.ca).toBe(read(certs.caFile));
		});

		it('applies a change made while closed and reloads again after resume', async () => {
			const ssl = open({ ca: caFile() }) as TlsOptions;

			postgresTls.close();
			publish(material(otherCaFile, 'server'));
			postgresTls.resume();

			expect(ssl.ca).toBe(read(otherCaFile));

			publish(material(certs.caFile, 'server'));
			await vi.waitFor(() => expect(ssl.ca).toBe(read(certs.caFile)));
		});
	});

	describe('with a pg client', () => {
		let server: Server;
		let port: number;
		const sockets = new Set<Socket>();
		/** Common names of the client certificates the server received, one per connection. */
		const clientNames: string[] = [];

		/**
		 * Answers the SSLRequest with `S`, requests an optional client certificate,
		 * then accepts any startup message without a password.
		 */
		beforeEach(async () => {
			const authenticationOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
			const readyForQuery = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
			const commandComplete = Buffer.concat([
				Buffer.from([0x43, 0, 0, 0, 13]),
				Buffer.from('SELECT 1\0'),
			]);
			server = createServer((socket) => {
				sockets.add(socket);
				socket.on('error', () => {});
				socket.once('data', () => {
					socket.write('S');
					const tlsSocket = new TLSSocket(socket, {
						isServer: true,
						cert: readFileSync(certs.leaves.server.certFile),
						key: readFileSync(certs.leaves.server.keyFile),
						ca: readFileSync(certs.caFile),
						requestCert: true,
						rejectUnauthorized: false,
					});
					tlsSocket.on('error', () => {});
					tlsSocket.once('data', () => {
						clientNames.push(String(tlsSocket.getPeerCertificate().subject?.CN));
						tlsSocket.write(Buffer.concat([authenticationOk, readyForQuery]));
						tlsSocket.on('data', (data: Buffer) => {
							if (data[0] === 0x51) {
								tlsSocket.write(Buffer.concat([commandComplete, readyForQuery]));
							}
						});
					});
					tlsSocket.on('end', () => tlsSocket.end());
				});
			});
			await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
			port = (server.address() as AddressInfo).port;
		});

		afterEach(async () => {
			for (const socket of sockets) socket.destroy();
			sockets.clear();
			clientNames.length = 0;
			await new Promise<void>((resolve) => server.close(() => resolve()));
		});

		/** A new client per call, so each call opens a new connection with the same `ssl` object. */
		const connect = async (ssl: TlsOptions | boolean) => {
			const client = new pg.Client({
				host: '127.0.0.1',
				port,
				user: 'n8n',
				database: 'n8n',
				ssl,
				connectionTimeoutMillis: 5_000,
			});
			await client.connect();
			await client.end();
		};

		it('rejects the server with the wrong CA, then accepts it after the CA file is replaced', async () => {
			publish(material(otherCaFile, 'server'));
			const ssl = open({ ca: caFile() });

			await expect(connect(ssl)).rejects.toMatchObject({
				code: expect.stringMatching(/^(CERT_SIGNATURE_FAILURE|SELF_SIGNED_CERT_IN_CHAIN)$/),
			});

			publish(material(certs.caFile, 'server'));
			await vi.waitFor(() => expect(logger.info).toHaveBeenCalledOnce());

			await expect(connect(ssl)).resolves.toBeUndefined();
		});

		it('presents the new client certificate after the certificate and key files are replaced', async () => {
			const ssl = open({ ca: caFile(), cert: certFile(), key: keyFile() });

			await connect(ssl);

			publish(material(certs.caFile, 'other'));
			await vi.waitFor(() => expect(logger.info).toHaveBeenCalledOnce());

			await connect(ssl);
			expect(clientNames).toEqual(['server', 'other']);
		});

		it('keeps an existing connection usable after the CA is replaced', async () => {
			const ssl = open({ ca: caFile() }) as TlsOptions;
			const client = new pg.Client({
				host: '127.0.0.1',
				port,
				user: 'n8n',
				database: 'n8n',
				ssl,
				connectionTimeoutMillis: 5_000,
			});
			try {
				await client.connect();
				publish(material(otherCaFile, 'server'));
				await vi.waitFor(() => expect(ssl.ca).toBe(read(otherCaFile)));
				await expect(client.query('SELECT 1')).resolves.toBeDefined();
			} finally {
				await client.end();
			}
		});
	});
});
