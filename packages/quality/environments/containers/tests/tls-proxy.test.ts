import {
	chmodSync,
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
	createPrivateCa,
	CUSTOM_CERTIFICATES_CONTAINER_DIR,
	extractPemCertificates,
	normalizeCustomCaCerts,
	prepareCustomCaDir,
} from '../helpers/tls-certs';
import { assertContainerCustomCaMount } from '../services/n8n';
import {
	buildTlsProxyCaddyfile,
	buildTlsProxyContainerName,
	buildTlsProxyUrls,
	DEFAULT_TLS_PROXY_HOSTNAME,
	DEFAULT_TLS_PROXY_PORT,
	DEFAULT_TLS_PROXY_SANS,
	resolveTlsProxyOptions,
	selectDefaultSni,
	TLS_PROXY_CERT_PATH,
	TLS_PROXY_KEY_PATH,
	TLS_PROXY_READINESS_PATH,
	validateTlsProxyHostname,
	validateTlsProxyUpstream,
} from '../services/tls-proxy';
import { assertCompatibleStackTlsOptions, n8nProcessRole } from '../stack';

describe('resolveTlsProxyOptions', () => {
	test('is off by default when unset or false', () => {
		expect(resolveTlsProxyOptions(undefined)).toBeUndefined();
		expect(resolveTlsProxyOptions(false)).toBeUndefined();
	});

	test('returns defaults with mountCaCert=false when enabled with true or an empty object', () => {
		const expected = {
			hostname: DEFAULT_TLS_PROXY_HOSTNAME,
			subjectAltNames: [...DEFAULT_TLS_PROXY_SANS],
			hasExplicitSubjectAltNames: false,
			port: DEFAULT_TLS_PROXY_PORT,
			upstream: undefined,
			upstreamInsecureSkipVerify: false,
			mountCaCert: false,
		};

		expect(resolveTlsProxyOptions(true)).toEqual(expected);
		expect(resolveTlsProxyOptions({})).toEqual({ ca: undefined, ...expected });
	});

	test('derives default SANs from a custom hostname and normalizes explicit options', () => {
		expect(resolveTlsProxyOptions({ hostname: 'private-api.internal' })).toEqual({
			ca: undefined,
			hostname: 'private-api.internal',
			subjectAltNames: ['DNS:private-api.internal', 'DNS:localhost', 'IP:127.0.0.1'],
			hasExplicitSubjectAltNames: false,
			port: DEFAULT_TLS_PROXY_PORT,
			upstream: undefined,
			upstreamInsecureSkipVerify: false,
			mountCaCert: false,
		});

		expect(
			resolveTlsProxyOptions({
				hostname: 're-signer',
				port: 9443,
				subjectAltNames: ['re-signer', 'localhost', '127.0.0.1'],
				upstream: 'https://upstream.internal:8443/',
				upstreamInsecureSkipVerify: true,
				mountCaCert: true,
			}),
		).toEqual({
			ca: undefined,
			hostname: 're-signer',
			subjectAltNames: ['DNS:re-signer', 'DNS:localhost', 'IP:127.0.0.1'],
			hasExplicitSubjectAltNames: true,
			port: 9443,
			upstream: 'https://upstream.internal:8443',
			upstreamInsecureSkipVerify: true,
			mountCaCert: true,
		});
	});

	test('reuses an existing leaf on a provided CA and rejects conflicting SANs', () => {
		const ca = createPrivateCa({ leaves: { 'tls-proxy': ['tls-proxy', 'localhost'] } });
		onTestFinished(() => ca.cleanup());

		expect(resolveTlsProxyOptions({ ca })?.subjectAltNames).toEqual([
			'DNS:tls-proxy',
			'DNS:localhost',
		]);
		expect(
			resolveTlsProxyOptions({ ca, subjectAltNames: ['localhost', 'tls-proxy'] })?.subjectAltNames,
		).toEqual(['DNS:tls-proxy', 'DNS:localhost']);
		expect(() =>
			resolveTlsProxyOptions({ ca, subjectAltNames: ['tls-proxy', 'other.local'] }),
		).toThrow(/conflicts with requested SANs/);
	});

	test.each([
		'',
		'   ',
		'ca',
		'CA',
		'*.internal.example',
		'127.0.0.1',
		'::1',
		'bad host',
		'a/b',
		'../escape',
		'-bad',
		'tls-proxy:8443',
	])('rejects invalid hostname: %j', (hostname) => {
		expect(() => validateTlsProxyHostname(hostname)).toThrow(/Invalid TLS proxy hostname/);
		expect(() => resolveTlsProxyOptions({ hostname })).toThrow(/Invalid TLS proxy hostname/);
	});

	test.each([0, -1, 65536, 1.5, Number.NaN])('rejects invalid TLS proxy port: %s', (port) => {
		expect(() => resolveTlsProxyOptions({ port })).toThrow(/Invalid TLS proxy port/);
	});

	test.each([
		'',
		'not-a-url',
		'ftp://proxyserver:1080',
		'http://user:pass@proxyserver:1080',
		'http://proxyserver:1080/path',
		'http://proxyserver:1080?query=1',
		'http://proxyserver:1080#frag',
		'http://proxyserver:1080\n{evil}',
		'http://proxyserver:1080 { }',
	])('rejects invalid upstream: %j', (upstream) => {
		expect(() => validateTlsProxyUpstream(upstream)).toThrow(/Invalid TLS proxy upstream/);
		expect(() => resolveTlsProxyOptions({ upstream })).toThrow(/Invalid TLS proxy upstream/);
	});

	test('rejects upstreamInsecureSkipVerify without an https:// upstream', () => {
		expect(() => resolveTlsProxyOptions({ upstreamInsecureSkipVerify: true })).toThrow(
			/requires an https:\/\/ upstream URL/,
		);
		expect(() =>
			resolveTlsProxyOptions({
				upstream: 'http://proxyserver:1080',
				upstreamInsecureSkipVerify: true,
			}),
		).toThrow(/requires an https:\/\/ upstream URL/);
	});

	test('rejects invalid SANs', () => {
		expect(() => resolveTlsProxyOptions({ subjectAltNames: [] })).toThrow(
			/At least one Subject Alternative Name/,
		);
		expect(() => resolveTlsProxyOptions({ subjectAltNames: ['bad host'] })).toThrow(
			/Invalid Subject Alternative Name/,
		);
	});
});

describe('selectDefaultSni, buildTlsProxyCaddyfile, and buildTlsProxyContainerName', () => {
	test('selects a concrete DNS SAN first, then expands wildcards, then falls back to IP', () => {
		expect(selectDefaultSni(['IP:127.0.0.1', 'DNS:tls-proxy', 'DNS:localhost'])).toBe('tls-proxy');
		expect(selectDefaultSni(['DNS:*.internal.example', 'IP:127.0.0.1'])).toBe(
			'default.internal.example',
		);
		expect(selectDefaultSni(['IP:127.0.0.1'])).toBe('127.0.0.1');
		expect(selectDefaultSni([])).toBeUndefined();
	});

	test('builds a standalone HTTPS target Caddyfile without reverse_proxy', () => {
		const caddyfile = buildTlsProxyCaddyfile({
			port: DEFAULT_TLS_PROXY_PORT,
			defaultSni: 'tls-proxy',
		});

		expect(caddyfile).toContain('auto_https off');
		expect(caddyfile).toContain('admin off');
		expect(caddyfile).toContain('default_sni tls-proxy');
		expect(caddyfile).toContain('fallback_sni tls-proxy');
		expect(caddyfile).toContain(`https://:${DEFAULT_TLS_PROXY_PORT} {`);
		expect(caddyfile).toContain(`tls ${TLS_PROXY_CERT_PATH} ${TLS_PROXY_KEY_PATH}`);
		expect(caddyfile).toContain(`handle ${TLS_PROXY_READINESS_PATH} {`);
		expect(caddyfile).toContain('respond `{"status":"ok","service":"tls-proxy"}` 200');
		expect(caddyfile).not.toContain('reverse_proxy');
	});

	test('builds an HTTP and HTTPS TLS-re-signing reverse proxy Caddyfile', () => {
		const httpProxy = buildTlsProxyCaddyfile({
			port: 8443,
			defaultSni: 'tls-proxy',
			upstream: 'http://proxyserver:1080/',
		});
		expect(httpProxy).toContain('reverse_proxy http://proxyserver:1080');
		expect(httpProxy).not.toContain('header_up Host');
		expect(httpProxy).not.toContain('tls_insecure_skip_verify');

		const httpsProxy = buildTlsProxyCaddyfile({
			port: 8443,
			defaultSni: 'tls-proxy',
			upstream: 'https://upstream:8443',
			upstreamInsecureSkipVerify: true,
		});
		expect(httpsProxy).toContain('reverse_proxy https://upstream:8443 {');
		expect(httpsProxy).toContain('header_up Host {upstream_hostport}');
		expect(httpsProxy).toContain('tls_insecure_skip_verify');

		const strictHttpsProxy = buildTlsProxyCaddyfile({
			port: 8443,
			upstream: 'https://upstream:8443',
			upstreamInsecureSkipVerify: false,
		});
		expect(strictHttpsProxy).toContain('reverse_proxy https://upstream:8443 {');
		expect(strictHttpsProxy).toContain('header_up Host {upstream_hostport}');
		expect(strictHttpsProxy).not.toContain('tls_insecure_skip_verify');
		expect(strictHttpsProxy).not.toContain('default_sni');
		expect(strictHttpsProxy).not.toContain('fallback_sni');

		expect(() => buildTlsProxyCaddyfile({ port: 8443, certFile: '/bad path/cert.pem' })).toThrow(
			/Invalid Caddy certFile path/,
		);
		expect(() => buildTlsProxyCaddyfile({ port: 8443, keyFile: '/bad{key}' })).toThrow(
			/Invalid Caddy keyFile path/,
		);
		expect(() => buildTlsProxyCaddyfile({ port: 8443, defaultSni: 'bad sni' })).toThrow(
			/Invalid Caddy default_sni/,
		);
	});

	test('builds container names and HTTPS URLs pointing healthUrl at TLS_PROXY_READINESS_PATH', () => {
		expect(buildTlsProxyContainerName('proj')).toBe('proj-tls-proxy');
		expect(buildTlsProxyContainerName('proj', DEFAULT_TLS_PROXY_HOSTNAME)).toBe('proj-tls-proxy');
		expect(buildTlsProxyContainerName('proj', 'private-api')).toBe(
			'proj-tls-proxy-private-api-proxy',
		);
		expect(buildTlsProxyContainerName('proj', 'n8n')).toBe('proj-tls-proxy-n8n-proxy');
		expect(buildTlsProxyContainerName('proj', 'proxy-n8n')).toBe('proj-tls-proxy-proxy-n8n-proxy');
		expect(buildTlsProxyContainerName('proj', 'custom-n8n-worker-1')).toBe(
			'proj-tls-proxy-custom-n8n-worker-1-proxy',
		);

		expect(
			buildTlsProxyUrls(DEFAULT_TLS_PROXY_HOSTNAME, DEFAULT_TLS_PROXY_PORT, '127.0.0.1', 49152),
		).toEqual({
			internalUrl: `https://${DEFAULT_TLS_PROXY_HOSTNAME}:${DEFAULT_TLS_PROXY_PORT}`,
			healthUrl: `https://${DEFAULT_TLS_PROXY_HOSTNAME}:${DEFAULT_TLS_PROXY_PORT}${TLS_PROXY_READINESS_PATH}`,
			url: 'https://127.0.0.1:49152',
		});

		expect(buildTlsProxyUrls('private-api.internal', 9443, 'localhost', 54321)).toEqual({
			internalUrl: 'https://private-api.internal:9443',
			healthUrl: `https://private-api.internal:9443${TLS_PROXY_READINESS_PATH}`,
			url: 'https://localhost:54321',
		});
	});

	test('keeps custom TLS proxy container names isolated from n8n role discovery and suffix-anchored queries', () => {
		const downstreamN8nPatterns = [
			/-n8n(-main-1)?$/,
			/-n8n$/,
			/-n8n-main-\d+$/,
			/-n8n-worker-\d+$/,
			/-n8n-webhook-\d+$/,
		];

		for (const hostname of [
			DEFAULT_TLS_PROXY_HOSTNAME,
			'n8n',
			'proxy-n8n',
			'n8n-main-1',
			'custom-n8n-worker-1',
			'n8n-webhook-1',
		]) {
			const dockerName = `/${buildTlsProxyContainerName('proj', hostname)}`;
			expect(n8nProcessRole(dockerName, 'proj')).toBeUndefined();
			for (const pattern of downstreamN8nPatterns) {
				expect(pattern.test(dockerName)).toBe(false);
			}
		}

		expect(n8nProcessRole('/proj-n8n', 'proj')).toBe('main');
		expect(n8nProcessRole('proj-n8n', 'proj')).toBe('main');
		expect(n8nProcessRole('/proj-n8n-main-1', 'proj')).toBe('main');
		expect(n8nProcessRole('/proj-n8n-worker-1', 'proj')).toBe('worker');
		expect(n8nProcessRole('/proj-n8n-webhook-1', 'proj')).toBe('webhook');
		expect(n8nProcessRole('/proj-n8n-engine', 'proj')).toBeUndefined();
		expect(n8nProcessRole('/proj-n8n-tracer', 'proj')).toBeUndefined();
		expect(n8nProcessRole('/other-proj-n8n', 'proj')).toBeUndefined();
	});
});

describe('extractPemCertificates, normalizeCustomCaCerts, and prepareCustomCaDir', () => {
	test('splits PEM bundles, deduplicates certificates, sets container-writable permissions, and cleans up', () => {
		const caA = createPrivateCa({ commonName: 'n8n-custom-ca-a' });
		const caB = createPrivateCa({ commonName: 'n8n-custom-ca-b' });
		onTestFinished(() => {
			caA.cleanup();
			caB.cleanup();
		});

		const bundle = `${caA.caCertPem}\n${caB.caCertPem}`;
		expect(extractPemCertificates(bundle)).toHaveLength(2);
		expect(normalizeCustomCaCerts([bundle, caA.caCertPem])).toHaveLength(2);
		expect(normalizeCustomCaCerts(undefined)).toEqual([]);
		expect(normalizeCustomCaCerts([])).toEqual([]);

		const fixture = prepareCustomCaDir([bundle, caA.caCertPem]);
		expect(fixture.ownsDir).toBe(true);
		expect(fixture.certFiles).toHaveLength(2);
		expect(existsSync(fixture.dir)).toBe(true);
		expect(statSync(fixture.dir).mode & 0o777).toBe(0o777);

		for (const file of fixture.certFiles) {
			expect(file.endsWith('.pem')).toBe(true);
			expect(existsSync(file)).toBe(true);
			expect(statSync(file).mode & 0o777).toBe(0o644);
		}

		fixture.cleanup();
		expect(existsSync(fixture.dir)).toBe(false);
		expect(() => fixture.cleanup()).not.toThrow();
	});

	test('canonicalizes PEM line endings and base64 wrapping before deduplicating certificates', () => {
		const ca = createPrivateCa({ commonName: 'n8n-custom-ca-canon' });
		onTestFinished(() => ca.cleanup());

		const crlfPem = ca.caCertPem.replace(/\n/g, '\r\n');
		const base64Body = ca.caCertPem
			.split('\n')
			.filter((line) => !line.startsWith('-----') && line.trim().length > 0)
			.join('');
		const rewrappedPem = [
			'-----BEGIN CERTIFICATE-----',
			...(base64Body.match(/.{1,40}/g) ?? []),
			'-----END CERTIFICATE-----',
		].join('\r\n');

		const [canonicalOriginal] = extractPemCertificates(ca.caCertPem);
		const [canonicalCrlf] = extractPemCertificates(crlfPem);
		const [canonicalRewrapped] = extractPemCertificates(rewrappedPem);
		expect(canonicalCrlf).toBe(canonicalOriginal);
		expect(canonicalRewrapped).toBe(canonicalOriginal);
		expect(canonicalOriginal.includes('\r')).toBe(false);
		expect(canonicalOriginal.endsWith('\n')).toBe(true);
		expect(canonicalOriginal.endsWith('\n\n')).toBe(false);

		expect(normalizeCustomCaCerts([ca.caCertPem, crlfPem, rewrappedPem])).toEqual([
			canonicalOriginal,
		]);

		const fixture = prepareCustomCaDir([ca.caCertPem, crlfPem, rewrappedPem]);
		onTestFinished(() => fixture.cleanup());
		expect(fixture.certFiles).toHaveLength(1);
		expect(readFileSync(fixture.certFiles[0], 'utf8')).toBe(canonicalOriginal);
	});

	test('preserves unrelated files and permissions in an existing caller-owned directory and refuses to overwrite collisions', () => {
		const ca = createPrivateCa();
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-custom-ca-caller-'));
		chmodSync(callerDir, 0o700);
		const unrelated = join(callerDir, 'keep.txt');
		writeFileSync(unrelated, 'keep');
		onTestFinished(() => {
			ca.cleanup();
			rmSync(callerDir, { recursive: true, force: true });
		});

		const fixture = prepareCustomCaDir([ca.caCertPem], { dir: callerDir });
		expect(fixture.ownsDir).toBe(false);
		expect(statSync(callerDir).mode & 0o777).toBe(0o700);
		expect(existsSync(fixture.certFiles[0])).toBe(true);

		expect(() => prepareCustomCaDir([ca.caCertPem], { dir: callerDir })).toThrow(
			/Refusing to overwrite existing TLS certificate files/,
		);

		fixture.cleanup();
		expect(existsSync(callerDir)).toBe(true);
		expect(existsSync(fixture.certFiles[0])).toBe(false);
		expect(readFileSync(unrelated, 'utf8')).toBe('keep');
	});

	test('sets mode 0777 when creating a missing caller-supplied directory', () => {
		const ca = createPrivateCa();
		const parentDir = mkdtempSync(join(tmpdir(), 'n8n-custom-ca-missing-parent-'));
		const targetDir = join(parentDir, 'certs');
		onTestFinished(() => {
			ca.cleanup();
			rmSync(parentDir, { recursive: true, force: true });
		});

		const fixture = prepareCustomCaDir([ca.caCertPem], { dir: targetDir });
		expect(fixture.ownsDir).toBe(false);
		expect(statSync(targetDir).mode & 0o777).toBe(0o777);
		expect(existsSync(fixture.certFiles[0])).toBe(true);

		fixture.cleanup();
		expect(existsSync(targetDir)).toBe(true);
		expect(existsSync(fixture.certFiles[0])).toBe(false);
	});

	test('rejects invalid PEM certificates and empty inputs eagerly', () => {
		const ca = createPrivateCa();
		onTestFinished(() => ca.cleanup());

		expect(() => extractPemCertificates('')).toThrow(/must not be empty/);
		expect(() => extractPemCertificates('not a certificate')).toThrow(
			/expected PEM-encoded X\.509 certificate/,
		);
		expect(() => extractPemCertificates(ca.caKeyPem)).toThrow(
			/expected PEM-encoded X\.509 certificate/,
		);
		expect(() => extractPemCertificates(`${ca.caCertPem}\nextra trailing text`)).toThrow(
			/unexpected content outside PEM CERTIFICATE blocks/,
		);
		expect(() =>
			extractPemCertificates('-----BEGIN CERTIFICATE-----\nINVALID\n-----END CERTIFICATE-----'),
		).toThrow(/Invalid custom CA X\.509 certificate/);
		expect(() => prepareCustomCaDir([])).toThrow(/At least one custom CA certificate is required/);
		expect(() => prepareCustomCaDir([ca.caCertPem], { dir: '   ' })).toThrow(/must not be empty/);
	});

	test('reports cleanup errors in a caller-owned directory and succeeds on retry', () => {
		const ca = createPrivateCa();
		const callerDir = mkdtempSync(join(tmpdir(), 'n8n-custom-ca-retry-'));
		onTestFinished(() => {
			ca.cleanup();
			rmSync(callerDir, { recursive: true, force: true });
		});

		const fixture = prepareCustomCaDir([ca.caCertPem], { dir: callerDir });
		const certFile = fixture.certFiles[0];
		rmSync(certFile, { force: true });
		mkdirSync(certFile);

		expect(() => fixture.cleanup()).toThrow(/Failed to clean up custom CA certificate files/);

		rmSync(certFile, { recursive: true, force: true });
		writeFileSync(certFile, 'retry');
		expect(() => fixture.cleanup()).not.toThrow();
		expect(existsSync(certFile)).toBe(false);
	});
});

describe('assertCompatibleStackTlsOptions (tlsProxy and customCaCerts)', () => {
	test('rejects mounting /opt/custom-certificates in external mode while allowing tlsProxy alone', () => {
		const ca = createPrivateCa();
		onTestFinished(() => ca.cleanup());

		expect(() => assertCompatibleStackTlsOptions({ external: true, tlsProxy: true })).not.toThrow();
		expect(() =>
			assertCompatibleStackTlsOptions({ external: true, tlsProxy: { mountCaCert: true } }),
		).toThrow(
			/Cannot mount custom CA certificates into \/opt\/custom-certificates in external mode/,
		);
		expect(() =>
			assertCompatibleStackTlsOptions({ external: true, customCaCerts: [ca.caCertPem] }),
		).toThrow(
			/Cannot mount custom CA certificates into \/opt\/custom-certificates in external mode/,
		);
	});

	test('rejects tmpfs mounts that hide /opt/custom-certificates while allowing readOnlyRootfs and unrelated tmpfs', () => {
		const ca = createPrivateCa();
		onTestFinished(() => ca.cleanup());

		for (const mountPath of ['/opt', '/opt/custom-certificates', '/opt/custom-certificates/']) {
			expect(() =>
				assertCompatibleStackTlsOptions({
					tlsProxy: { mountCaCert: true },
					n8nContainer: { tmpfs: { [mountPath]: 'rw' } },
				}),
			).toThrow(
				`Cannot mount custom CA certificates at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}": the tmpfs mount at "${mountPath}" hides this path`,
			);
		}

		expect(() =>
			assertCompatibleStackTlsOptions({
				tlsProxy: { mountCaCert: true },
				customCaCerts: [ca.caCertPem],
				n8nContainer: {
					readOnlyRootfs: true,
					tmpfs: { '/tmp': 'rw', '/opt-other': 'rw' },
				},
			}),
		).not.toThrow();
	});

	test('rejects copied files targeting /opt/custom-certificates when custom CA mount is active', () => {
		const ca = createPrivateCa();
		onTestFinished(() => ca.cleanup());

		for (const target of [
			'/opt/custom-certificates',
			'/opt/custom-certificates/',
			'/opt/custom-certificates/extra.pem',
			'/opt/custom-certificates/nested/extra.pem',
			'opt/custom-certificates/extra.pem',
		]) {
			expect(() =>
				assertCompatibleStackTlsOptions({
					tlsProxy: { mountCaCert: true },
					files: [{ target, content: ca.caCertPem }],
				}),
			).toThrow(
				`Cannot copy "${target}" when mounting custom CA certificates: the bind mount at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}" hides this path`,
			);
			expect(() =>
				assertCompatibleStackTlsOptions({
					customCaCerts: [ca.caCertPem],
					files: [{ target, content: ca.caCertPem }],
				}),
			).toThrow(
				`Cannot copy "${target}" when mounting custom CA certificates: the bind mount at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}" hides this path`,
			);
		}

		expect(() =>
			assertCompatibleStackTlsOptions({
				customCaCerts: [ca.caCertPem],
				files: [
					{ target: '/opt/custom-certificates-other/extra.pem', content: ca.caCertPem },
					{ target: '/opt/custom-certificates/../other.pem', content: ca.caCertPem },
					{ target: '/tmp/server.crt', content: ca.caCertPem },
				],
			}),
		).not.toThrow();

		// Allowed when no custom CA bind mount is configured.
		expect(() =>
			assertCompatibleStackTlsOptions({
				tlsProxy: true,
				files: [{ target: '/opt/custom-certificates/extra.pem', content: ca.caCertPem }],
			}),
		).not.toThrow();
	});

	test('validates customCaCerts PEM payloads eagerly', () => {
		expect(() => assertCompatibleStackTlsOptions({ customCaCerts: ['not-a-cert'] })).toThrow(
			/Invalid custom CA certificate/,
		);
	});
});

describe('assertContainerCustomCaMount', () => {
	test('rejects copied files targeting /opt/custom-certificates when custom CA mount is active', () => {
		for (const target of [
			'/opt/custom-certificates',
			'/opt/custom-certificates/',
			'/opt/custom-certificates/extra.pem',
			'/opt/custom-certificates/nested/extra.pem',
			'opt/custom-certificates/extra.pem',
		]) {
			expect(() =>
				assertContainerCustomCaMount('proj-n8n', {
					hasCustomCaCerts: true,
					filesToCopy: [{ target }],
				}),
			).toThrow(
				`Container "proj-n8n" cannot copy "${target}": the bind mount at "${CUSTOM_CERTIFICATES_CONTAINER_DIR}" hides this path`,
			);
		}
	});

	test('rejects tmpfs mounts hiding /opt/custom-certificates when custom CA mount is active', () => {
		for (const mountPath of ['/opt', '/opt/custom-certificates', '/opt/custom-certificates/']) {
			expect(() =>
				assertContainerCustomCaMount('proj-n8n', {
					hasCustomCaCerts: true,
					tmpfs: { [mountPath]: 'rw' },
				}),
			).toThrow(
				`Container "proj-n8n" cannot mount "${CUSTOM_CERTIFICATES_CONTAINER_DIR}": the tmpfs mount at "${mountPath}" hides this path`,
			);
		}
	});

	test('allows non-overlapping files/tmpfs and skips validation when custom CA mount is inactive', () => {
		expect(() =>
			assertContainerCustomCaMount('proj-n8n', {
				hasCustomCaCerts: true,
				filesToCopy: [
					{ target: '/opt/custom-certificates-other/extra.pem' },
					{ target: '/opt/custom-certificates/../other.pem' },
					{ target: '/tmp/server.crt' },
				],
				tmpfs: { '/tmp': 'rw', '/opt-other': 'rw' },
			}),
		).not.toThrow();

		expect(() =>
			assertContainerCustomCaMount('proj-n8n', {
				hasCustomCaCerts: false,
				filesToCopy: [{ target: '/opt/custom-certificates/extra.pem' }],
				tmpfs: { '/opt/custom-certificates': 'rw' },
			}),
		).not.toThrow();
	});
});
