import { describe, expect, test } from 'vitest';

import { buildN8nUrl, resolveN8nNativeHttps, resolveN8nReadinessProbe } from '../services/n8n';
import { assertCompatibleStackTlsOptions, assertReplacementN8nProtocol } from '../stack';

const NATIVE_HTTPS_ENV = {
	N8N_PROTOCOL: 'https',
	N8N_SSL_KEY: '/tmp/n8n-tls/server.key',
	N8N_SSL_CERT: '/tmp/n8n-tls/server.crt',
} as const;

describe('resolveN8nNativeHttps', () => {
	test('defaults to HTTP when native HTTPS env vars are unset or incomplete', () => {
		expect(resolveN8nNativeHttps()).toEqual({ protocol: 'http', nativeHttps: false });
		expect(resolveN8nNativeHttps({})).toEqual({ protocol: 'http', nativeHttps: false });
		expect(resolveN8nNativeHttps({ N8N_PROTOCOL: '' })).toEqual({
			protocol: 'http',
			nativeHttps: false,
		});
		expect(resolveN8nNativeHttps({ N8N_PROTOCOL: 'http' })).toEqual({
			protocol: 'http',
			nativeHttps: false,
		});
		// Negative control: SSL files present without N8N_PROTOCOL=https keeps HTTP.
		expect(
			resolveN8nNativeHttps({
				N8N_SSL_KEY: '/tmp/n8n-tls/server.key',
				N8N_SSL_CERT: '/tmp/n8n-tls/server.crt',
			}),
		).toEqual({ protocol: 'http', nativeHttps: false });
		expect(
			resolveN8nNativeHttps({
				N8N_PROTOCOL: 'http',
				N8N_SSL_KEY: '/tmp/n8n-tls/server.key',
				N8N_SSL_CERT: '/tmp/n8n-tls/server.crt',
			}),
		).toEqual({ protocol: 'http', nativeHttps: false });
		// Reverse-proxy TLS termination: N8N_PROTOCOL=https with neither SSL key nor cert binds HTTP.
		expect(resolveN8nNativeHttps({ N8N_PROTOCOL: 'https' })).toEqual({
			protocol: 'http',
			nativeHttps: false,
		});
	});

	test('enables native HTTPS only when N8N_PROTOCOL=https with both N8N_SSL_KEY and N8N_SSL_CERT', () => {
		expect(resolveN8nNativeHttps(NATIVE_HTTPS_ENV)).toEqual({
			protocol: 'https',
			nativeHttps: true,
			sslKey: '/tmp/n8n-tls/server.key',
			sslCert: '/tmp/n8n-tls/server.crt',
		});
	});

	test('respects unsetEnv precedence when resolving native HTTPS', () => {
		expect(resolveN8nNativeHttps(NATIVE_HTTPS_ENV, ['N8N_PROTOCOL'])).toEqual({
			protocol: 'http',
			nativeHttps: false,
		});
		expect(resolveN8nNativeHttps(NATIVE_HTTPS_ENV, ['N8N_SSL_KEY', 'N8N_SSL_CERT'])).toEqual({
			protocol: 'http',
			nativeHttps: false,
		});
		expect(() => resolveN8nNativeHttps(NATIVE_HTTPS_ENV, ['N8N_SSL_KEY'])).toThrow(
			/requires both N8N_SSL_KEY and N8N_SSL_CERT/,
		);
	});

	test.each(['HTTPS', 'HTTP', ' https ', '   ', 'ftp', 'wss'])(
		'rejects invalid N8N_PROTOCOL value: %j',
		(protocol) => {
			expect(() => resolveN8nNativeHttps({ N8N_PROTOCOL: protocol })).toThrow(
				/Invalid N8N_PROTOCOL/,
			);
		},
	);

	test.each([
		{ N8N_PROTOCOL: 'https', N8N_SSL_KEY: '/tmp/server.key' },
		{ N8N_PROTOCOL: 'https', N8N_SSL_CERT: '/tmp/server.crt' },
		{ N8N_PROTOCOL: 'https', N8N_SSL_KEY: '/tmp/server.key', N8N_SSL_CERT: '   ' },
		{ N8N_PROTOCOL: 'https', N8N_SSL_KEY: '', N8N_SSL_CERT: '/tmp/server.crt' },
	])('rejects half-configured native HTTPS env: %j', (env) => {
		expect(() => resolveN8nNativeHttps(env)).toThrow(/requires both N8N_SSL_KEY and N8N_SSL_CERT/);
	});
});

describe('resolveN8nReadinessProbe and buildN8nUrl', () => {
	test('uses HTTP readiness for main, webhook, and worker by default and TLS for engine', () => {
		expect(resolveN8nReadinessProbe('main', {})).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: false,
		});
		expect(resolveN8nReadinessProbe('webhook', {})).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: false,
		});
		expect(resolveN8nReadinessProbe('worker', {})).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: false,
		});
		expect(resolveN8nReadinessProbe('engine', {})).toEqual({
			path: '/healthz',
			port: 3000,
			tls: true,
		});
	});

	test('probes main and webhook over HTTPS while keeping worker HTTP when native HTTPS is enabled', () => {
		expect(resolveN8nReadinessProbe('main', NATIVE_HTTPS_ENV)).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: true,
		});
		expect(resolveN8nReadinessProbe('webhook', NATIVE_HTTPS_ENV)).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: true,
		});
		expect(resolveN8nReadinessProbe('worker', NATIVE_HTTPS_ENV)).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: false,
		});
		expect(resolveN8nReadinessProbe('main', NATIVE_HTTPS_ENV, ['N8N_PROTOCOL'])).toEqual({
			path: '/healthz/readiness',
			port: 5678,
			tls: false,
		});
	});

	test('builds HTTP and HTTPS n8n URLs', () => {
		expect(buildN8nUrl('http', 'localhost', 5678)).toBe('http://localhost:5678');
		expect(buildN8nUrl('https', 'localhost', 54321)).toBe('https://localhost:54321');
		expect(buildN8nUrl('https', 'proj-n8n', 5678)).toBe('https://proj-n8n:5678');
	});
});

describe('assertCompatibleStackTlsOptions (native HTTPS)', () => {
	test('allows native HTTPS on single-main standalone and worker stacks without a load balancer', () => {
		expect(() => assertCompatibleStackTlsOptions({ env: NATIVE_HTTPS_ENV })).not.toThrow();
		expect(() =>
			assertCompatibleStackTlsOptions({ mains: 1, env: NATIVE_HTTPS_ENV }),
		).not.toThrow();
		expect(() =>
			assertCompatibleStackTlsOptions({ mains: 1, webhooks: 0, env: NATIVE_HTTPS_ENV }),
		).not.toThrow();
	});

	test('rejects native HTTPS when the Caddy HTTP load balancer is active', () => {
		expect(() => assertCompatibleStackTlsOptions({ mains: 2, env: NATIVE_HTTPS_ENV })).toThrow(
			/Cannot enable native HTTPS.*Caddy load balancer/,
		);
		expect(() => assertCompatibleStackTlsOptions({ webhooks: 1, env: NATIVE_HTTPS_ENV })).toThrow(
			/Cannot enable native HTTPS.*Caddy load balancer/,
		);
		expect(() =>
			assertCompatibleStackTlsOptions({ pathPrefix: '/n8n/', env: NATIVE_HTTPS_ENV }),
		).toThrow(/Cannot enable native HTTPS.*Caddy load balancer/);
		expect(() =>
			assertCompatibleStackTlsOptions({
				mains: 1,
				services: ['loadBalancer'],
				env: NATIVE_HTTPS_ENV,
			}),
		).toThrow(/Cannot enable native HTTPS.*Caddy load balancer/);
	});

	test('rejects native HTTPS with HTTP-only sidecars (victoriaMetrics, ngrok, cloudflared)', () => {
		for (const service of ['victoriaMetrics', 'ngrok', 'cloudflared'] as const) {
			expect(() =>
				assertCompatibleStackTlsOptions({
					services: [service],
					env: NATIVE_HTTPS_ENV,
				}),
			).toThrow(
				`Cannot enable native HTTPS (N8N_PROTOCOL=https with N8N_SSL_KEY and N8N_SSL_CERT) with HTTP-only service(s): ${service}`,
			);
		}

		expect(() =>
			assertCompatibleStackTlsOptions({
				services: ['victoriaMetrics', 'cloudflared'],
				env: NATIVE_HTTPS_ENV,
			}),
		).toThrow(/HTTP-only service\(s\): victoriaMetrics, cloudflared/);
	});

	test('allows load balancer and HTTP-only sidecars when N8N_PROTOCOL=https has no SSL key/cert or when N8N_PROTOCOL is unset', () => {
		expect(() =>
			assertCompatibleStackTlsOptions({
				mains: 2,
				pathPrefix: '/n8n/',
				services: ['loadBalancer', 'victoriaMetrics', 'ngrok', 'cloudflared'],
				env: { N8N_PROTOCOL: 'https' },
			}),
		).not.toThrow();
		expect(() =>
			assertCompatibleStackTlsOptions({
				mains: 2,
				services: ['loadBalancer', 'victoriaMetrics', 'ngrok', 'cloudflared'],
				env: NATIVE_HTTPS_ENV,
				unsetEnv: ['N8N_PROTOCOL'],
			}),
		).not.toThrow();
	});

	test('rejects invalid N8N_PROTOCOL or partial SSL env eagerly', () => {
		expect(() => assertCompatibleStackTlsOptions({ env: { N8N_PROTOCOL: 'ftp' } })).toThrow(
			/Invalid N8N_PROTOCOL/,
		);
		expect(() =>
			assertCompatibleStackTlsOptions({
				env: { N8N_PROTOCOL: 'https', N8N_SSL_KEY: '/tmp/server.key' },
			}),
		).toThrow(/requires both N8N_SSL_KEY and N8N_SSL_CERT/);
	});
});

describe('assertReplacementN8nProtocol', () => {
	test('allows keeping the original HTTP or HTTPS protocol', () => {
		expect(assertReplacementN8nProtocol('http', {})).toBe('http');
		expect(assertReplacementN8nProtocol('http', { N8N_PROTOCOL: 'https' })).toBe('http');
		expect(assertReplacementN8nProtocol('https', NATIVE_HTTPS_ENV)).toBe('https');
	});

	test('rejects switching between HTTP and HTTPS during replacement', () => {
		expect(() => assertReplacementN8nProtocol('http', NATIVE_HTTPS_ENV)).toThrow(
			/replaceN8N cannot change protocol from "http" to "https"/,
		);
		expect(() => assertReplacementN8nProtocol('https', { N8N_PROTOCOL: 'http' })).toThrow(
			/replaceN8N cannot change protocol from "https" to "http"/,
		);
		expect(() => assertReplacementN8nProtocol('https', NATIVE_HTTPS_ENV, ['N8N_PROTOCOL'])).toThrow(
			/replaceN8N cannot change protocol from "https" to "http"/,
		);
	});

	test('rejects invalid or half-configured native HTTPS env during replacement', () => {
		expect(() => assertReplacementN8nProtocol('http', { N8N_PROTOCOL: 'ftp' })).toThrow(
			/Invalid N8N_PROTOCOL/,
		);
		expect(() =>
			assertReplacementN8nProtocol('https', {
				N8N_PROTOCOL: 'https',
				N8N_SSL_KEY: '/tmp/server.key',
			}),
		).toThrow(/requires both N8N_SSL_KEY and N8N_SSL_CERT/);
	});
});
