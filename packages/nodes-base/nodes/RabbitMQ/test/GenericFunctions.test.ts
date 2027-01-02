import type { Channel, Connection, ConsumeMessage, Message } from 'amqplib';
import { mock, mockDeep } from 'vitest-mock-extended';
import type {
	IExecuteResponsePromiseData,
	INode,
	IRun,
	ITriggerFunctions,
	IWorkflowMetadata,
} from 'n8n-workflow';

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('amqplib', () => ({ connect }));

const mockChannel = mock<Channel>();
const mockConnection = mock<Connection>({ createChannel: async () => mockChannel });
mockChannel.connection = mockConnection;
connect.mockReturnValue(mockConnection);

import {
	parseMessage,
	parseAssertOptionArguments,
	rabbitmqConnect,
	rabbitmqConnectExchange,
	rabbitmqConnectQueue,
	rabbitmqCreateChannel,
	MessageTracker,
	handleMessage,
} from '../GenericFunctions';
import type { Options, TriggerOptions } from '../types';

describe('RabbitMQ GenericFunctions', () => {
	const credentials = {
		hostname: 'some.host',
		port: 5672,
		username: 'user',
		password: 'pass',
		vhost: '/',
	};
	const context = mockDeep<ITriggerFunctions>();

	beforeEach(() => {
		vi.clearAllMocks();
		connect.mockReturnValue(mockConnection);
	});

	describe('parseMessage', () => {
		const helpers = mock<ITriggerFunctions['helpers']>();

		it('should handle binary data', async () => {
			const message = mock<Message>();
			const content = Buffer.from('test');
			message.content = content;
			const options = mock<TriggerOptions>({ contentIsBinary: true });
			helpers.prepareBinaryData.mockResolvedValue(mock());

			const item = await parseMessage(message, options, helpers);
			expect(item.json).toBe(message);
			expect(item.binary?.data).toBeDefined();
			expect(helpers.prepareBinaryData).toHaveBeenCalledWith(content);
			expect(message.content).toBeUndefined();
		});

		it('should handle JSON data', async () => {
			const message = mock<Message>();
			const content = Buffer.from(JSON.stringify({ test: 'test' }));
			message.content = content;
			const options = mock<TriggerOptions>({
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			});

			const item = await parseMessage(message, options, helpers);
			expect(item.json).toBe(message);
			expect(item.binary).toBeUndefined();
			expect(helpers.prepareBinaryData).not.toHaveBeenCalled();
			expect(message.content).toEqual({ test: 'test' });
		});

		it('should return only content, when requested', async () => {
			const message = mock<Message>();
			const content = Buffer.from(JSON.stringify({ test: 'test' }));
			message.content = content;
			const options = mock<TriggerOptions>({
				contentIsBinary: false,
				jsonParseBody: false,
				onlyContent: true,
			});

			const item = await parseMessage(message, options, helpers);
			expect(item.json).toBe(content.toString());
			expect(item.binary).toBeUndefined();
			expect(helpers.prepareBinaryData).not.toHaveBeenCalled();
			expect(message.content).toEqual(content);
		});
	});

	describe('rabbitmqConnect', () => {
		it('should connect to RabbitMQ', async () => {
			const connection = await rabbitmqConnect({ ...credentials, ssl: false });
			expect(connect).toHaveBeenCalledWith(credentials, {});
			expect(connection).toBe(mockConnection);
		});

		it('should connect to RabbitMQ over SSL', async () => {
			const connection = await rabbitmqConnect({
				...credentials,
				ssl: true,
				ca: 'ca',
				passwordless: false,
			});
			expect(connect).toHaveBeenCalledWith(
				{ ...credentials, protocol: 'amqps' },
				{ ca: [Buffer.from('ca')] },
			);
			expect(connection).toBe(mockConnection);
		});
	});

	describe('rabbitmqCreateChannel', () => {
		it('should create a channel', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const channel = await rabbitmqCreateChannel.call(context);
			expect(channel).toBe(mockChannel);
		});
	});

	describe('rabbitmqConnectQueue', () => {
		it('should assert a queue', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options: TriggerOptions = {
				assertQueue: true,
				durable: false,
				autoDelete: false,
				exclusive: false,
				arguments: { argument: [] },
				headers: { header: [] },
				assertExchange: false,
				acknowledge: 'immediately',
				parallelMessages: 1,
				binding: { bindings: [] },
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			};
			await rabbitmqConnectQueue.call(context, 'queue', options);

			expect(mockChannel.assertQueue).toHaveBeenCalledWith('queue', {
				durable: false,
				autoDelete: false,
				exclusive: false,
				arguments: {},
			});
			expect(mockChannel.checkQueue).not.toHaveBeenCalled();
			expect(mockChannel.bindQueue).not.toHaveBeenCalled();
		});

		it('should check a queue', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options: TriggerOptions = {
				assertQueue: false,
				durable: false,
				autoDelete: false,
				exclusive: false,
				arguments: { argument: [] },
				headers: { header: [] },
				assertExchange: false,
				acknowledge: 'immediately',
				parallelMessages: 1,
				binding: { bindings: [] },
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			};
			await rabbitmqConnectQueue.call(context, 'queue', options);

			expect(mockChannel.assertQueue).not.toHaveBeenCalled();
			expect(mockChannel.checkQueue).toHaveBeenCalledWith('queue');
			expect(mockChannel.bindQueue).not.toHaveBeenCalled();
		});

		it('should await queue bindings sequentially before returning the channel', async () => {
			context.getCredentials.mockResolvedValue(credentials);

			let resolveFirstBind: (value?: unknown) => void = () => {};
			const firstBindPromise = new Promise((resolve) => {
				resolveFirstBind = resolve;
			});

			let resolveSecondBind: (value?: unknown) => void = () => {};
			const secondBindPromise = new Promise((resolve) => {
				resolveSecondBind = resolve;
			});

			let secondBindStarted = false;
			let connectQueueFinished = false;

			mockChannel.bindQueue.mockImplementation(async (_queue, exchange) => {
				if (exchange === 'exchange-1') {
					await firstBindPromise;
					return {} as never;
				}
				if (exchange === 'exchange-2') {
					secondBindStarted = true;
					await secondBindPromise;
					return {} as never;
				}
				return {} as never;
			});

			const bindings = [
				{ exchange: 'exchange-1', routingKey: 'key-1' },
				{ exchange: 'exchange-2', routingKey: 'key-2' },
			];
			const options = mock<TriggerOptions>({
				assertQueue: true,
				binding: { bindings },
			});

			const connectPromise = rabbitmqConnectQueue.call(context, 'queue', options).then((ch) => {
				connectQueueFinished = true;
				return ch;
			});

			// Yield event loop
			await new Promise((resolve) => setTimeout(resolve, 0));

			// First binding should have been called, but second must not start yet
			expect(mockChannel.bindQueue).toHaveBeenCalledTimes(1);
			expect(mockChannel.bindQueue).toHaveBeenCalledWith('queue', 'exchange-1', 'key-1');
			expect(secondBindStarted).toBe(false);
			expect(connectQueueFinished).toBe(false);

			// Resolve first binding
			resolveFirstBind();
			await new Promise((resolve) => setTimeout(resolve, 0));

			// Second binding should now have started
			expect(mockChannel.bindQueue).toHaveBeenCalledTimes(2);
			expect(mockChannel.bindQueue).toHaveBeenNthCalledWith(2, 'queue', 'exchange-2', 'key-2');
			expect(secondBindStarted).toBe(true);
			expect(connectQueueFinished).toBe(false);

			// Resolve second binding
			resolveSecondBind();
			const channel = await connectPromise;

			// Channel should now be returned
			expect(connectQueueFinished).toBe(true);
			expect(channel).toBe(mockChannel);
		});

		it('should reject when a queue binding fails', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const bindings = [{ exchange: 'bad-exchange', routingKey: 'key-1' }];
			const options = mock<TriggerOptions>({
				assertQueue: true,
				binding: { bindings },
			});
			mockChannel.bindQueue.mockRejectedValueOnce(new Error('Channel closed: exchange not found'));

			await expect(rabbitmqConnectQueue.call(context, 'queue', options)).rejects.toThrow(
				'Channel closed: exchange not found',
			);
		});
	});

	describe('parseAssertOptionArguments', () => {
		it('should return empty object when no arguments provided', () => {
			const options: Options = {
				autoDelete: false,
				assertExchange: false,
				assertQueue: true,
				durable: true,
				exclusive: false,
				arguments: { argument: [] },
				headers: { header: [] },
			};
			const result = parseAssertOptionArguments(options);
			expect(result).toEqual({});
		});

		it('should parse arguments from options', () => {
			const options: Options = {
				autoDelete: false,
				assertExchange: false,
				assertQueue: true,
				durable: true,
				exclusive: false,
				arguments: {
					argument: [{ key: 'x-queue-type', value: 'quorum' }],
				},
				headers: { header: [] },
			};
			const result = parseAssertOptionArguments(options);
			expect(result).toEqual({
				'x-queue-type': 'quorum',
			});
		});

		it('should ignore arguments with empty key', () => {
			const options: Options = {
				autoDelete: false,
				assertExchange: false,
				assertQueue: true,
				durable: true,
				exclusive: false,
				arguments: {
					argument: [
						{ key: 'valid-key', value: 'value' },
						{ key: '', value: 'ignored' },
					],
				},
				headers: { header: [] },
			};
			const result = parseAssertOptionArguments(options);
			expect(result).toEqual({
				'valid-key': 'value',
			});
		});
	});

	describe('rabbitmqConnectQueue with assertOptions', () => {
		beforeEach(() => {
			vi.clearAllMocks();
			connect.mockReturnValue(mockConnection);
			mockChannel.assertQueue.mockResolvedValue({
				queue: 'test-queue',
				messageCount: 0,
				consumerCount: 0,
			});
		});

		it('should call assertQueue with proper assertOptions including durable, autoDelete, exclusive, and arguments', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options: TriggerOptions = {
				assertQueue: true,
				durable: true,
				autoDelete: false,
				exclusive: false,
				arguments: {
					argument: [{ key: 'x-queue-type', value: 'quorum' }],
				},
				headers: { header: [] },
				assertExchange: false,
				acknowledge: 'immediately',
				parallelMessages: 1,
				binding: { bindings: [] },
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			};
			await rabbitmqConnectQueue.call(context, 'test-queue', options);

			expect(mockChannel.assertQueue).toHaveBeenCalledWith('test-queue', {
				durable: true,
				autoDelete: false,
				exclusive: false,
				arguments: { 'x-queue-type': 'quorum' },
			});
		});

		it('should succeed when queue exists with same arguments (no PRECONDITION_FAILED)', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options: TriggerOptions = {
				assertQueue: true,
				durable: true,
				autoDelete: false,
				exclusive: false,
				arguments: {
					argument: [{ key: 'x-queue-type', value: 'quorum' }],
				},
				headers: { header: [] },
				assertExchange: false,
				acknowledge: 'immediately',
				parallelMessages: 1,
				binding: { bindings: [] },
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			};

			// Mock successful assertQueue (queue exists with same args)
			mockChannel.assertQueue.mockResolvedValue({
				queue: 'test-queue',
				messageCount: 0,
				consumerCount: 0,
			});

			await expect(
				rabbitmqConnectQueue.call(context, 'test-queue', options),
			).resolves.toBeDefined();

			expect(mockChannel.assertQueue).toHaveBeenCalledWith('test-queue', {
				durable: true,
				autoDelete: false,
				exclusive: false,
				arguments: { 'x-queue-type': 'quorum' },
			});
		});

		it('should rethrow other errors from assertQueue', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options: TriggerOptions = {
				assertQueue: true,
				durable: true,
				autoDelete: false,
				exclusive: false,
				arguments: { argument: [] },
				headers: { header: [] },
				assertExchange: false,
				acknowledge: 'immediately',
				parallelMessages: 1,
				binding: { bindings: [] },
				contentIsBinary: false,
				jsonParseBody: true,
				onlyContent: false,
			};

			const error = new Error('Connection closed');
			mockChannel.assertQueue.mockRejectedValue(error);

			await expect(rabbitmqConnectQueue.call(context, 'test-queue', options)).rejects.toThrow(
				'Connection closed',
			);
		});
	});

	describe('rabbitmqConnectExchange', () => {
		it('should assert a queue', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			context.getNodeParameter.calledWith('exchangeType', 0).mockReturnValue('topic');
			const options = mock<TriggerOptions>({ assertExchange: true });
			await rabbitmqConnectExchange.call(context, 'exchange', options);

			expect(mockChannel.assertExchange).toHaveBeenCalledWith('exchange', 'topic', options);
			expect(mockChannel.checkExchange).not.toHaveBeenCalled();
		});

		it('should check a queue', async () => {
			context.getCredentials.mockResolvedValue(credentials);
			const options = mock<TriggerOptions>({ assertExchange: false });
			await rabbitmqConnectExchange.call(context, 'exchange', options);

			expect(mockChannel.assertExchange).not.toHaveBeenCalled();
			expect(mockChannel.checkExchange).toHaveBeenCalledWith('exchange');
		});
	});

	describe('MessageTracker', () => {
		let messageTracker: MessageTracker;

		beforeEach(() => {
			messageTracker = new MessageTracker();
		});

		it('should track received messages', () => {
			const message = { fields: { deliveryTag: 1 } } as ConsumeMessage;
			messageTracker.received(message);
			expect(messageTracker.messages).toContain(1);
		});

		it('should track answered messages', () => {
			const message = { fields: { deliveryTag: 1 } } as ConsumeMessage;
			messageTracker.received(message);
			messageTracker.answered(message);
			expect(messageTracker.messages).not.toContain(1);
		});

		it('should return the number of unanswered messages', () => {
			const message = { fields: { deliveryTag: 1 } } as ConsumeMessage;
			messageTracker.received(message);
			expect(messageTracker.unansweredMessages()).toBe(1);
		});

		it('should close the channel and connection', async () => {
			await messageTracker.closeChannel(mockChannel, 'consumerTag');

			expect(mockChannel.cancel).toHaveBeenCalledWith('consumerTag');
			expect(mockChannel.close).toHaveBeenCalled();
			expect(mockConnection.close).toHaveBeenCalled();
		});
	});

	describe('handleMessage', () => {
		const mockChannel = mockDeep<Channel>();
		const messageTracker = mock<MessageTracker>();
		const message = {
			content: {
				foo: 'bar',
			},
		} as unknown as Message;
		const item = { json: message };
		const options = {} as TriggerOptions;

		it('should ack a message with "acknowledgeMode" set to "immediately"', async () => {
			await handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'immediately',
				true,
				options,
			);

			expect(context.emit).toHaveBeenCalledWith([[item]], undefined, undefined);
			expect(mockChannel.ack).toHaveBeenCalledWith(message);
		});

		it('should ack a message with "acknowledgeMode" set to "executionFinishesSuccessfully"', async () => {
			let resolvePromise: (data: IRun) => void = () => {};
			const deferredPromise = {
				promise: new Promise<IRun>((resolve) => {
					resolvePromise = resolve;
				}),
				resolve: vi.fn(),
				reject: vi.fn(),
			};
			context.helpers.createDeferredPromise.mockReturnValue(deferredPromise);

			const handleMessagePromise = handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'executionFinishesSuccessfully',
				true,
				options,
			);

			await Promise.resolve(); // yield control to let handleMessage run

			expect(messageTracker.received).toHaveBeenCalledWith(message);
			expect(context.emit).toHaveBeenCalledWith([[item]], undefined, deferredPromise);
			expect(mockChannel.ack).not.toHaveBeenCalled();
			expect(messageTracker.answered).not.toHaveBeenCalled();

			resolvePromise({
				data: {
					resultData: {
						error: undefined,
					},
				},
			} as IRun);
			await handleMessagePromise;

			expect(mockChannel.ack).toHaveBeenCalledWith(message);
			expect(messageTracker.answered).toHaveBeenCalledWith(message);
		});

		it('should nack a message with "acknowledgeMode" set to "executionFinishesSuccessfully" when there is an error and no requeue', async () => {
			let resolvePromise: (data: IRun) => void = () => {};
			const deferredPromise = {
				promise: new Promise<IRun>((resolve) => {
					resolvePromise = resolve;
				}),
				resolve: vi.fn(),
				reject: vi.fn(),
			};
			context.helpers.createDeferredPromise.mockReturnValue(deferredPromise);

			const handleMessagePromise = handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'executionFinishesSuccessfully',
				false,
				options,
			);

			await Promise.resolve(); // yield control to let handleMessage run

			expect(messageTracker.received).toHaveBeenCalledWith(message);
			expect(context.emit).toHaveBeenCalledWith([[item]], undefined, deferredPromise);
			expect(mockChannel.nack).not.toHaveBeenCalled();
			expect(messageTracker.answered).not.toHaveBeenCalled();

			resolvePromise({
				data: {
					resultData: {
						error: new Error('Some error'),
					},
				},
			} as IRun);
			await handleMessagePromise;

			expect(mockChannel.nack).toHaveBeenCalledWith(message, false, false);
			expect(messageTracker.answered).toHaveBeenCalledWith(message);
		});

		it('should ack a message with "acknowledgeMode" set to "executionFinishes"', async () => {
			let resolvePromise: (data: IRun) => void = () => {};
			const deferredPromise = {
				promise: new Promise<IRun>((resolve) => {
					resolvePromise = resolve;
				}),
				resolve: vi.fn(),
				reject: vi.fn(),
			};
			context.helpers.createDeferredPromise.mockReturnValue(deferredPromise);

			const handleMessagePromise = handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'executionFinishes',
				true,
				options,
			);

			await Promise.resolve(); // yield control to let handleMessage run

			expect(messageTracker.received).toHaveBeenCalledWith(message);
			expect(context.emit).toHaveBeenCalledWith([[item]], undefined, deferredPromise);
			expect(mockChannel.ack).not.toHaveBeenCalled();
			expect(messageTracker.answered).not.toHaveBeenCalled();

			resolvePromise({
				data: {
					resultData: {
						error: undefined,
					},
				},
			} as IRun);
			await handleMessagePromise;

			expect(mockChannel.ack).toHaveBeenCalledWith(message);
			expect(messageTracker.answered).toHaveBeenCalledWith(message);
		});

		describe('acknowledgeMode = "laterMessageNode"', () => {
			const buildRunDeferred = () => {
				let resolvePromise: (data: IRun) => void = () => {};
				const deferred = {
					promise: new Promise<IRun>((resolve) => {
						resolvePromise = resolve;
					}),
					resolve: vi.fn(),
					reject: vi.fn(),
				};
				return { deferred, resolve: (data: IRun) => resolvePromise(data) };
			};

			const buildHookDeferred = () => {
				let resolvePromise: (data: IExecuteResponsePromiseData) => void = () => {};
				const deferred = {
					promise: new Promise<IExecuteResponsePromiseData>((resolve) => {
						resolvePromise = resolve;
					}),
					resolve: vi.fn(),
					reject: vi.fn(),
				};
				return {
					deferred,
					resolve: (data: IExecuteResponsePromiseData) => resolvePromise(data),
				};
			};

			it('should ack the message on a clean execution when Delete-from-Queue was not fired', async () => {
				// Simulates the engine's teardown: resolveExecutionResponsePromise
				// resolves the hook with an empty {}, then finalizeExecution
				// resolves the IRun with no error.
				const { deferred: hookDeferred, resolve: resolveHook } = buildHookDeferred();
				const { deferred: runDeferred, resolve: resolveRun } = buildRunDeferred();
				context.helpers.createDeferredPromise
					.mockReturnValueOnce(hookDeferred)
					.mockReturnValueOnce(runDeferred);

				const handleMessagePromise = handleMessage.call(
					context,
					message,
					mockChannel,
					messageTracker,
					'laterMessageNode',
					true,
					options,
				);

				await Promise.resolve();

				expect(messageTracker.received).toHaveBeenCalledWith(message);
				expect(context.emit).toHaveBeenCalledWith([[item]], hookDeferred, runDeferred);
				expect(mockChannel.ack).not.toHaveBeenCalled();
				expect(messageTracker.answered).not.toHaveBeenCalled();

				resolveHook({} as IExecuteResponsePromiseData);
				resolveRun({
					data: { resultData: { error: undefined } },
				} as IRun);
				await handleMessagePromise;

				expect(mockChannel.ack).toHaveBeenCalledWith(message);
				expect(mockChannel.nack).not.toHaveBeenCalled();
				expect(messageTracker.answered).toHaveBeenCalledWith(message);
			});

			it('should nack the message when the execution errors before the Delete-from-Queue node runs with requeue', async () => {
				// Real engine behavior on crash: resolveExecutionResponsePromise
				// resolves the hook with {} first, then finalizeExecution
				// resolves the IRun with the error. The hook payload shape is
				// the only reliable signal — empty {} means cleanup, so we must
				// fall through to the IRun and nack on error.
				const { deferred: hookDeferred, resolve: resolveHook } = buildHookDeferred();
				const { deferred: runDeferred, resolve: resolveRun } = buildRunDeferred();
				context.helpers.createDeferredPromise
					.mockReturnValueOnce(hookDeferred)
					.mockReturnValueOnce(runDeferred);

				const handleMessagePromise = handleMessage.call(
					context,
					message,
					mockChannel,
					messageTracker,
					'laterMessageNode',
					true,
					options,
				);

				await Promise.resolve();

				resolveHook({} as IExecuteResponsePromiseData);
				resolveRun({
					data: { resultData: { error: new Error('workflow crashed') } },
				} as IRun);
				await handleMessagePromise;

				expect(mockChannel.ack).not.toHaveBeenCalled();
				expect(mockChannel.nack).toHaveBeenCalledWith(message, false, true);
				expect(messageTracker.answered).toHaveBeenCalledWith(message);
			});

			it('should ack as soon as the Delete-from-Queue hook fires, without waiting for the full execution', async () => {
				// Happy path: sendResponse from the Delete-from-Queue node
				// resolves the hook with the item JSON mid-execution. Ack
				// immediately, don't wait for the IRun (downstream nodes may
				// still be running).
				const { deferred: hookDeferred, resolve: resolveHook } = buildHookDeferred();
				const { deferred: runDeferred } = buildRunDeferred();
				context.helpers.createDeferredPromise
					.mockReturnValueOnce(hookDeferred)
					.mockReturnValueOnce(runDeferred);

				const handleMessagePromise = handleMessage.call(
					context,
					message,
					mockChannel,
					messageTracker,
					'laterMessageNode',
					true,
					options,
				);

				await Promise.resolve();
				expect(mockChannel.ack).not.toHaveBeenCalled();

				resolveHook({ content: 'hello' } as unknown as IExecuteResponsePromiseData);
				await handleMessagePromise;

				expect(mockChannel.ack).toHaveBeenCalledWith(message);
				expect(mockChannel.nack).not.toHaveBeenCalled();
				expect(messageTracker.answered).toHaveBeenCalledWith(message);
			});

			it('should ack when Delete-from-Queue fired before the workflow errored', async () => {
				// At-least-once semantics: if the Delete-from-Queue node ran
				// (real sendResponse with a non-empty payload), the user's
				// intent was satisfied. A later crash in a downstream node
				// should still ack.
				const { deferred: hookDeferred, resolve: resolveHook } = buildHookDeferred();
				const { deferred: runDeferred, resolve: resolveRun } = buildRunDeferred();
				context.helpers.createDeferredPromise
					.mockReturnValueOnce(hookDeferred)
					.mockReturnValueOnce(runDeferred);

				const handleMessagePromise = handleMessage.call(
					context,
					message,
					mockChannel,
					messageTracker,
					'laterMessageNode',
					true,
					options,
				);

				await Promise.resolve();

				resolveHook({ content: 'hello' } as unknown as IExecuteResponsePromiseData);
				resolveRun({
					data: { resultData: { error: new Error('downstream crash') } },
				} as IRun);
				await handleMessagePromise;

				expect(mockChannel.ack).toHaveBeenCalledWith(message);
				expect(mockChannel.nack).not.toHaveBeenCalled();
				expect(messageTracker.answered).toHaveBeenCalledWith(message);
			});
		});

		it('should handle error when "acknowledgeMode" is set to "immediately"', async () => {
			mockChannel.ack.mockImplementation(() => {
				throw new Error('Test error');
			});
			context.getWorkflow.mockReturnValue({
				id: '123',
			} as IWorkflowMetadata);
			context.getNode.mockReturnValue({
				name: 'Test node',
			} as INode);

			await handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'immediately',
				true,
				options,
			);

			expect(context.logger.error).toHaveBeenCalledWith(
				'There was a problem with the RabbitMQ Trigger node "Test node" in workflow "123": "Test error"',
				{
					node: 'Test node',
					workflowId: '123',
				},
			);
		});

		it('should handle error when "acknowledgeMode" is set to something other than "immediately"', async () => {
			context.helpers.createDeferredPromise.mockImplementation(() => {
				throw new Error('Test error');
			});
			context.getWorkflow.mockReturnValue({
				id: '123',
			} as IWorkflowMetadata);
			context.getNode.mockReturnValue({
				name: 'Test node',
			} as INode);

			await handleMessage.call(
				context,
				message,
				mockChannel,
				messageTracker,
				'executionFinishesSuccessfully',
				true,
				options,
			);

			expect(context.logger.error).toHaveBeenCalledWith(
				'There was a problem with the RabbitMQ Trigger node "Test node" in workflow "123": "Test error"',
				{
					node: 'Test node',
					workflowId: '123',
				},
			);
		});
	});
});
