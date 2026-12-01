import { describe, expect, onTestFinished, test } from 'vitest';

import { createPrivateCa } from '../helpers/tls-certs';
import {
	buildRedisAclFile,
	buildRedisCliArgs,
	buildRedisContainerName,
	buildRedisN8nCaPath,
	buildRedisServerCommand,
	DEFAULT_REDIS_ACL_PASSWORD,
	DEFAULT_REDIS_ACL_USERNAME,
	DEFAULT_REDIS_TLS_PORT,
	DEFAULT_REDIS_TLS_SANS,
	parseRedisClientList,
	resolveRedisAclOptions,
	resolveRedisTlsOptions,
} from '../services/redis';
import { assertCompatibleStackTlsOptions } from '../stack';

describe('resolveRedisTlsOptions', () => {
	test('is off by default when unset or false', () => {
		expect(resolveRedisTlsOptions(undefined)).toBeUndefined();
		expect(resolveRedisTlsOptions(false)).toBeUndefined();
	});

	test('returns default TLS port and SANs when enabled with true', () => {
		expect(resolveRedisTlsOptions(true)).toEqual({
			subjectAltNames: [...DEFAULT_REDIS_TLS_SANS],
			hasExplicitSubjectAltNames: false,
			port: DEFAULT_REDIS_TLS_PORT,
		});
	});

	test('normalizes custom SANs and port', () => {
		expect(
			resolveRedisTlsOptions({
				port: 6381,
				subjectAltNames: ['redis', 'cache.local', '127.0.0.1'],
			}),
		).toEqual({
			ca: undefined,
			subjectAltNames: ['DNS:redis', 'DNS:cache.local', 'IP:127.0.0.1'],
			hasExplicitSubjectAltNames: true,
			port: 6381,
		});
	});

	test('reuses an existing redis leaf on a provided CA and rejects conflicting SANs', () => {
		const ca = createPrivateCa({ leaves: { redis: ['redis', 'localhost'] } });
		onTestFinished(() => ca.cleanup());

		expect(resolveRedisTlsOptions({ ca })?.subjectAltNames).toEqual(['DNS:redis', 'DNS:localhost']);
		expect(() => resolveRedisTlsOptions({ ca, subjectAltNames: ['redis', 'other.local'] })).toThrow(
			/conflicts with requested SANs/,
		);
	});

	test.each([0, -1, 65536, 1.5, Number.NaN])('rejects invalid TLS port: %s', (port) => {
		expect(() => resolveRedisTlsOptions({ port })).toThrow(/Invalid Redis TLS port/);
	});
});

describe('resolveRedisAclOptions and buildRedisAclFile', () => {
	test('is off by default when unset or false', () => {
		expect(resolveRedisAclOptions(undefined)).toBeUndefined();
		expect(resolveRedisAclOptions(false)).toBeUndefined();
	});

	test('returns defaults when enabled with true or an empty object', () => {
		expect(resolveRedisAclOptions(true)).toEqual({
			username: DEFAULT_REDIS_ACL_USERNAME,
			password: DEFAULT_REDIS_ACL_PASSWORD,
		});
		expect(resolveRedisAclOptions({})).toEqual({
			username: DEFAULT_REDIS_ACL_USERNAME,
			password: DEFAULT_REDIS_ACL_PASSWORD,
		});
	});

	test('accepts custom credentials and builds an ACL file that disables default', () => {
		const acl = resolveRedisAclOptions({ username: 'n8n-queue', password: 's3cr3t!Password' });
		expect(acl).toEqual({ username: 'n8n-queue', password: 's3cr3t!Password' });

		const aclFile = buildRedisAclFile(acl!);
		expect(aclFile).toBe('user default off\nuser n8n-queue on >s3cr3t!Password ~* &* +@all\n');
	});

	test.each(['', 'default', 'bad user', 'user\nname', 'user:name'])(
		'rejects invalid ACL username: %j',
		(username) => {
			expect(() => resolveRedisAclOptions({ username })).toThrow(/Invalid Redis ACL username/);
		},
	);

	test.each(['', 'has space', 'has\nnewline', 'has"quote', "has'quote", 'has\\slash'])(
		'rejects invalid ACL password: %j',
		(password) => {
			expect(() => resolveRedisAclOptions({ password })).toThrow(/Invalid Redis ACL password/);
		},
	);
});

describe('buildRedisServerCommand', () => {
	test('returns bare redis-server when neither TLS nor ACL is configured', () => {
		expect(buildRedisServerCommand()).toEqual(['redis-server']);
	});

	test('disables plaintext port and configures TLS port, cert paths, and server-only TLS auth', () => {
		expect(buildRedisServerCommand({ tls: { port: 6380 } })).toEqual([
			'redis-server',
			'--port',
			'0',
			'--tls-port',
			'6380',
			'--tls-cert-file',
			'/etc/redis/tls/server.crt',
			'--tls-key-file',
			'/etc/redis/tls/server.key',
			'--tls-ca-cert-file',
			'/etc/redis/tls/ca.crt',
			'--tls-auth-clients',
			'no',
		]);
	});

	test('combines TLS and ACL flags when both are enabled', () => {
		expect(
			buildRedisServerCommand({ tls: { port: 6380 }, aclFile: '/etc/redis/users.acl' }),
		).toEqual([
			'redis-server',
			'--port',
			'0',
			'--tls-port',
			'6380',
			'--tls-cert-file',
			'/etc/redis/tls/server.crt',
			'--tls-key-file',
			'/etc/redis/tls/server.key',
			'--tls-ca-cert-file',
			'/etc/redis/tls/ca.crt',
			'--tls-auth-clients',
			'no',
			'--aclfile',
			'/etc/redis/users.acl',
		]);
	});
});

describe('buildRedisCliArgs', () => {
	test('omits TLS and ACL flags for default Redis', () => {
		expect(buildRedisCliArgs({ port: 6379 }, ['PING'])).toEqual(['redis-cli', 'PING']);
	});

	test('adds TLS and ACL flags matching server SANs', () => {
		expect(
			buildRedisCliArgs(
				{
					port: 6380,
					tls: {
						port: 6380,
						caCertFile: '/tmp/ca.crt',
						caCertPem: 'pem',
						serverCertFile: '/tmp/redis.crt',
						serverKeyFile: '/tmp/redis.key',
						n8nCaCertPath: '/tmp/redis-ca.crt',
						containerCaCertPath: '/etc/redis/tls/ca.crt',
						subjectAltNames: ['DNS:redis', 'DNS:localhost', 'IP:127.0.0.1'],
					},
					acl: { username: 'n8n_acl', password: 'secret' },
				},
				['CLIENT', 'LIST'],
			),
		).toEqual([
			'redis-cli',
			'-h',
			'127.0.0.1',
			'-p',
			'6380',
			'--tls',
			'--cacert',
			'/etc/redis/tls/ca.crt',
			'--user',
			'n8n_acl',
			'-a',
			'secret',
			'--no-auth-warning',
			'CLIENT',
			'LIST',
		]);

		expect(
			buildRedisCliArgs(
				{
					port: 6380,
					tls: {
						port: 6380,
						caCertFile: '/tmp/ca.crt',
						caCertPem: 'pem',
						serverCertFile: '/tmp/redis.crt',
						serverKeyFile: '/tmp/redis.key',
						n8nCaCertPath: '/tmp/redis-ca.crt',
						containerCaCertPath: '/etc/redis/tls/ca.crt',
						subjectAltNames: ['DNS:redis'],
					},
				},
				['PING'],
			),
		).toContain('redis');
	});
});

describe('parseRedisClientList', () => {
	test('parses IPv4 and IPv6 CLIENT LIST lines into structured records', () => {
		const raw = [
			'id=3 addr=172.20.0.4:48122 laddr=172.20.0.2:6380 fd=11 name=bull age=12 idle=0 flags=N db=0 cmd=ping user=n8n_acl resp=2',
			'',
			'id=4 addr=[::1]:51234 laddr=[::1]:6380 fd=12 name= age=1 idle=0 flags=N db=0 cmd=client|list user=n8n_acl resp=2',
		].join('\n');

		const clients = parseRedisClientList(raw);
		expect(clients).toHaveLength(2);
		expect(clients[0]).toMatchObject({
			id: '3',
			addr: '172.20.0.4:48122',
			laddr: '172.20.0.2:6380',
			localPort: 6380,
			name: 'bull',
			user: 'n8n_acl',
			cmd: 'ping',
			flags: 'N',
		});
		expect(clients[1]).toMatchObject({
			id: '4',
			laddr: '[::1]:6380',
			localPort: 6380,
			user: 'n8n_acl',
			cmd: 'client|list',
		});
	});
});

describe('buildRedisN8nCaPath and buildRedisContainerName', () => {
	test('derives distinct deterministic mount paths for different CA certificates', () => {
		const pathA = buildRedisN8nCaPath('---REDIS-CA-A---');
		expect(pathA).toBe(buildRedisN8nCaPath('---REDIS-CA-A---\n'));
		expect(pathA).toMatch(/^\/tmp\/redis-ca-[0-9a-f]{12}\.crt$/);
		expect(pathA).not.toBe(buildRedisN8nCaPath('---REDIS-CA-B---'));
	});

	test('uses distinct container name suffixes when TLS or ACL disables container reuse', () => {
		expect(buildRedisContainerName('proj')).toBe('proj-redis');
		expect(buildRedisContainerName('proj', { tls: true })).toBe('proj-redis-tls');
		expect(buildRedisContainerName('proj', { acl: true })).toBe('proj-redis-acl');
		expect(buildRedisContainerName('proj', { tls: true, acl: true })).toBe('proj-redis-tls-acl');
	});
});

describe('assertCompatibleStackTlsOptions (redis)', () => {
	test('rejects standalone redisTls or redisAcl together with redisCluster', () => {
		expect(() =>
			assertCompatibleStackTlsOptions({ services: ['redisCluster'], redisTls: true }),
		).toThrow(/Cannot configure standalone Redis TLS or ACL options/);
		expect(() =>
			assertCompatibleStackTlsOptions({ services: ['redisCluster'], redisAcl: true }),
		).toThrow(/Cannot configure standalone Redis TLS or ACL options/);
	});

	test('rejects redisTls together with keycloak because both configure NODE_EXTRA_CA_CERTS', () => {
		expect(() =>
			assertCompatibleStackTlsOptions({ services: ['keycloak'], redisTls: true }),
		).toThrow(/Cannot enable redisTls together with "keycloak"/);
		expect(() =>
			assertCompatibleStackTlsOptions({ services: ['keycloak'], redisAcl: true }),
		).not.toThrow();
	});

	test('rejects redisTls in external mode while still allowing redisAcl', () => {
		expect(() => assertCompatibleStackTlsOptions({ external: true, redisTls: true })).toThrow(
			/Cannot enable redisTls in external mode/,
		);
		expect(() => assertCompatibleStackTlsOptions({ external: true, redisAcl: true })).not.toThrow();
	});
});
