import { X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

import {
	createPrivateCa,
	createUntrustedCa,
	generateTlsCerts,
	prepareCustomCaDir,
} from '../helpers/tls-certs';

describe('tls-certs', () => {
	test('generates ephemeral root CA and leaf certs, rejects untrusted CA, and cleans up temp dir', () => {
		const ca = createPrivateCa({
			leaves: {
				postgres: ['postgres', 'localhost', '127.0.0.1'],
				n8n: ['n8n', '::1'],
			},
		});
		const untrustedCa = createUntrustedCa();
		onTestFinished(() => {
			ca.cleanup();
			untrustedCa.cleanup();
		});

		const rootCert = new X509Certificate(ca.caCertPem);
		const pgCert = new X509Certificate(ca.leaves.postgres.certPem);
		const n8nCert = new X509Certificate(ca.leaves.n8n.certPem);
		const untrustedRoot = new X509Certificate(untrustedCa.caCertPem);

		expect(rootCert.ca).toBe(true);
		expect(pgCert.ca).toBe(false);
		expect(pgCert.checkIssued(rootCert)).toBe(true);
		expect(pgCert.verify(rootCert.publicKey)).toBe(true);
		expect(pgCert.checkHost('postgres')).toBe('postgres');
		expect(pgCert.checkIP('127.0.0.1')).toBe('127.0.0.1');
		expect(n8nCert.checkIP('::1')).toBe('::1');
		expect(n8nCert.serialNumber).not.toBe(pgCert.serialNumber);

		const extra = ca.issueLeaf('proxy', ['proxy', '127.0.0.1']);
		expect(new X509Certificate(extra.certPem).verify(rootCert.publicKey)).toBe(true);
		expect(pgCert.verify(untrustedRoot.publicKey)).toBe(false);

		const { dir } = ca;
		expect(existsSync(dir)).toBe(true);
		ca.cleanup();
		expect(existsSync(dir)).toBe(false);
		expect(() => ca.cleanup()).not.toThrow();
	});

	test('removes only generated files when using a caller-owned directory', () => {
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-tls-caller-'));
		const unrelated = join(callerDir, 'keep.txt');
		writeFileSync(unrelated, 'keep');
		onTestFinished(() => rmSync(callerDir, { recursive: true, force: true }));

		const ca = createPrivateCa({ dir: callerDir, leaves: { redis: ['redis'] } });
		expect(ca.ownsDir).toBe(false);

		expect(() => ca.issueLeaf('broken', ['IP:not-an-ip'])).toThrow();
		expect(existsSync(join(callerDir, 'broken.key'))).toBe(false);
		expect(existsSync(join(callerDir, 'broken.crt'))).toBe(false);

		ca.cleanup();
		expect(existsSync(callerDir)).toBe(true);
		expect(existsSync(unrelated)).toBe(true);
		expect(existsSync(ca.caCertFile)).toBe(false);
		expect(existsSync(ca.leaves.redis.certFile)).toBe(false);
	});

	test('generateTlsCerts writes world-readable CA and leaf files including long SANs', () => {
		const dir = mkdtempSync(join(tmpdir(), 'n8n-tls-gen-'));
		onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

		const longHost = `${'a'.repeat(60)}-n8n-engine`;
		const files = generateTlsCerts(dir, {
			main: ['DNS:my_run-n8n'],
			engine: [`DNS:${longHost}`, '127.0.0.1'],
		});

		const ca = new X509Certificate(readFileSync(files.caFile, 'utf8'));
		const engineCert = new X509Certificate(readFileSync(files.leaves.engine.certFile, 'utf8'));
		expect(engineCert.verify(ca.publicKey)).toBe(true);
		expect(engineCert.subjectAltName).toContain(`DNS:${longHost}`);
		expect(statSync(files.leaves.main.keyFile).mode & 0o777).toBe(0o644);
	});

	test('prepareCustomCaDir splits bundles, deduplicates PEMs, sets permissions, and cleans up', () => {
		const caA = createPrivateCa({ commonName: 'ca-a' });
		const caB = createPrivateCa({ commonName: 'ca-b' });
		onTestFinished(() => {
			caA.cleanup();
			caB.cleanup();
		});

		const bundle = `${caA.caCertPem}\n${caB.caCertPem}`;
		const fixture = prepareCustomCaDir([bundle, caA.caCertPem.replace(/\n/g, '\r\n')]);
		expect(fixture.ownsDir).toBe(true);
		expect(fixture.certFiles).toHaveLength(2);
		expect(statSync(fixture.dir).mode & 0o777).toBe(0o777);
		expect(statSync(fixture.certFiles[0]).mode & 0o777).toBe(0o644);

		fixture.cleanup();
		expect(existsSync(fixture.dir)).toBe(false);
		expect(() => fixture.cleanup()).not.toThrow();
	});
});
