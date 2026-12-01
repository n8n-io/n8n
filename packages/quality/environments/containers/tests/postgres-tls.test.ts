import { describe, expect, onTestFinished, test } from 'vitest';

import { createPrivateCa } from '../helpers/tls-certs';
import {
	buildPostgresContainerName,
	buildPostgresHbaConf,
	buildPostgresN8nCaPath,
	buildPostgresServerCommand,
	DEFAULT_POSTGRES_TLS_SANS,
	resolvePostgresTlsOptions,
} from '../services/postgres';
import { assertCompatibleStackTlsOptions } from '../stack';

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

describe('buildPostgresN8nCaPath and buildPostgresContainerName', () => {
	test('derives distinct deterministic mount paths for different CA certificates', () => {
		const pathA = buildPostgresN8nCaPath('---CERT-A---');
		expect(pathA).toBe(buildPostgresN8nCaPath('---CERT-A---\n'));
		expect(pathA).toMatch(/^\/tmp\/postgres-ca-[0-9a-f]{12}\.crt$/);
		expect(pathA).not.toBe(buildPostgresN8nCaPath('---CERT-B---'));
	});

	test('uses a distinct container name suffix when TLS disables container reuse', () => {
		expect(buildPostgresContainerName('proj', false)).toBe('proj-postgres');
		expect(buildPostgresContainerName('proj', true)).toBe('proj-postgres-tls');
	});
});

describe('assertCompatibleStackTlsOptions (postgres)', () => {
	test('rejects postgresTls when postgres is explicitly disabled', () => {
		expect(() => assertCompatibleStackTlsOptions({ postgres: false, postgresTls: true })).toThrow(
			/Cannot enable postgresTls when postgres is set to false/,
		);
	});

	test('rejects postgresExporter and in-process engine when postgresTls requires TLS', () => {
		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: true,
				services: ['postgresExporter'],
			}),
		).toThrow(/Cannot enable "postgresExporter" when postgresTls requires TLS/);

		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: true,
				engine: 'in-process',
			}),
		).toThrow(/Cannot enable engine "in-process" when postgresTls requires TLS/);

		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: true,
				engine: 'in-process',
				env: { N8N_ENGINE_DATABASE_URL: '   ' },
			}),
		).toThrow(/Cannot enable engine "in-process" when postgresTls requires TLS/);

		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: true,
				engine: 'in-process',
				env: {
					N8N_ENGINE_DATABASE_URL:
						'postgres://n8n_user:test_password@postgres:5432/n8n_engine?sslmode=verify-full',
				},
			}),
		).not.toThrow();

		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: { requireTls: false },
				services: ['postgresExporter'],
				engine: 'in-process',
			}),
		).not.toThrow();

		expect(() =>
			assertCompatibleStackTlsOptions({
				postgresTls: true,
				engine: 'container',
			}),
		).not.toThrow();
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
