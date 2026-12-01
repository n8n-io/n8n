import { X509Certificate } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

import {
	certFingerprint,
	createPrivateCa,
	createUntrustedCa,
	formatSubjectAltName,
	generateTlsCerts,
	normalizeSubjectAltNames,
	validateCommonName,
	validateLeafName,
} from '../helpers/tls-certs';
import { createEngineTlsFiles, ENGINE_TLS_ENV } from '../services/engine';

describe('formatSubjectAltName and normalizeSubjectAltNames', () => {
	test('formats bare hostnames, IPv4, IPv6, wildcards, and explicit DNS/IP entries', () => {
		expect(formatSubjectAltName('postgres')).toBe('DNS:postgres');
		expect(formatSubjectAltName('redis')).toBe('DNS:redis');
		expect(formatSubjectAltName('n8n')).toBe('DNS:n8n');
		expect(formatSubjectAltName('localhost')).toBe('DNS:localhost');
		expect(formatSubjectAltName('*.internal.example')).toBe('DNS:*.internal.example');
		expect(formatSubjectAltName('my_run-n8n')).toBe('DNS:my_run-n8n');
		expect(formatSubjectAltName('DNS:my_run-n8n-engine')).toBe('DNS:my_run-n8n-engine');
		expect(formatSubjectAltName('_svc.internal')).toBe('DNS:_svc.internal');
		expect(formatSubjectAltName('127.0.0.1')).toBe('IP:127.0.0.1');
		expect(formatSubjectAltName('::1')).toBe('IP:::1');
		expect(formatSubjectAltName('DNS:postgres')).toBe('DNS:postgres');
		expect(formatSubjectAltName('IP:127.0.0.1')).toBe('IP:127.0.0.1');
	});

	test('deduplicates normalized SANs while preserving order', () => {
		expect(
			normalizeSubjectAltNames([
				'postgres',
				'DNS:postgres',
				'localhost',
				'127.0.0.1',
				'IP:127.0.0.1',
			]),
		).toEqual(['DNS:postgres', 'DNS:localhost', 'IP:127.0.0.1']);
	});

	test('rejects an empty SAN list', () => {
		expect(() => normalizeSubjectAltNames([])).toThrow(/At least one Subject Alternative Name/);
	});

	test.each([
		'',
		'   ',
		'postgres,DNS:evil',
		'postgres\nDNS:evil',
		'post gres',
		'DNS:',
		'DNS:-bad',
		'DNS:bad-',
		'DNS:a..b',
		'DNS:a.*.b',
		'IP:',
		'IP:not-an-ip',
		'IP:fe80::1%eth0',
		'fe80::1%eth0',
		'URI:https://example.com',
		'bad:host',
	])('rejects invalid SAN entry: %j', (entry) => {
		expect(() => formatSubjectAltName(entry)).toThrow();
	});
});

describe('validateCommonName and validateLeafName', () => {
	test('accepts safe common names and leaf names', () => {
		expect(validateCommonName('n8n-test-ca')).toBe('n8n-test-ca');
		expect(validateLeafName('postgres')).toBe('postgres');
		expect(validateLeafName('n8n-main.1')).toBe('n8n-main.1');
	});

	test.each([
		'',
		'   ',
		'bad/cn',
		'foo+bar',
		'bad\\cn',
		'bad\ncn',
		'bad\rcn',
		'bad\tcn',
		'bad\0cn',
		'a'.repeat(65),
	])('rejects invalid common name: %j', (cn) => {
		expect(() => validateCommonName(cn)).toThrow(/Invalid TLS certificate common name/);
	});

	test.each(['', 'ca', 'CA', '../escape', 'a/b', 'has space', '.hidden', '-dash'])(
		'rejects invalid leaf name: %j',
		(name) => {
			expect(() => validateLeafName(name)).toThrow(/Invalid TLS leaf name/);
		},
	);
});

describe('createPrivateCa and createUntrustedCa', () => {
	test('generates ephemeral root CA and container hostname leaf certs that verify cryptographically', () => {
		const ca = createPrivateCa({
			leaves: {
				postgres: ['postgres', 'localhost', '127.0.0.1'],
				redis: ['redis', 'localhost', '127.0.0.1'],
				n8n: ['n8n', 'localhost', '::1'],
			},
		});
		onTestFinished(() => ca.cleanup());

		expect(ca.ownsDir).toBe(true);
		expect(existsSync(ca.dir)).toBe(true);
		expect(existsSync(ca.caCertFile)).toBe(true);
		expect(existsSync(ca.caKeyFile)).toBe(true);

		const rootCert = new X509Certificate(ca.caCertPem);
		expect(rootCert.ca).toBe(true);
		expect(rootCert.subject).toContain('CN=n8n-test-ca');

		const pgCert = new X509Certificate(ca.leaves.postgres.certPem);
		expect(pgCert.ca).toBe(false);
		expect(pgCert.checkIssued(rootCert)).toBe(true);
		expect(pgCert.verify(rootCert.publicKey)).toBe(true);
		expect(pgCert.checkHost('postgres')).toBe('postgres');
		expect(pgCert.checkHost('localhost')).toBe('localhost');
		expect(pgCert.checkIP('127.0.0.1')).toBe('127.0.0.1');
		expect(pgCert.checkHost('redis')).toBeUndefined();

		const redisCert = new X509Certificate(ca.leaves.redis.certPem);
		expect(redisCert.checkIssued(rootCert)).toBe(true);
		expect(redisCert.verify(rootCert.publicKey)).toBe(true);
		expect(redisCert.checkHost('redis')).toBe('redis');
		expect(redisCert.serialNumber).not.toBe(pgCert.serialNumber);

		const n8nCert = new X509Certificate(ca.leaves.n8n.certPem);
		expect(n8nCert.checkIssued(rootCert)).toBe(true);
		expect(n8nCert.verify(rootCert.publicKey)).toBe(true);
		expect(n8nCert.checkHost('n8n')).toBe('n8n');
		expect(n8nCert.checkIP('::1')).toBe('::1');
	});

	test('issues additional leaves on demand and rejects duplicate names or post-cleanup issuance', () => {
		const ca = createPrivateCa();
		onTestFinished(() => ca.cleanup());

		const extra = ca.issueLeaf('proxy', ['proxy', '127.0.0.1']);
		expect(ca.leaves.proxy).toBe(extra);
		expect(extra.subjectAltNames).toEqual(['DNS:proxy', 'IP:127.0.0.1']);

		const rootCert = new X509Certificate(ca.caCertPem);
		const extraCert = new X509Certificate(extra.certPem);
		expect(extraCert.verify(rootCert.publicKey)).toBe(true);
		expect(extraCert.checkHost('proxy')).toBe('proxy');

		expect(() => ca.issueLeaf('proxy', ['proxy'])).toThrow(/already exists/);

		ca.cleanup();
		expect(() => ca.issueLeaf('late', ['late'])).toThrow(/cleaned up/);
	});

	test('generates an untrusted CA that fails verification against trusted leaf certificates', () => {
		const trustedCa = createPrivateCa({ leaves: { postgres: ['postgres'] } });
		const untrustedFromMethod = trustedCa.createUntrustedCa();
		const untrustedStandalone = createUntrustedCa();
		onTestFinished(() => {
			trustedCa.cleanup();
			untrustedFromMethod.cleanup();
			untrustedStandalone.cleanup();
		});

		const leafCert = new X509Certificate(trustedCa.leaves.postgres.certPem);
		const untrustedCertA = new X509Certificate(untrustedFromMethod.caCertPem);
		const untrustedCertB = new X509Certificate(untrustedStandalone.caCertPem);

		expect(untrustedCertA.ca).toBe(true);
		expect(untrustedCertA.subject).toContain('CN=n8n-test-untrusted-ca');
		expect(leafCert.verify(untrustedCertA.publicKey)).toBe(false);
		expect(leafCert.checkIssued(untrustedCertA)).toBe(false);
		expect(leafCert.verify(untrustedCertB.publicKey)).toBe(false);
		expect(leafCert.checkIssued(untrustedCertB)).toBe(false);
		expect(certFingerprint(trustedCa.caCertPem)).not.toBe(
			certFingerprint(untrustedFromMethod.caCertPem),
		);
	});

	test('removes ephemeral temp dir on cleanup and is idempotent', () => {
		const ca = createPrivateCa({ leaves: { postgres: ['postgres'] } });
		const { dir, caCertFile } = ca;

		expect(existsSync(dir)).toBe(true);
		expect(existsSync(caCertFile)).toBe(true);

		ca.cleanup();
		expect(existsSync(dir)).toBe(false);
		expect(() => ca.cleanup()).not.toThrow();
	});

	test('removes only generated files when using a caller-owned directory', () => {
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-tls-caller-'));
		const unrelatedFile = join(callerDir, 'keep-me.txt');
		writeFileSync(unrelatedFile, 'do not delete');
		onTestFinished(() => rmSync(callerDir, { recursive: true, force: true }));

		const ca = createPrivateCa({
			dir: callerDir,
			leaves: { redis: ['redis'] },
		});

		expect(ca.ownsDir).toBe(false);
		expect(existsSync(ca.caCertFile)).toBe(true);
		expect(existsSync(ca.leaves.redis.certFile)).toBe(true);

		ca.cleanup();
		expect(existsSync(callerDir)).toBe(true);
		expect(existsSync(unrelatedFile)).toBe(true);
		expect(existsSync(ca.caCertFile)).toBe(false);
		expect(existsSync(ca.caKeyFile)).toBe(false);
		expect(existsSync(ca.leaves.redis.certFile)).toBe(false);
		expect(existsSync(ca.leaves.redis.keyFile)).toBe(false);
	});

	test('preserves pre-existing files and refuses to overwrite colliding output paths in a caller-owned directory', () => {
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-tls-collision-'));
		const existingCaCert = join(callerDir, 'ca.crt');
		const existingLeafKey = join(callerDir, 'postgres.key');
		const existingCsr = join(callerDir, 'ca.csr');
		writeFileSync(existingCaCert, 'original-ca-cert');
		writeFileSync(existingCsr, 'original-csr');
		onTestFinished(() => rmSync(callerDir, { recursive: true, force: true }));

		expect(() => createPrivateCa({ dir: callerDir })).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(readFileSync(existingCaCert, 'utf8')).toBe('original-ca-cert');

		rmSync(existingCaCert, { force: true });
		writeFileSync(existingLeafKey, 'original-leaf-key');

		expect(() => createPrivateCa({ dir: callerDir, leaves: { postgres: ['postgres'] } })).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(readFileSync(existingLeafKey, 'utf8')).toBe('original-leaf-key');
		expect(existsSync(join(callerDir, 'ca.key'))).toBe(false);
		expect(existsSync(join(callerDir, 'ca.crt'))).toBe(false);

		const ca = createPrivateCa({ dir: callerDir });
		expect(readFileSync(existingCsr, 'utf8')).toBe('original-csr');
		expect(() => createUntrustedCa({ dir: ca.dir })).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(() => ca.issueLeaf('postgres', ['postgres'])).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(readFileSync(existingLeafKey, 'utf8')).toBe('original-leaf-key');

		const existingLeafCert = join(callerDir, 'redis.crt');
		writeFileSync(existingLeafCert, 'original-leaf-cert');
		expect(() => ca.issueLeaf('redis', ['redis'])).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(existsSync(join(callerDir, 'redis.key'))).toBe(false);
		expect(readFileSync(existingLeafCert, 'utf8')).toBe('original-leaf-cert');

		ca.cleanup();
		expect(readFileSync(existingLeafKey, 'utf8')).toBe('original-leaf-key');
		expect(readFileSync(existingLeafCert, 'utf8')).toBe('original-leaf-cert');
		expect(readFileSync(existingCsr, 'utf8')).toBe('original-csr');
		expect(existsSync(ca.caCertFile)).toBe(false);
		expect(existsSync(ca.caKeyFile)).toBe(false);

		const existingSerial = join(callerDir, 'ca.srl');
		writeFileSync(existingSerial, '01\n');
		expect(() => createPrivateCa({ dir: callerDir })).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);
		expect(readFileSync(existingSerial, 'utf8')).toBe('01\n');
	});

	test('cleans up partial key material when openssl fails mid-sign in a caller-owned directory', () => {
		const caFailureDir = mkdtempSync(join(tmpdir(), 'n8n-tls-ca-fail-'));
		const keepFile = join(caFailureDir, 'keep.txt');
		writeFileSync(keepFile, 'keep');
		onTestFinished(() => rmSync(caFailureDir, { recursive: true, force: true }));

		// `openssl req` writes `ca.key`, then `openssl x509 -days` rejects out-of-range validityDays.
		expect(() => createPrivateCa({ dir: caFailureDir, validityDays: 2_147_483_648 })).toThrow(
			/Generating test TLS certificates needs `openssl`/,
		);
		expect(existsSync(join(caFailureDir, 'ca.key'))).toBe(false);
		expect(existsSync(join(caFailureDir, 'ca.crt'))).toBe(false);
		expect(readFileSync(keepFile, 'utf8')).toBe('keep');

		const leafFailureDir = mkdtempSync(join(tmpdir(), 'n8n-tls-leaf-fail-'));
		const keepLeafDirFile = join(leafFailureDir, 'keep.txt');
		writeFileSync(keepLeafDirFile, 'keep');
		onTestFinished(() => rmSync(leafFailureDir, { recursive: true, force: true }));

		const ca = createPrivateCa({ dir: leafFailureDir });
		// Corrupt the CA key so `openssl req` writes `broken.key` and `openssl x509` fails signing.
		writeFileSync(ca.caKeyFile, 'not-a-valid-private-key');
		expect(() => ca.issueLeaf('broken', ['broken'])).toThrow(
			/Generating test TLS certificates needs `openssl`/,
		);
		expect(existsSync(join(leafFailureDir, 'broken.key'))).toBe(false);
		expect(existsSync(join(leafFailureDir, 'broken.crt'))).toBe(false);
		expect(readFileSync(keepLeafDirFile, 'utf8')).toBe('keep');

		ca.cleanup();
		expect(existsSync(ca.caKeyFile)).toBe(false);
		expect(existsSync(ca.caCertFile)).toBe(false);
		expect(readFileSync(keepLeafDirFile, 'utf8')).toBe('keep');
	});

	test('preserves non-ASCII UTF-8 common names without garbling', () => {
		const ca = createPrivateCa({ commonName: 'n8n-café-ca' });
		onTestFinished(() => ca.cleanup());

		const rootCert = new X509Certificate(ca.caCertPem);
		expect(rootCert.subject).toContain('CN=n8n-café-ca');
	});

	test('continues removing remaining files when one cleanup removal fails and retries later', () => {
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-tls-cleanup-retry-'));
		const unrelatedFile = join(callerDir, 'keep.txt');
		writeFileSync(unrelatedFile, 'keep');
		onTestFinished(() => rmSync(callerDir, { recursive: true, force: true }));

		const ca = createPrivateCa({ dir: callerDir, leaves: { postgres: ['postgres'] } });
		// Replace ca.crt with a directory so non-recursive rmSync fails deterministically.
		rmSync(ca.caCertFile, { force: true });
		mkdirSync(ca.caCertFile);

		expect(() => ca.cleanup()).toThrow(/Failed to clean up TLS certificate files/);
		expect(existsSync(ca.caKeyFile)).toBe(false);
		expect(existsSync(join(callerDir, 'ca.srl'))).toBe(false);
		expect(existsSync(ca.leaves.postgres.keyFile)).toBe(false);
		expect(existsSync(ca.leaves.postgres.certFile)).toBe(false);
		expect(existsSync(ca.caCertFile)).toBe(true);
		expect(readFileSync(unrelatedFile, 'utf8')).toBe('keep');
		expect(() => ca.issueLeaf('late', ['late'])).toThrow(/cleaned up/);

		rmSync(ca.caCertFile, { recursive: true, force: true });
		writeFileSync(ca.caCertFile, 'retry-me');
		expect(() => ca.cleanup()).not.toThrow();
		expect(existsSync(ca.caCertFile)).toBe(false);
		expect(readFileSync(unrelatedFile, 'utf8')).toBe('keep');
		expect(() => ca.cleanup()).not.toThrow();
	});

	test('validates options eagerly before writing files', () => {
		expect(() => createPrivateCa({ commonName: 'foo+bar' })).toThrow(
			/Invalid TLS certificate common name/,
		);
		expect(() => createPrivateCa({ validityDays: 0 })).toThrow(/Invalid TLS validityDays/);
		expect(() => createPrivateCa({ validityDays: 1.5 })).toThrow(/Invalid TLS validityDays/);
		expect(() => createPrivateCa({ dir: '   ' })).toThrow(/must not be empty/);
		expect(() => createPrivateCa({ leaves: { ca: ['localhost'] } })).toThrow(
			/Invalid TLS leaf name/,
		);
		expect(() => createPrivateCa({ leaves: { postgres: [] } })).toThrow(
			/At least one Subject Alternative Name/,
		);
	});
});

describe('generateTlsCerts backwards compatibility', () => {
	test('writes world-readable CA and leaf files in the requested directory', () => {
		const dir = mkdtempSync(join(tmpdir(), 'n8n-tls-compat-'));
		onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

		const files = generateTlsCerts(dir, {
			main: ['DNS:proj-n8n'],
			engine: ['proj-n8n-engine', '127.0.0.1'],
		});

		const ca = new X509Certificate(readFileSync(files.caFile, 'utf8'));
		const mainCert = new X509Certificate(readFileSync(files.leaves.main.certFile, 'utf8'));
		const engineCert = new X509Certificate(readFileSync(files.leaves.engine.certFile, 'utf8'));

		expect(mainCert.verify(ca.publicKey)).toBe(true);
		expect(mainCert.subjectAltName).toBe('DNS:proj-n8n');
		expect(engineCert.verify(ca.publicKey)).toBe(true);
		expect(engineCert.checkHost('proj-n8n-engine')).toBe('proj-n8n-engine');
		expect(engineCert.checkIP('127.0.0.1')).toBe('127.0.0.1');
		expect(statSync(files.leaves.main.keyFile).mode & 0o777).toBe(0o644);
	});

	test('accepts project names with underscores or long labels in createEngineTlsFiles', () => {
		const underscoreFiles = createEngineTlsFiles('my_run', 1);
		const engineCertPem =
			underscoreFiles.engine.find((file) => file.target === ENGINE_TLS_ENV.N8N_ENGINE_TLS_CERT_FILE)
				?.content ?? '';
		const mainCertPem =
			underscoreFiles.main.find((file) => file.target === ENGINE_TLS_ENV.N8N_ENGINE_TLS_CERT_FILE)
				?.content ?? '';

		expect(new X509Certificate(mainCertPem).subjectAltName).toBe('DNS:my_run-n8n');
		expect(new X509Certificate(engineCertPem).subjectAltName).toBe('DNS:my_run-n8n-engine');

		const longProject = 'a'.repeat(60);
		const longFiles = createEngineTlsFiles(longProject, 1);
		const longEngineCertPem =
			longFiles.engine.find((file) => file.target === ENGINE_TLS_ENV.N8N_ENGINE_TLS_CERT_FILE)
				?.content ?? '';
		expect(new X509Certificate(longEngineCertPem).subjectAltName).toBe(
			`DNS:${longProject}-n8n-engine`,
		);
	});

	test.each([
		'',
		'   ',
		'DNS:',
		'DNS:bad%host',
		'DNS:host:8080',
		'IP:',
		'IP:not-an-ip',
		'IP:fe80::1%eth0',
		'fe80::1%eth0',
		'host:8080',
		'bad%host',
		'URI:https://example.com',
	])('rejects invalid SAN entry in generateTlsCerts: %j', (entry) => {
		const dir = mkdtempSync(join(tmpdir(), 'n8n-tls-compat-invalid-'));
		onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

		expect(() => generateTlsCerts(dir, { main: [entry] })).toThrow(/Subject Alternative Name/);
	});
});
