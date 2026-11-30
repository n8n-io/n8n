import type { StartedTestContainer } from 'testcontainers';
import { describe, expect, onTestFinished, test } from 'vitest';

import { createPrivateCa } from '../helpers/tls-certs';
import {
	buildPostgresHbaConf,
	buildPostgresN8nCaPath,
	buildPostgresServerCommand,
	DEFAULT_POSTGRES_TLS_SANS,
	postgres,
	resolvePostgresTlsOptions,
	type PostgresResult,
} from '../services/postgres';
import { assertCompatibleStackTlsOptions } from '../stack';

function fakeContainer(host = '127.0.0.1', mappedPort = 55432): StartedTestContainer {
	return {
		getHost: () => host,
		getMappedPort: () => mappedPort,
	} as unknown as StartedTestContainer;
}

describe('resolvePostgresTlsOptions', () => {
	test('is off by default when unset or false', () => {
		expect(resolvePostgresTlsOptions(undefined)).toBeUndefined();
		expect(resolvePostgresTlsOptions(false)).toBeUndefined();
	});

	test('returns default SANs and requireTls=true when enabled with true', () => {
		expect(resolvePostgresTlsOptions(true)).toEqual({
			subjectAltNames: [...DEFAULT_POSTGRES_TLS_SANS],
			hasExplicitSubjectAltNames: false,
			requireTls: true,
		});
	});

	test('normalizes custom SANs and preserves requireTls=false', () => {
		expect(
			resolvePostgresTlsOptions({
				subjectAltNames: ['postgres', 'db.internal', '127.0.0.1'],
				requireTls: false,
			}),
		).toEqual({
			ca: undefined,
			subjectAltNames: ['DNS:postgres', 'DNS:db.internal', 'IP:127.0.0.1'],
			hasExplicitSubjectAltNames: true,
			requireTls: false,
		});
	});

	test('reuses an existing postgres leaf on a provided CA and rejects conflicting SANs', () => {
		const ca = createPrivateCa({ leaves: { postgres: ['postgres', 'localhost'] } });
		onTestFinished(() => ca.cleanup());

		expect(resolvePostgresTlsOptions({ ca })?.subjectAltNames).toEqual([
			'DNS:postgres',
			'DNS:localhost',
		]);

		expect(
			resolvePostgresTlsOptions({ ca, subjectAltNames: ['localhost', 'postgres'] })
				?.subjectAltNames,
		).toEqual(['DNS:postgres', 'DNS:localhost']);

		expect(() =>
			resolvePostgresTlsOptions({ ca, subjectAltNames: ['postgres', 'other.local'] }),
		).toThrow(/conflicts with requested SANs/);
	});

	test('rejects invalid SANs', () => {
		expect(() => resolvePostgresTlsOptions({ subjectAltNames: [] })).toThrow(
			/At least one Subject Alternative Name/,
		);
		expect(() => resolvePostgresTlsOptions({ subjectAltNames: ['bad host'] })).toThrow(
			/Invalid Subject Alternative Name/,
		);
	});
});

describe('buildPostgresHbaConf and buildPostgresServerCommand', () => {
	test('requires hostssl and rejects non-TLS TCP connections by default', () => {
		const hba = buildPostgresHbaConf(true);
		expect(hba).toContain('local all all trust');
		expect(hba).toContain('hostssl all all all scram-sha-256');
		expect(hba).toContain('hostnossl all all all reject');
	});

	test('allows plain TCP connections when requireTls is false', () => {
		const hba = buildPostgresHbaConf(false);
		expect(hba).toContain('local all all trust');
		expect(hba).toContain('host all all all scram-sha-256');
		expect(hba).not.toContain('hostnossl');
	});

	test('keeps the default server command free of hba_file and appends it when configured', () => {
		const defaultCmd = buildPostgresServerCommand();
		expect(defaultCmd[0]).toBe('postgres');
		expect(defaultCmd.join(' ')).not.toContain('hba_file=');

		const tlsCmd = buildPostgresServerCommand({
			hbaFile: '/tmp/testcontainers-node/postgres/pg_hba.conf',
		});
		expect(tlsCmd.slice(-2)).toEqual([
			'-c',
			'hba_file=/tmp/testcontainers-node/postgres/pg_hba.conf',
		]);
	});
});

describe('postgres.env', () => {
	test('leaves DB_POSTGRESDB_SSL_* unset by default', () => {
		const result: PostgresResult = {
			container: fakeContainer(),
			meta: { database: 'n8n_db', username: 'n8n_user', password: 'test_password' },
		};

		const env = postgres.env?.(result, false);
		expect(env).toEqual({
			DB_TYPE: 'postgresdb',
			DB_POSTGRESDB_HOST: 'postgres',
			DB_POSTGRESDB_PORT: '5432',
			DB_POSTGRESDB_DATABASE: 'n8n_db',
			DB_POSTGRESDB_USER: 'n8n_user',
			DB_POSTGRESDB_PASSWORD: 'test_password',
		});
		expect(Object.keys(env ?? {}).filter((key) => key.includes('SSL'))).toEqual([]);
	});

	test('emits verified DB_POSTGRESDB_SSL_* env vars for internal and external modes when TLS is enabled', () => {
		const n8nCaCertPath = buildPostgresN8nCaPath('---CERT-A---');
		const result: PostgresResult = {
			container: fakeContainer('127.0.0.1', 55432),
			meta: {
				database: 'n8n_db',
				username: 'n8n_user',
				password: 'test_password',
				tls: {
					caCertFile: '/tmp/host-ca/ca.crt',
					caCertPem: '---CERT-A---',
					serverCertFile: '/tmp/host-ca/postgres.crt',
					serverKeyFile: '/tmp/host-ca/postgres.key',
					n8nCaCertPath,
					subjectAltNames: [...DEFAULT_POSTGRES_TLS_SANS],
					requireTls: true,
				},
			},
		};

		expect(postgres.env?.(result, false)).toMatchObject({
			DB_POSTGRESDB_HOST: 'postgres',
			DB_POSTGRESDB_PORT: '5432',
			DB_POSTGRESDB_SSL_ENABLED: 'true',
			DB_POSTGRESDB_SSL_CA_FILE: n8nCaCertPath,
			DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED: 'true',
		});

		expect(postgres.env?.(result, true)).toMatchObject({
			DB_POSTGRESDB_HOST: '127.0.0.1',
			DB_POSTGRESDB_PORT: '55432',
			DB_POSTGRESDB_SSL_ENABLED: 'true',
			DB_POSTGRESDB_SSL_CA_FILE: '/tmp/host-ca/ca.crt',
			DB_POSTGRESDB_SSL_REJECT_UNAUTHORIZED: 'true',
		});

		expect(buildPostgresN8nCaPath('---CERT-A---')).not.toBe(buildPostgresN8nCaPath('---CERT-B---'));
	});
});

describe('assertCompatibleStackTlsOptions (postgres)', () => {
	test('rejects postgresTls when postgres is explicitly disabled', () => {
		expect(() => assertCompatibleStackTlsOptions({ postgres: false, postgresTls: true })).toThrow(
			/Cannot enable postgresTls when postgres is set to false/,
		);
	});

	test('accepts postgresTls with postgres enabled or omitted', () => {
		expect(() =>
			assertCompatibleStackTlsOptions({ postgres: true, postgresTls: true }),
		).not.toThrow();
		expect(() => assertCompatibleStackTlsOptions({ postgresTls: true })).not.toThrow();
		expect(() =>
			assertCompatibleStackTlsOptions({ postgres: false, postgresTls: false }),
		).not.toThrow();
	});
});
