import { isRecord } from '@n8n/utils/is-record';
import { expect, test } from '@playwright/test';
import { createPrivateCa, type PrivateCaFixture, type TlsLeafCert } from 'n8n-containers';
import type { N8NStack } from 'n8n-containers/stack';
import { X509Certificate } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

import { assertN8nImage, runDeploymentCell } from './probe';

type StackContainer = N8NStack['containers'][number];

const CA_COMMON_NAME = 'n8n-native-https-ca';
const SERVER_LEAF_NAME = 'n8n-native-https';
const SERVER_SANS = ['DNS:localhost', 'IP:127.0.0.1'] as const;
const N8N_SSL_KEY_PATH = '/tmp/n8n-ssl.key';
const N8N_SSL_CERT_PATH = '/tmp/n8n-ssl.crt';
const N8N_PORT = 5678;
const PROBE_TIMEOUT_MS = 10_000;

interface TlsHandshakeResult {
	connected: boolean;
	authorized: boolean;
	authorizationError: string | null;
	tlsProtocol: string | null;
	fingerprint256: string | null;
	subject: string | null;
	issuer: string | null;
	subjectAltName: string | null;
	serialNumber: string | null;
	errorCode: string | null;
	errorMessage: string | null;
}

interface VerifiedHttpsResponse {
	statusCode: number | null;
	body: string;
}

interface PlainHttpProbeResult {
	succeeded: boolean;
	statusCode: number | null;
	errorCode: string | null;
	errorMessage: string | null;
}

interface ContainerNativeHttpsEnv {
	protocol: string | null;
	sslKey: string | null;
	sslCert: string | null;
	webhookUrl: string | null;
}

const READ_NATIVE_HTTPS_ENV_SCRIPT = `
process.stdout.write(JSON.stringify({
	protocol: process.env.N8N_PROTOCOL ?? null,
	sslKey: process.env.N8N_SSL_KEY ?? null,
	sslCert: process.env.N8N_SSL_CERT ?? null,
	webhookUrl: process.env.WEBHOOK_URL ?? null,
}));
`;

function extractErrorCode(error: unknown): string | null {
	if (isRecord(error) && typeof error.code === 'string' && error.code.length > 0) {
		return error.code;
	}
	return null;
}

function extractErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function requireServerLeaf(ca: PrivateCaFixture): TlsLeafCert {
	const leaf = ca.leaves[SERVER_LEAF_NAME];
	if (!leaf) {
		throw new Error(`Expected TLS leaf certificate "${SERVER_LEAF_NAME}" on private CA fixture`);
	}
	return leaf;
}

function requireMainContainer(stack: N8NStack): StackContainer {
	const main = stack.findContainers(/-n8n(-main-1)?$/)[0];
	if (!main) {
		throw new Error('Expected a main n8n container in the stack');
	}
	return main;
}

async function probeTlsHandshake(
	host: string,
	port: number,
	caCertPem: string,
): Promise<TlsHandshakeResult> {
	return await new Promise<TlsHandshakeResult>((resolve) => {
		let settled = false;

		const socket = tls.connect({
			host,
			port,
			ca: caCertPem,
			servername: 'localhost',
			rejectUnauthorized: true,
		});

		const finish = (result: TlsHandshakeResult): void => {
			if (settled) return;
			settled = true;
			socket.destroy();
			resolve(result);
		};

		socket.setTimeout(PROBE_TIMEOUT_MS, () => {
			finish({
				connected: false,
				authorized: false,
				authorizationError: null,
				tlsProtocol: null,
				fingerprint256: null,
				subject: null,
				issuer: null,
				subjectAltName: null,
				serialNumber: null,
				errorCode: 'ETIMEDOUT',
				errorMessage: `TLS handshake to ${host}:${port} timed out after ${PROBE_TIMEOUT_MS}ms`,
			});
		});

		socket.once('secureConnect', () => {
			const peerCert = socket.getPeerCertificate(true);
			const peerX509 =
				peerCert.raw && peerCert.raw.length > 0 ? new X509Certificate(peerCert.raw) : null;
			const authError = socket.authorizationError
				? extractErrorMessage(socket.authorizationError)
				: null;

			finish({
				connected: true,
				authorized: socket.authorized,
				authorizationError: authError,
				tlsProtocol: socket.getProtocol(),
				fingerprint256: peerX509?.fingerprint256 ?? null,
				subject: peerX509?.subject ?? null,
				issuer: peerX509?.issuer ?? null,
				subjectAltName: peerX509?.subjectAltName ?? null,
				serialNumber: peerX509?.serialNumber ?? null,
				errorCode: null,
				errorMessage: null,
			});
		});

		socket.on('error', (error: Error) => {
			finish({
				connected: false,
				authorized: false,
				authorizationError: null,
				tlsProtocol: null,
				fingerprint256: null,
				subject: null,
				issuer: null,
				subjectAltName: null,
				serialNumber: null,
				errorCode: extractErrorCode(error),
				errorMessage: extractErrorMessage(error),
			});
		});

		socket.once('close', () => {
			finish({
				connected: false,
				authorized: false,
				authorizationError: null,
				tlsProtocol: null,
				fingerprint256: null,
				subject: null,
				issuer: null,
				subjectAltName: null,
				serialNumber: null,
				errorCode: 'ERR_TLS_SOCKET_CLOSED',
				errorMessage: `TLS socket to ${host}:${port} closed before handshake completed`,
			});
		});
	});
}

async function probeVerifiedHttpsGet(
	host: string,
	port: number,
	path: string,
	caCertPem: string,
): Promise<VerifiedHttpsResponse> {
	return await new Promise<VerifiedHttpsResponse>((resolve, reject) => {
		let settled = false;

		const succeed = (result: VerifiedHttpsResponse): void => {
			if (settled) return;
			settled = true;
			resolve(result);
		};

		const fail = (error: Error): void => {
			if (settled) return;
			settled = true;
			reject(error);
		};

		const req = https.request(
			{
				host,
				port,
				path,
				method: 'GET',
				ca: caCertPem,
				servername: 'localhost',
				rejectUnauthorized: true,
				agent: false,
				headers: { connection: 'close' },
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer | string) => {
					chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
				});
				res.once('end', () => {
					succeed({
						statusCode: res.statusCode ?? null,
						body: Buffer.concat(chunks).toString('utf8'),
					});
				});
				res.on('error', (error: Error) => {
					fail(error);
				});
			},
		);

		req.setTimeout(PROBE_TIMEOUT_MS, () => {
			const timeoutError = new Error(
				`Verified HTTPS GET https://${host}:${port}${path} timed out after ${PROBE_TIMEOUT_MS}ms`,
			);
			req.destroy();
			fail(timeoutError);
		});

		req.on('error', (error: Error) => {
			fail(error);
		});

		req.end();
	});
}

async function probePlainHttp(
	host: string,
	port: number,
	path = '/healthz',
): Promise<PlainHttpProbeResult> {
	return await new Promise<PlainHttpProbeResult>((resolve) => {
		let settled = false;

		const finish = (result: PlainHttpProbeResult): void => {
			if (settled) return;
			settled = true;
			resolve(result);
		};

		const req = http.request(
			{
				host,
				port,
				path,
				method: 'GET',
				agent: false,
				headers: { connection: 'close' },
			},
			(res) => {
				res.resume();
				res.destroy();
				finish({
					succeeded: true,
					statusCode: res.statusCode ?? null,
					errorCode: null,
					errorMessage: null,
				});
			},
		);

		req.setTimeout(PROBE_TIMEOUT_MS, () => {
			req.destroy();
			finish({
				succeeded: false,
				statusCode: null,
				errorCode: 'ETIMEDOUT',
				errorMessage: `Plain HTTP request to ${host}:${port}${path} timed out after ${PROBE_TIMEOUT_MS}ms`,
			});
		});

		req.on('error', (error: Error) => {
			finish({
				succeeded: false,
				statusCode: null,
				errorCode: extractErrorCode(error),
				errorMessage: extractErrorMessage(error),
			});
		});

		req.end();
	});
}

async function readContainerNativeHttpsEnv(
	container: StackContainer,
): Promise<ContainerNativeHttpsEnv> {
	const result = await container.exec(['node', '-e', READ_NATIVE_HTTPS_ENV_SCRIPT]);
	if (result.exitCode !== 0) {
		throw new Error(
			`Failed to read native HTTPS env from ${container.getName()}: ${result.output}`,
		);
	}
	const parsed: unknown = JSON.parse(result.stdout);
	if (!isRecord(parsed)) {
		throw new Error(
			`Unexpected native HTTPS env probe output on ${container.getName()}: ${result.stdout.slice(0, 400)}`,
		);
	}
	return {
		protocol: typeof parsed.protocol === 'string' ? parsed.protocol : null,
		sslKey: typeof parsed.sslKey === 'string' ? parsed.sslKey : null,
		sslCert: typeof parsed.sslCert === 'string' ? parsed.sslCert : null,
		webhookUrl: typeof parsed.webhookUrl === 'string' ? parsed.webhookUrl : null,
	};
}

function parseJsonRecord(raw: string, context: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(raw);
	if (!isRecord(parsed)) {
		throw new Error(`${context} returned non-object JSON: ${raw.slice(0, 400)}`);
	}
	return parsed;
}

test(
	'Native HTTPS serving',
	{
		tag: '@cell:ENV-22',
		annotation: [{ type: 'owner', description: 'Developer Platform' }],
	},
	async () => {
		const ca = createPrivateCa({
			commonName: CA_COMMON_NAME,
			leaves: {
				[SERVER_LEAF_NAME]: SERVER_SANS,
			},
		});

		try {
			const serverLeaf = requireServerLeaf(ca);
			const expectedCert = new X509Certificate(serverLeaf.certPem);

			await runDeploymentCell({
				stack: {
					files: [
						{ target: N8N_SSL_KEY_PATH, content: serverLeaf.keyPem },
						{ target: N8N_SSL_CERT_PATH, content: serverLeaf.certPem },
					],
					env: {
						N8N_PROTOCOL: 'https',
						N8N_SSL_KEY: N8N_SSL_KEY_PATH,
						N8N_SSL_CERT: N8N_SSL_CERT_PATH,
					},
				},
				probe: async ({ probe }) => {
					const webhook = await probe.runWebhook();
					const execution = await probe.readExecution(webhook.workflowId);
					return { webhook, execution };
				},
				check: async ({ stack, probe, probeOutput }) => {
					assertN8nImage(stack);

					const main = requireMainContainer(stack);
					const host = main.getHost();
					const port = main.getMappedPort(N8N_PORT);

					const tlsHandshake = await probeTlsHandshake(host, port, ca.caCertPem);
					expect(
						tlsHandshake,
						`Expected TLS handshake on ${host}:${port} to serve the mounted fixture certificate (${expectedCert.subject}, SHA-256 ${expectedCert.fingerprint256})`,
					).toMatchObject({
						connected: true,
						authorized: true,
						fingerprint256: expectedCert.fingerprint256,
						subject: expectedCert.subject,
						issuer: expectedCert.issuer,
						subjectAltName: expectedCert.subjectAltName,
						serialNumber: expectedCert.serialNumber,
						errorCode: null,
						errorMessage: null,
					});
					expect(
						tlsHandshake.tlsProtocol,
						`Expected TLS handshake on ${host}:${port} to negotiate TLS 1.2 or 1.3, got "${tlsHandshake.tlsProtocol ?? ''}"`,
					).toMatch(/^TLSv1\.[23]$/);

					const plainHttp = await probePlainHttp(host, port);
					expect(
						plainHttp.succeeded,
						`Expected plain HTTP GET http://${host}:${port}/healthz to fail on the HTTPS port, got HTTP ${String(plainHttp.statusCode)}`,
					).toBe(false);
					expect(
						plainHttp.statusCode,
						'Expected plain HTTP request on the HTTPS port to receive no HTTP status code',
					).toBeNull();
					expect(
						plainHttp.errorCode,
						`Expected plain HTTP request on ${host}:${port} to fail by TLS rejection, not ${plainHttp.errorCode ?? 'unknown error'} (${plainHttp.errorMessage ?? ''})`,
					).not.toBe('ECONNREFUSED');
					expect(
						plainHttp.errorCode,
						`Expected plain HTTP request on ${host}:${port} to be rejected instead of timing out`,
					).not.toBe('ETIMEDOUT');
					expect(
						plainHttp.errorCode ?? plainHttp.errorMessage,
						'Expected plain HTTP request on the HTTPS port to produce a connection or protocol error',
					).toBeTruthy();

					const verifiedHealth = await probeVerifiedHttpsGet(host, port, '/healthz', ca.caCertPem);
					expect(
						verifiedHealth.statusCode,
						`Expected CA-verified HTTPS GET https://${host}:${port}/healthz to return 200, got ${String(verifiedHealth.statusCode)}: ${verifiedHealth.body.slice(0, 200)}`,
					).toBe(200);

					const verifiedToken = `verified-${probeOutput.webhook.token}`;
					const verifiedWebhookPath = `/webhook/${probeOutput.webhook.webhookPath}?token=${encodeURIComponent(verifiedToken)}`;
					const verifiedWebhook = await probeVerifiedHttpsGet(
						host,
						port,
						verifiedWebhookPath,
						ca.caCertPem,
					);
					expect(
						verifiedWebhook.statusCode,
						`Expected CA-verified HTTPS GET https://${host}:${port}${verifiedWebhookPath} to return 200, got ${String(verifiedWebhook.statusCode)}: ${verifiedWebhook.body.slice(0, 200)}`,
					).toBe(200);
					expect(
						parseJsonRecord(verifiedWebhook.body, 'CA-verified HTTPS webhook'),
						'Expected CA-verified HTTPS webhook response to echo the fresh token',
					).toMatchObject({ echo: `probe:${verifiedToken}` });

					expect(
						new URL(stack.baseUrl).protocol,
						`Expected stack baseUrl "${stack.baseUrl}" to use https:`,
					).toBe('https:');
					expect(
						new URL(probe.baseUrl).protocol,
						`Expected probe baseUrl "${probe.baseUrl}" to use https:`,
					).toBe('https:');

					const envState = await readContainerNativeHttpsEnv(main);
					expect(envState.protocol, 'Expected N8N_PROTOCOL to be https').toBe('https');
					expect(envState.sslKey, 'Expected N8N_SSL_KEY to point to the mounted key').toBe(
						N8N_SSL_KEY_PATH,
					);
					expect(envState.sslCert, 'Expected N8N_SSL_CERT to point to the mounted cert').toBe(
						N8N_SSL_CERT_PATH,
					);
					expect(
						envState.webhookUrl,
						`Expected WEBHOOK_URL "${envState.webhookUrl ?? ''}" to start with https://`,
					).toMatch(/^https:\/\//);

					expect(
						probeOutput.execution.finished,
						'Expected HTTPS webhook execution to be finished',
					).toBe(true);
					expect(
						probeOutput.execution.status,
						'Expected HTTPS webhook execution to finish with status success',
					).toBe('success');
				},
			});
		} finally {
			ca.cleanup();
		}
	},
);
