import crypto from 'crypto';
import { promises as fs } from 'fs';
import type { Expectation, RequestDefinition } from 'mockserver-client';
import { mockServerClient } from 'mockserver-client';
import type { HttpRequest, HttpResponse } from 'mockserver-client/mockServer';
import type {
	MockServerClient,
	PathOrRequestDefinition,
	RequestResponse,
} from 'mockserver-client/mockServerClient';
import { join } from 'path';
import { GenericContainer, Wait, type StartedNetwork } from 'testcontainers';

import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { HelperContext, Service, ServiceResult } from './types';

const HOSTNAME = 'proxyserver';
const PORT = 1080;
// The status check proves readiness without following MockServer logs.
const MOCKSERVER_WAIT_STRATEGY = Wait.forHttp('/mockserver/status', PORT)
	.withMethod('PUT')
	.forStatusCode(200)
	.withStartupTimeout(60_000)
	.withReadTimeout(250);

export interface ProxyMeta {
	host: string;
	port: number;
	internalUrl: string;
}

export type ProxyResult = ServiceResult<ProxyMeta>;

async function startMockServer(
	network: StartedNetwork,
	projectName: string,
	hostname: string,
): Promise<ProxyResult> {
	const container = await new GenericContainer(TEST_CONTAINER_IMAGES.mockserver)
		.withNetwork(network)
		.withNetworkAliases(hostname)
		.withExposedPorts(PORT)
		// Keep MockServer heap predictable under parallel container load.
		.withEnvironment({ JVM_OPTIONS: '-Xmx512m -Xms512m' })
		.withWaitStrategy(MOCKSERVER_WAIT_STRATEGY)
		.withLabels({
			'com.docker.compose.project': projectName,
			'com.docker.compose.service': hostname,
		})
		.withName(`${projectName}-${hostname}`)
		.withReuse()
		.start();

	return {
		container,
		meta: {
			host: hostname,
			port: PORT,
			internalUrl: `http://${hostname}:${PORT}`,
		},
	};
}

export const proxy: Service<ProxyResult> = {
	description: 'HTTP proxy server',

	extraEnv(result: ProxyResult, external?: boolean): Record<string, string> {
		const url = external
			? `http://${result.container.getHost()}:${result.container.getMappedPort(PORT)}`
			: result.meta.internalUrl;
		return {
			HTTP_PROXY: url,
			HTTPS_PROXY: url,
			NODE_TLS_REJECT_UNAUTHORIZED: '0',
		};
	},

	start: async (network, projectName) => await startMockServer(network, projectName, HOSTNAME),

	env(result: ProxyResult, external?: boolean): Record<string, string> {
		return {
			N8N_PROXY_HOST: external ? result.container.getHost() : result.meta.host,
			N8N_PROXY_PORT: external
				? String(result.container.getMappedPort(PORT))
				: String(result.meta.port),
		};
	},
};

/** A direct endpoint for one credential. Do not change proxy or TLS settings. */
export const mockServer: Service<ProxyResult> = {
	description: 'MockServer endpoint',
	start: async (network, projectName) => await startMockServer(network, projectName, 'mockserver'),
};

export function createMockServerHelper(ctx: HelperContext) {
	const result = ctx.serviceResults.mockServer as ProxyResult | undefined;
	if (!result) throw new Error('MockServer service not found');
	const url = `http://${result.container.getHost()}:${result.container.getMappedPort(PORT)}`;
	return { client: new ProxyServer(url), internalUrl: result.meta.internalUrl };
}

// --- ProxyServer helper (MockServer API client) ---

export type RequestMade = {
	httpRequest?: HttpRequest;
	httpResponse?: HttpResponse;
	timestamp?: string;
};

export interface ProxyServerRequest {
	method: string;
	path: string;
	queryStringParameters?: Record<string, string[]>;
	headers?: Record<string, string[]>;
	body?: string | { type?: string; [key: string]: unknown };
}

export interface ProxyServerResponse {
	statusCode: number;
	headers?: Record<string, string[]>;
	body?: HttpResponse['body'];
	delay?: {
		timeUnit: 'MICROSECONDS' | 'MILLISECONDS' | 'SECONDS' | 'MINUTES';
		value: number;
	};
}

export interface ProxyServerExpectation {
	httpRequest: ProxyServerRequest;
	httpResponse: ProxyServerResponse;
	times?: {
		remainingTimes?: number;
		unlimited?: boolean;
	};
}

export interface RequestLog {
	method: string;
	path: string;
	headers: Record<string, string[]>;
	queryStringParameters?: Record<string, string[]>;
	body?: string;
	timestamp: string;
}

export class ProxyServer {
	private client: MockServerClient;

	url: string;

	private expectationsDir: string;

	constructor(proxyServerUrl: string, expectationsDir = './expectations') {
		this.url = proxyServerUrl;
		this.expectationsDir = expectationsDir;
		const parsedURL = new URL(proxyServerUrl);
		this.client = mockServerClient(parsedURL.hostname, parseInt(parsedURL.port, 10));
	}

	/** Retry an async operation with exponential backoff (handles ECONNRESET). */
	private async withRetry<T>(
		fn: () => Promise<T>,
		{ retries = 3, delayMs = 500 }: { retries?: number; delayMs?: number } = {},
	): Promise<T> {
		let lastError: unknown;
		for (let attempt = 0; attempt <= retries; attempt++) {
			try {
				return await fn();
			} catch (error) {
				lastError = error;
				if (attempt < retries) {
					const backoff = delayMs * 2 ** attempt;
					console.log(
						`Proxy request failed (attempt ${attempt + 1}/${retries + 1}), retrying in ${backoff}ms:`,
						error,
					);
					await new Promise((resolve) => setTimeout(resolve, backoff));
				}
			}
		}
		throw lastError;
	}

	async loadExpectations(
		folderName: string,
		options: {
			strictBodyMatching?: boolean;
			partialBodyMatching?: boolean;
			sequential?: boolean;
			repeatLastResponse?: boolean;
			filter?: (expectation: Expectation, fileName: string) => boolean;
			transform?: (expectation: Expectation, fileName: string) => Expectation;
		} = {},
	): Promise<void> {
		try {
			const targetDir = join(this.expectationsDir, folderName);
			let files: string[];
			try {
				files = await fs.readdir(targetDir);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					console.log(`No expectations directory: ${targetDir}, skipping`);
					return;
				}
				throw error;
			}
			const jsonFiles = files.filter((file) => file.endsWith('.json')).sort();
			const expectations: Expectation[] = [];

			for (const file of jsonFiles) {
				try {
					const filePath = join(targetDir, file);
					const fileContent = await fs.readFile(filePath, 'utf8');
					const expectation = JSON.parse(fileContent) as Expectation;

					if (
						options.strictBodyMatching &&
						expectation.httpRequest &&
						'body' in expectation.httpRequest
					) {
						(expectation.httpRequest as { body: { matchType: string } }).body.matchType = 'STRICT';
					}

					if (
						options.partialBodyMatching &&
						expectation.httpRequest &&
						'body' in expectation.httpRequest
					) {
						(expectation.httpRequest as { body: { matchType: string } }).body.matchType =
							'ONLY_MATCHING_FIELDS';
					}

					if (options.filter && !options.filter(expectation, file)) {
						continue;
					}

					if (options.sequential) {
						expectation.times = { remainingTimes: 1 };
					}

					expectations.push(options.transform?.(expectation, file) ?? expectation);
				} catch (parseError) {
					console.log(`Error parsing expectation from ${file}:`, parseError);
				}
			}

			// In sequential mode, make the last LLM expectation unlimited so it
			// acts as a fallback — returning the same final response for any extra
			// calls caused by tool execution divergence during replay.
			if (options.sequential && options.repeatLastResponse !== false && expectations.length > 0) {
				for (let i = expectations.length - 1; i >= 0; i--) {
					const path = (expectations[i].httpRequest as { path?: string })?.path;
					if (path === '/v1/messages') {
						expectations[i].times = { unlimited: true };
						break;
					}
				}
			}

			if (expectations.length > 0) {
				console.log('Loading expectations:', expectations.length);
				await this.withRetry(async () => await this.client.mockAnyResponse(expectations));
			}
		} catch (error) {
			console.log('Error loading expectations:', error);
			throw error;
		}
	}

	/**
	 * Install a catch-all so unmatched requests to the given paths return a clear
	 * error instead of being silently forwarded to the real upstream API.
	 *
	 * MockServer runs as a forward proxy, so a request with no matching
	 * expectation is proxied to the real host — turning a drifted recording into a
	 * cryptic upstream error (e.g. Anthropic's "invalid x-api-key"). This guard
	 * matches at a very low priority, so it only fires when no recorded
	 * expectation matched, and returns an error whose message names the real
	 * problem. A 4xx status avoids SDK retries and is surfaced to the caller.
	 *
	 * Only meaningful in replay mode. Do NOT install when recording: capturing
	 * live responses relies on the unmatched request reaching the real API.
	 */
	async failOnUnmatched(paths: string[] = ['/v1/messages']): Promise<void> {
		const expectations: Expectation[] = paths.map((path) => ({
			priority: -1000,
			httpRequest: { path },
			httpResponse: {
				statusCode: 400,
				headers: { 'content-type': ['application/json'] },
				body: JSON.stringify({
					type: 'error',
					error: {
						type: 'invalid_request_error',
						message:
							`MockServer: no recorded expectation matched a request to "${path}". ` +
							'The live request body has drifted from the recordings (e.g. model, ' +
							'max_tokens, or tool changes). Re-record the expectations instead of ' +
							'forwarding to the real API.',
					},
				}),
			},
		}));
		await this.withRetry(async () => await this.client.mockAnyResponse(expectations));
	}

	async createExpectation(expectation: ProxyServerExpectation): Promise<RequestResponse> {
		try {
			return await this.client.mockAnyResponse({
				httpRequest: expectation.httpRequest,
				httpResponse: expectation.httpResponse,
				times: expectation.times,
			});
		} catch (error) {
			throw new Error(
				`Failed to create expectation: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	async verifyRequest(request: RequestDefinition, numberOfRequests: number): Promise<boolean> {
		try {
			await this.client.verify(request, numberOfRequests, numberOfRequests);
			return true;
		} catch (error) {
			console.log('error', error);
			return false;
		}
	}

	async clearAllExpectations(): Promise<void> {
		try {
			await this.withRetry(async () => await this.client.clear('', 'ALL'));
		} catch (error) {
			throw new Error(`Failed to clear ProxyServer: ${JSON.stringify(error)}`);
		}
	}

	async reset(): Promise<void> {
		try {
			await this.withRetry(async () => await this.client.reset());
		} catch (error) {
			throw new Error(`Failed to reset ProxyServer: ${JSON.stringify(error)}`);
		}
	}

	async createGetExpectation(
		path: string,
		responseBody: unknown,
		queryParams?: Record<string, string>,
		statusCode: number = 200,
	): Promise<RequestResponse> {
		const queryStringParameters = queryParams
			? Object.entries(queryParams).reduce<Record<string, string[]>>((acc, [key, value]) => {
					acc[key] = [value];
					return acc;
				}, {})
			: undefined;

		return await this.createExpectation({
			httpRequest: {
				method: 'GET',
				path,
				...(queryStringParameters && { queryStringParameters }),
			},
			httpResponse: {
				statusCode,
				headers: {
					'Content-Type': ['application/json'],
				},
				body: JSON.stringify(responseBody),
			},
		});
	}

	async getMockedEndpoint(path: string): Promise<Response> {
		return await fetch(`${this.url}${path}`);
	}

	async wasRequestMade(request: RequestDefinition, numberOfRequests = 1): Promise<boolean> {
		return await this.verifyRequest(request, numberOfRequests);
	}

	async getAllRequestsMade(): Promise<RequestMade[]> {
		// @ts-expect-error mockserver types seem to be messed up
		return await this.client.retrieveRecordedRequestsAndResponses('');
	}

	/** Includes requests whose delayed response is still pending. */
	async getReceivedRequests(path: string): Promise<HttpRequest[]> {
		return await this.client.retrieveRecordedRequests({ path });
	}

	async recordExpectations(
		folderName: string,
		options?: {
			pathOrRequestDefinition?: PathOrRequestDefinition;
			host?: string;
			dedupe?: boolean;
			raw?: boolean;
			clearDir?: boolean;
			filter?: (expectation: Expectation) => boolean;
			transform?: (expectation: Expectation) => Expectation;
		},
	): Promise<void> {
		try {
			const recordedExpectations = await this.client.retrieveRecordedExpectations(
				options?.pathOrRequestDefinition,
			);

			const targetDir = join(this.expectationsDir, folderName);

			if (options?.clearDir) {
				await fs.rm(targetDir, { recursive: true, force: true });
			}

			if (recordedExpectations.length === 0) {
				return;
			}

			await fs.mkdir(targetDir, { recursive: true });
			const seenRequests = new Set<string>();

			for (const [index, expectation] of recordedExpectations.entries()) {
				if (
					!expectation.httpRequest ||
					!(
						'method' in expectation.httpRequest &&
						typeof expectation.httpRequest.method === 'string' &&
						typeof expectation.httpRequest.path === 'string'
					)
				) {
					continue;
				}

				const headers = (expectation.httpRequest.headers ?? {}) as Record<string, unknown>;
				const hostHeader = 'Host' in headers ? (headers.Host as string | string[]) : undefined;
				const hostName = Array.isArray(hostHeader) ? hostHeader[0] : (hostHeader ?? 'unknown-host');

				if (options?.host && typeof hostName === 'string' && !hostName.includes(options.host)) {
					continue;
				}

				const method = expectation.httpRequest.method;
				let requestForProcessing: Record<string, unknown> | HttpRequest;

				if (options?.raw) {
					requestForProcessing = expectation.httpRequest;
				} else {
					const cleanedRequest: Record<string, unknown> = {
						method: expectation.httpRequest.method,
						path: expectation.httpRequest.path,
					};

					if (method === 'GET') {
						if (expectation.httpRequest.queryStringParameters) {
							cleanedRequest.queryStringParameters = expectation.httpRequest.queryStringParameters;
						}
					} else if (method === 'POST' || method === 'PUT') {
						if (expectation.httpRequest.body) {
							cleanedRequest.body = expectation.httpRequest.body;
						}
					}

					requestForProcessing = cleanedRequest;
				}

				if (options?.dedupe) {
					const dedupeKey = JSON.stringify(requestForProcessing);

					if (seenRequests.has(dedupeKey)) {
						continue;
					}

					seenRequests.add(dedupeKey);
				}

				let processedExpectation: Expectation = {
					...expectation,
					httpRequest: requestForProcessing,
					times: {
						unlimited: true,
					},
				};

				if (options?.filter && !options.filter(processedExpectation)) {
					continue;
				}

				if (options?.transform) {
					processedExpectation = options.transform(processedExpectation);
				}

				const hash = crypto
					.createHash('sha256')
					.update(JSON.stringify(requestForProcessing))
					.digest('hex')
					.substring(0, 8);

				const sequence = String(index).padStart(4, '0');
				const filename = `${sequence}-${Date.now()}-${hostName}-${method}-${expectation.httpRequest.path.replace(/[^a-zA-Z0-9]/g, '_')}-${hash}.json`;
				processedExpectation.id = filename;
				const filePath = join(targetDir, filename);

				await fs.writeFile(filePath, JSON.stringify(processedExpectation, null, 2));
			}
		} catch (error) {
			throw new Error(`Failed to record expectations: ${JSON.stringify(error)}`);
		}
	}

	async getActiveExpectations() {
		return await this.client.retrieveActiveExpectations({ method: 'GET' });
	}
}

export function createProxyHelper(ctx: HelperContext): ProxyServer {
	const result = ctx.serviceResults.proxy as ProxyResult | undefined;
	if (!result) {
		throw new Error('Proxy service not found in context');
	}
	const url = `http://${result.container.getHost()}:${result.container.getMappedPort(PORT)}`;
	return new ProxyServer(url);
}

declare module './types' {
	interface ServiceHelpers {
		proxy: ProxyServer;
		mockServer: ReturnType<typeof createMockServerHelper>;
	}
}
