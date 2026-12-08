const { mockState, sentryCaptureException } = vi.hoisted(() => ({
	mockState: { inTest: true },
	sentryCaptureException: vi.fn(),
}));

vi.mock('@n8n/backend-common', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/backend-common')>();
	return {
		...actual,
		get inTest() {
			return mockState.inTest;
		},
	};
});

vi.mock('@sentry/node', () => {
	const createErrorHandler =
		() => (error: unknown, _req: unknown, _res: unknown, next: (err?: unknown) => void) => {
			sentryCaptureException(error);
			next(error);
		};
	return {
		expressErrorHandler: vi.fn(createErrorHandler),
		setupExpressErrorHandler: vi.fn((app: { use: (fn: unknown) => void }) => {
			app.use((_req: unknown, _res: unknown, next: () => void) => next());
			app.use(createErrorHandler());
		}),
	};
});

import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import type { ErrorReporter } from 'n8n-core';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import request from 'supertest';
import { mock, type MockProxy } from 'vitest-mock-extended';
import type { Server as WSServer, WebSocket } from 'ws';

import type { TaskBrokerAuthController } from '@/task-runners/task-broker/auth/task-broker-auth.controller';
import { TaskBrokerServer } from '@/task-runners/task-broker/task-broker-server';
import type { TaskBrokerServerInitRequest } from '@/task-runners/task-broker/task-broker-types';
import type { TaskBrokerWsServer } from '@/task-runners/task-broker/task-broker-ws-server';

describe('TaskBrokerServer', () => {
	const createServer = (overrides?: {
		authController?: TaskBrokerAuthController;
		logger?: Logger;
		port?: number;
		sentryDsn?: string;
		errorReporter?: MockProxy<ErrorReporter>;
	}) => {
		const authController = overrides?.authController ?? mock<TaskBrokerAuthController>();
		const taskBrokerWsServer = mock<TaskBrokerWsServer>();
		const errorReporter = overrides?.errorReporter ?? mock<ErrorReporter>();

		const server = new TaskBrokerServer(
			overrides?.logger ?? mock<Logger>(),
			mock<GlobalConfig>({
				taskRunners: {
					path: '/runners',
					authToken: 'token',
					port: overrides?.port ?? 0,
					listenAddress: '127.0.0.1',
				},
				endpoints: { health: '/health' },
				sentry: { backendDsn: overrides?.sentryDsn ?? '' },
			}),
			authController,
			taskBrokerWsServer,
			errorReporter,
		);

		return { server, authController, taskBrokerWsServer, errorReporter };
	};

	describe('start', () => {
		let server: TaskBrokerServer | undefined;
		let occupyingServer: Server | undefined;

		afterEach(async () => {
			await server?.stop();
			occupyingServer?.close();
			server = undefined;
			occupyingServer = undefined;
		});

		it('should listen on an OS-assigned port when the configured port is 0', async () => {
			({ server } = createServer({ port: 0 }));

			await server.start();

			expect(server.port).toBeGreaterThan(0);
			await request(`http://127.0.0.1:${server.port}`)
				.get('/healthz')
				.expect(200, { status: 'ok' });
		});

		it('should reject when the configured port is already in use', async () => {
			occupyingServer = createHttpServer().listen(0, '127.0.0.1');
			await once(occupyingServer, 'listening');
			const address = occupyingServer.address();
			assert(address && typeof address !== 'string');
			({ server } = createServer({ port: address.port }));

			await expect(server.start()).rejects.toMatchObject({ code: 'EADDRINUSE' });
		});
	});

	describe('GET /healthz', () => {
		it('should return 200 regardless of N8N_ENDPOINT_HEALTH', async () => {
			const { server } = createServer();

			// @ts-expect-error Private method
			server.setupCommonMiddlewares();
			// @ts-expect-error Private method
			server.configureRoutes();

			await request(server.app).get('/healthz').expect(200, { status: 'ok' });
		});
	});

	describe('handleUpgradeRequest', () => {
		const createSocket = () => {
			const socket = mock<Socket>();
			socket.write.mockReturnValue(true);
			return socket;
		};

		it('should return 404 when path does not match', async () => {
			const { server } = createServer();
			const socket = createSocket();

			// @ts-expect-error Private property
			await server.handleUpgradeRequest(
				mock<TaskBrokerServerInitRequest>({ url: '/wrong-path' }),
				socket,
				Buffer.from(''),
			);

			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 404 Not Found\r\n\r\n');
			expect(socket.destroy).toHaveBeenCalled();
		});

		it('should return 401 when auth validation fails with 401', async () => {
			const authController = mock<TaskBrokerAuthController>();
			authController.validateUpgradeRequest.mockResolvedValue({
				isValid: false,
				statusCode: 401,
				reason: 'missing or invalid Authorization header',
			});

			const { server } = createServer({ authController });
			const socket = createSocket();

			// @ts-expect-error Private property - set wsServer to simulate started server
			server.wsServer = mock<WSServer>();

			// @ts-expect-error Private property
			await server.handleUpgradeRequest(
				mock<TaskBrokerServerInitRequest>({ url: '/runners/_ws?id=runner1', headers: {} }),
				socket,
				Buffer.from(''),
			);

			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
			expect(socket.destroy).toHaveBeenCalled();
		});

		it('should return 403 when grant token is invalid', async () => {
			const authController = mock<TaskBrokerAuthController>();
			authController.validateUpgradeRequest.mockResolvedValue({
				isValid: false,
				statusCode: 403,
				reason: 'invalid or expired grant token',
			});

			const { server } = createServer({ authController });
			const socket = createSocket();

			// @ts-expect-error Private property
			server.wsServer = mock<WSServer>();

			// @ts-expect-error Private property
			await server.handleUpgradeRequest(
				mock<TaskBrokerServerInitRequest>({
					url: '/runners/_ws?id=runner1',
					headers: { authorization: 'Bearer invalid-token' },
				}),
				socket,
				Buffer.from(''),
			);

			expect(authController.validateUpgradeRequest).toHaveBeenCalledWith('Bearer invalid-token');
			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 403 Forbidden\r\n\r\n');
			expect(socket.destroy).toHaveBeenCalled();
		});

		it('should return 429 when rate limit is exceeded', async () => {
			const authController = mock<TaskBrokerAuthController>();
			authController.validateUpgradeRequest.mockResolvedValue({
				isValid: false,
				statusCode: 401,
				reason: 'missing or invalid Authorization header',
			});

			const { server } = createServer({ authController });
			const wsServerMock = mock<WSServer>();

			// @ts-expect-error Private property
			server.wsServer = wsServerMock;

			// Send 5 requests (the limit)
			for (let i = 0; i < 5; i++) {
				const socket = createSocket();
				// @ts-expect-error Private property
				await server.handleUpgradeRequest(
					mock<TaskBrokerServerInitRequest>({
						url: '/runners/_ws?id=runner1',
						headers: {},
					}),
					socket,
					Buffer.from(''),
				);
				// These should fail auth (401), not rate limit
				expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 401 Unauthorized\r\n\r\n');
			}

			// 6th should be rate limited
			const socket = createSocket();
			// @ts-expect-error Private property
			await server.handleUpgradeRequest(
				mock<TaskBrokerServerInitRequest>({
					url: '/runners/_ws?id=runner1',
					headers: {},
				}),
				socket,
				Buffer.from(''),
			);
			expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 429 Too Many Requests\r\n\r\n');
			expect(socket.destroy).toHaveBeenCalled();
		});

		it('should proceed with upgrade when grant token is valid', async () => {
			const authController = mock<TaskBrokerAuthController>();
			authController.validateUpgradeRequest.mockResolvedValue({
				isValid: true,
				statusCode: 200,
			});

			const { server, taskBrokerWsServer } = createServer({ authController });
			const socket = createSocket();

			const wsServerMock = mock<WSServer>();
			const mockWs = mock<WebSocket>();
			wsServerMock.handleUpgrade.mockImplementation(
				(_req: unknown, _socket: unknown, _head: unknown, cb: (ws: WebSocket) => void) => {
					cb(mockWs);
				},
			);

			// @ts-expect-error Private property
			server.wsServer = wsServerMock;

			// @ts-expect-error Private property
			await server.handleUpgradeRequest(
				mock<TaskBrokerServerInitRequest>({
					url: '/runners/_ws?id=runner1',
					headers: { authorization: 'Bearer valid-token' },
				}),
				socket,
				Buffer.from(''),
			);

			expect(authController.validateUpgradeRequest).toHaveBeenCalledWith('Bearer valid-token');
			expect(wsServerMock.handleUpgrade).toHaveBeenCalled();
			expect(taskBrokerWsServer.add).toHaveBeenCalledWith('runner1', mockWs);
			expect(socket.destroy).not.toHaveBeenCalled();
		});

		describe('runner ID', () => {
			const upgradeWith = async (
				reportedRunnerId: string,
				boundRunnerId?: string,
				logger = mock<Logger>(),
			) => {
				const authController = mock<TaskBrokerAuthController>();
				authController.validateUpgradeRequest.mockResolvedValue({
					isValid: true,
					statusCode: 200,
					boundRunnerId,
				});

				const { server, taskBrokerWsServer } = createServer({ authController, logger });
				const mockWs = mock<WebSocket>();
				const wsServerMock = mock<WSServer>();
				wsServerMock.handleUpgrade.mockImplementation(
					(_req: unknown, _socket: unknown, _head: unknown, cb: (ws: WebSocket) => void) => {
						cb(mockWs);
					},
				);

				// @ts-expect-error Private property
				server.wsServer = wsServerMock;

				// @ts-expect-error Private property
				await server.handleUpgradeRequest(
					mock<TaskBrokerServerInitRequest>({
						url: `/runners/_ws?id=${reportedRunnerId}`,
						headers: { authorization: 'Bearer valid-token' },
					}),
					createSocket(),
					Buffer.from(''),
				);

				return { taskBrokerWsServer, mockWs, logger };
			};

			it('should register under the ID bound to the grant token', async () => {
				const { taskBrokerWsServer, mockWs } = await upgradeWith('assigned-1', 'assigned-1');

				expect(taskBrokerWsServer.add).toHaveBeenCalledWith('assigned-1', mockWs);
			});

			it('should prefer the bound ID over a self-assigned one and warn', async () => {
				const { taskBrokerWsServer, mockWs, logger } = await upgradeWith(
					'self-assigned',
					'assigned-1',
				);

				expect(taskBrokerWsServer.add).toHaveBeenCalledWith('assigned-1', mockWs);
				expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('N8N_RUNNERS_ID'));
			});

			it('should fall back to the reported ID when the token binds none', async () => {
				const { taskBrokerWsServer, mockWs, logger } = await upgradeWith('external-1', undefined);

				expect(taskBrokerWsServer.add).toHaveBeenCalledWith('external-1', mockWs);
				expect(logger.warn).not.toHaveBeenCalled();
			});
		});

		describe('unexpected errors', () => {
			it('should strip query parameters from requestUrl before reporting and return 500', async () => {
				const unexpectedError = new Error('Unexpected auth controller failure');
				const authController = mock<TaskBrokerAuthController>();
				authController.validateUpgradeRequest.mockRejectedValueOnce(unexpectedError);

				const { server, errorReporter } = createServer({ authController });
				const socket = createSocket();

				// @ts-expect-error Private property
				server.wsServer = mock<WSServer>();

				// @ts-expect-error Private property
				await server.handleUpgradeRequest(
					mock<TaskBrokerServerInitRequest>({
						url: '/runners/_ws?id=runner1&token=secret-query-token&email=alice@example.com',
						headers: { authorization: 'Bearer valid-token' },
					}),
					socket,
					Buffer.from(''),
				);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				expect(errorReporter.error).toHaveBeenCalledWith(unexpectedError, {
					extra: { requestUrl: '/runners/_ws' },
				});

				const serializedCalls = JSON.stringify(errorReporter.error.mock.calls);
				expect(serializedCalls).not.toContain('secret-query-token');
				expect(serializedCalls).not.toContain('alice@example.com');
				expect(serializedCalls).not.toContain('runner1');
				expect(serializedCalls).not.toContain('?');

				expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 500 Internal Server Error\r\n\r\n');
				expect(socket.destroy).toHaveBeenCalled();
			});

			it('should omit requestUrl when request.url is malformed and still report the 500 error', async () => {
				const { server, errorReporter } = createServer();
				const socket = createSocket();

				// @ts-expect-error Private property
				await server.handleUpgradeRequest(
					mock<TaskBrokerServerInitRequest>({
						url: 'http://[invalid/runners/_ws?token=secret-query-token',
						headers: {},
					}),
					socket,
					Buffer.from(''),
				);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				expect(errorReporter.error).toHaveBeenCalledWith(expect.any(Error), {
					extra: {},
				});
				const serializedOptions = JSON.stringify(errorReporter.error.mock.calls[0][1]);
				expect(serializedOptions).not.toContain('secret-query-token');
				expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 500 Internal Server Error\r\n\r\n');
				expect(socket.destroy).toHaveBeenCalled();
			});

			it('should omit requestUrl when request.url is undefined and still report the 500 error', async () => {
				const { server, errorReporter } = createServer();
				const socket = createSocket();

				// @ts-expect-error Private property
				await server.handleUpgradeRequest(
					mock<TaskBrokerServerInitRequest>({
						url: undefined,
						headers: {},
					}),
					socket,
					Buffer.from(''),
				);

				expect(errorReporter.error).toHaveBeenCalledTimes(1);
				expect(errorReporter.error).toHaveBeenCalledWith(expect.any(Error), {
					extra: {},
				});
				expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 500 Internal Server Error\r\n\r\n');
				expect(socket.destroy).toHaveBeenCalled();
			});
		});
	});

	describe('Sentry Express error handler', () => {
		let server: TaskBrokerServer | undefined;

		beforeEach(() => {
			vi.clearAllMocks();
			mockState.inTest = false;
		});

		afterEach(async () => {
			await server?.stop();
			server = undefined;
			mockState.inTest = true;
		});

		it('excludes 4xx bodyParser errors from Sentry reporting', async () => {
			({ server } = createServer({ sentryDsn: 'https://key@sentry.io/1' }));
			await server.start();

			await request(`http://127.0.0.1:${server.port}`)
				.post('/runners/auth')
				.set('Content-Type', 'application/json')
				.send('{not-valid-json');

			expect(sentryCaptureException).not.toHaveBeenCalled();
		});

		it('captures genuine unhandled 5xx middleware errors after middlewares and routes', async () => {
			({ server } = createServer({ sentryDsn: 'https://key@sentry.io/1' }));
			await server.start();

			const response = await request(`http://127.0.0.1:${server.port}`)
				.post('/runners/auth')
				.set('Content-Encoding', 'gzip')
				.set('Content-Type', 'application/json')
				.send('not-valid-gzip-bytes');

			expect(response.status).toBe(500);
			expect(sentryCaptureException).toHaveBeenCalledTimes(1);
			expect(sentryCaptureException).toHaveBeenCalledWith(expect.any(Error));
		});

		it('does not attach the Sentry error handler when backendDsn is empty', async () => {
			({ server } = createServer({ sentryDsn: '' }));
			await server.start();

			const response = await request(`http://127.0.0.1:${server.port}`)
				.post('/runners/auth')
				.set('Content-Encoding', 'gzip')
				.set('Content-Type', 'application/json')
				.send('not-valid-gzip-bytes');

			expect(response.status).toBe(500);
			expect(sentryCaptureException).not.toHaveBeenCalled();
		});

		it('does not attach the Sentry error handler while running in test mode', async () => {
			mockState.inTest = true;
			({ server } = createServer({ sentryDsn: 'https://key@sentry.io/1' }));
			await server.start();

			const response = await request(`http://127.0.0.1:${server.port}`)
				.post('/runners/auth')
				.set('Content-Encoding', 'gzip')
				.set('Content-Type', 'application/json')
				.send('not-valid-gzip-bytes');

			expect(response.status).toBe(500);
			expect(sentryCaptureException).not.toHaveBeenCalled();
		});
	});
});
