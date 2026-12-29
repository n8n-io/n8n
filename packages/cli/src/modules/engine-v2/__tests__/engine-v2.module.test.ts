import type { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import { mockInstance } from '@n8n/backend-test-utils';
import { EngineConfig, ExecutionsConfig, GlobalConfig, PrometheusMetricsConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import promClient from 'prom-client';
import { mock } from 'vitest-mock-extended';

import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2WebhookResponseRegistry } from '@/modules/engine-v2/webhook-response/webhook-response-registry.service';
import { RedisClientService } from '@n8n/backend-services';

import { EngineControlPlaneServer } from '../control-plane/engine-control-plane-server';
import { EngineDataPlaneClient } from '../engine-data-plane-client';
import { EngineMtls } from '../engine-mtls';
import { EngineV2LifecycleSubscriptions } from '../lifecycle-events/engine-lifecycle-event-subscriptions';
import { EngineV2Module } from '../engine-v2.module';
import { EngineV2Runtime } from '../engine-v2.runtime';
import { ExecutionChannelReceiver } from '../execution-channel/execution-channel-receiver';
import { ExecutionChannelSender } from '../execution-channel/execution-channel-sender';
import { LifecycleEventChannelSender } from '../execution-channel/lifecycle-event-sender';
import type { RedisChannelSubscriber } from '../execution-channel/redis-execution-channel-subscriber';

/** The real boot check, over files this test does not need to write. */
const useTls = (enabled: boolean) => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const mtls = new EngineMtls(Container.get(EngineConfig), mock<OutboundHttp>(), logger);
	vi.spyOn(mtls, 'enabled', 'get').mockReturnValue(enabled);
	Container.set(EngineMtls, mtls);
	return mtls;
};

describe('EngineV2Module', () => {
	let module: EngineV2Module;
	let executionsConfig: ExecutionsConfig;
	let engineConfig: EngineConfig;
	let runtime: EngineV2Runtime;
	let client: EngineDataPlaneClient;
	let controlPlaneServer: EngineControlPlaneServer;
	let webhookResponseRegistry: EngineV2WebhookResponseRegistry;
	let lifecycleSubscriptions: EngineV2LifecycleSubscriptions;
	let redisClientService: RedisClientService;
	let subscriber: ReturnType<typeof mock<RedisChannelSubscriber>>;

	beforeEach(() => {
		vi.clearAllMocks();

		executionsConfig = mockInstance(ExecutionsConfig, { mode: 'regular' });
		engineConfig = mockInstance(EngineConfig, {
			authSecret: '',
			mode: 'in-process',
			resumeSecret: '',
			tlsInsecureAllowPlainHttp: false,
		});
		useTls(false);
		runtime = mockInstance(EngineV2Runtime);
		client = mockInstance(EngineDataPlaneClient);
		controlPlaneServer = mockInstance(EngineControlPlaneServer);
		webhookResponseRegistry = mockInstance(EngineV2WebhookResponseRegistry);
		lifecycleSubscriptions = mockInstance(EngineV2LifecycleSubscriptions);
		subscriber = mock<RedisChannelSubscriber>();
		mockInstance(GlobalConfig, {
			logging: { level: 'silent' },
			redis: mock<GlobalConfig['redis']>({ prefix: 'n8n' }),
		});
		redisClientService = mockInstance(RedisClientService, {
			toValidPrefix: (prefix: string) => prefix,
			createClient: vi.fn(() => subscriber) as unknown as RedisClientService['createClient'],
		});
		Container.set(EngineDataPlaneProxyService, new EngineDataPlaneProxyService());

		module = new EngineV2Module();
	});

	describe('init', () => {
		it('refuses to start in queue mode', async () => {
			executionsConfig.mode = 'queue';

			await expect(module.init()).rejects.toThrow('does not support queue mode');
			expect(runtime.init).not.toHaveBeenCalled();
		});

		it('starts the runtime in regular mode', async () => {
			await module.init();

			expect(runtime.init).toHaveBeenCalled();
		});

		it('runs the in-process engine on work queues in memory, without Redis', async () => {
			await module.init();
			const workQueueFactory = vi.mocked(runtime.init).mock.calls[0][0].workQueueFactory;
			const handler = vi.fn(async () => {});
			workQueueFactory
				.createConsumer('step', { concurrency: 1, parse: (value) => value, logger: mock<Logger>() })
				.start(handler);

			await workQueueFactory.createPublisher('step').publish({ n: 1 });

			await vi.waitFor(() => expect(handler).toHaveBeenCalledWith({ n: 1 }));
			expect(redisClientService.createClient).not.toHaveBeenCalled();
		});

		it.each([
			{ enable: true, registry: promClient.register, given: 'the global metrics registry' },
			{ enable: false, registry: undefined, given: 'no metrics registry' },
		])(
			'gives the control plane server and the in-process engine $given when N8N_METRICS is $enable',
			async ({ enable, registry }) => {
				mockInstance(PrometheusMetricsConfig, { enable });

				await module.init();

				expect(controlPlaneServer.start).toHaveBeenCalledWith({ metricsRegistry: registry });
				expect(vi.mocked(runtime.init).mock.calls[0][0].metricsRegistry).toBe(registry);
			},
		);

		it('registers the client as the data plane provider', async () => {
			const proxy = Container.get(EngineDataPlaneProxyService);
			const request = {
				workflowId: 'wf-1',
				graph: { nodes: [], edges: [] },
				workflow: {},
				executionId: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa',
				callerContext: { hostMode: 'trigger' },
			};
			await expect(proxy.startExecution(request)).rejects.toThrow('N8N_ENABLED_MODULES');

			await module.init();
			await proxy.startExecution(request);

			expect(client.startExecution).toHaveBeenCalledWith(request);
		});

		it('starts the control plane server before the engine, so the first step can resolve credentials', async () => {
			await module.init();

			expect(controlPlaneServer.start).toHaveBeenCalled();
			expect(vi.mocked(controlPlaneServer.start).mock.invocationCallOrder[0]).toBeLessThan(
				vi.mocked(runtime.init).mock.invocationCallOrder[0],
			);
		});

		it('receives responses in memory and opens no Redis client', async () => {
			await module.init();

			expect(webhookResponseRegistry.useReceiver).toHaveBeenCalledWith(
				expect.any(ExecutionChannelReceiver),
			);
			expect(runtime.init).toHaveBeenCalledWith(expect.anything());
			expect(redisClientService.createClient).not.toHaveBeenCalled();
		});

		it('carries lifecycle events in memory from the engine to the subscriptions', async () => {
			await module.init();

			expect(lifecycleSubscriptions.useReceiver).toHaveBeenCalledWith(
				expect.any(ExecutionChannelReceiver),
			);
			expect(runtime.init).toHaveBeenCalledWith({
				responseSender: expect.any(ExecutionChannelSender),
				lifecycleEventSender: expect.any(LifecycleEventChannelSender),
				workQueueFactory: expect.anything(),
			});
		});

		it('delivers a lifecycle event from the engine to its subscriber', async () => {
			await module.init();
			const [receiver] = vi.mocked(lifecycleSubscriptions.useReceiver).mock.calls[0];
			const lifecycleEventSender = vi.mocked(runtime.init).mock.calls[0][0].lifecycleEventSender;
			const handler = vi.fn();
			const event = {
				type: 'execution:completed' as const,
				executionId: 'exec-1',
				workflowId: 'wf-1',
				at: '2026-10-29T10:00:00.000Z',
			};
			await receiver.receive('exec-1', handler);

			await lifecycleEventSender?.send([event], new AbortController().signal);

			expect(handler).toHaveBeenCalledExactlyOnceWith(event);
		});

		it('generates a secret when unset', async () => {
			await module.init();

			expect(engineConfig.authSecret).toMatch(/^[0-9a-f]{64}$/);
		});

		it('refuses TLS files, which only remote mode uses', async () => {
			useTls(true);

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_MODE=remote');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('leaves a configured secret untouched', async () => {
			engineConfig.authSecret = 'a-configured-secret';

			await module.init();

			expect(engineConfig.authSecret).toBe('a-configured-secret');
		});
	});

	describe('remote mode', () => {
		beforeEach(() => {
			engineConfig.mode = 'remote';
			engineConfig.authSecret = 'a'.repeat(32);
			engineConfig.baseUrl = 'http://engine:3000';
			engineConfig.tlsInsecureAllowPlainHttp = true;
		});

		it('starts over mutual TLS with an https data plane address', async () => {
			useTls(true);
			engineConfig.baseUrl = 'https://engine:3000';
			engineConfig.tlsInsecureAllowPlainHttp = false;

			await module.init();

			expect(controlPlaneServer.start).toHaveBeenCalled();
		});

		it('refuses to start over plain HTTP without the opt-out', async () => {
			engineConfig.tlsInsecureAllowPlainHttp = false;

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_TLS_INSECURE_ALLOW_PLAIN_HTTP');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('refuses an http data plane address when TLS is on', async () => {
			useTls(true);

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_BASE_URL must start with https://');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('starts the control plane server and not the data plane', async () => {
			await module.init();

			expect(controlPlaneServer.start).toHaveBeenCalled();
			expect(runtime.init).not.toHaveBeenCalled();
		});

		it('gives the control plane server the global metrics registry when N8N_METRICS is on', async () => {
			mockInstance(PrometheusMetricsConfig, { enable: true });

			await module.init();

			expect(controlPlaneServer.start).toHaveBeenCalledWith({
				metricsRegistry: promClient.register,
			});
		});

		it('starts in queue mode', async () => {
			executionsConfig.mode = 'queue';

			await module.init();

			expect(controlPlaneServer.start).toHaveBeenCalled();
			expect(redisClientService.createClient).toHaveBeenCalledTimes(1);
			expect(runtime.init).not.toHaveBeenCalled();
		});

		it('registers the client as the data plane provider', async () => {
			await module.init();

			const proxy = Container.get(EngineDataPlaneProxyService);
			await proxy.startExecution({
				workflowId: 'wf-1',
				graph: { nodes: [], edges: [] },
				workflow: {},
				executionId: '01a038ae-c4a8-7799-8a3e-e3c2ca055cfa',
				callerContext: { hostMode: 'trigger' },
			});

			expect(client.startExecution).toHaveBeenCalled();
		});

		it('receives responses over Redis', async () => {
			await module.init();

			expect(redisClientService.createClient).toHaveBeenCalledTimes(1);
			expect(redisClientService.createClient).toHaveBeenCalledWith({ type: 'subscriber(n8n)' });
			expect(subscriber.on).toHaveBeenCalledWith('message', expect.any(Function));
			expect(webhookResponseRegistry.useReceiver).toHaveBeenCalledWith(
				expect.any(ExecutionChannelReceiver),
			);
		});

		it('receives lifecycle events over Redis on their own channel', async () => {
			subscriber.subscribe.mockResolvedValue(1);
			await module.init();
			const [receiver] = vi.mocked(lifecycleSubscriptions.useReceiver).mock.calls[0];

			expect(receiver).toBeInstanceOf(ExecutionChannelReceiver);
			await receiver.receive('exec-1', vi.fn());

			expect(redisClientService.createClient).toHaveBeenCalledTimes(1);
			expect(subscriber.subscribe).toHaveBeenCalledExactlyOnceWith(
				'n8n:engine-v2-lifecycle:exec-1',
			);
		});

		it('keeps the Redis channel name of execution responses', async () => {
			subscriber.subscribe.mockResolvedValue(1);
			await module.init();
			const [receiver] = vi.mocked(webhookResponseRegistry.useReceiver).mock.calls[0];

			await receiver.receive('exec-1', vi.fn());

			expect(subscriber.subscribe).toHaveBeenCalledExactlyOnceWith(
				'n8n:engine-v2-responses:exec-1',
			);
		});

		it('releases the Redis client when the channel subscriber fails to start', async () => {
			subscriber.on.mockImplementation(() => {
				throw new Error('Subscriber failed');
			});

			await expect(module.init()).rejects.toThrow('Subscriber failed');

			expect(subscriber.disconnect).toHaveBeenCalledTimes(1);
			expect(webhookResponseRegistry.useReceiver).not.toHaveBeenCalled();
		});

		it('refuses to start without a shared secret', async () => {
			engineConfig.authSecret = '';

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_AUTH_SECRET');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('does not generate a secret, since the data plane cannot learn it', async () => {
			engineConfig.authSecret = '';

			await module.init().catch(() => {});

			expect(engineConfig.authSecret).toBe('');
		});

		it('refuses to start with the resume secret, which only the data plane reads', async () => {
			engineConfig.resumeSecret = 'r'.repeat(32);

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_RESUME_SECRET');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('refuses to start without the data plane address', async () => {
			engineConfig.baseUrl = '';

			await expect(module.init()).rejects.toThrow('N8N_ENGINE_BASE_URL');
			expect(controlPlaneServer.start).not.toHaveBeenCalled();
		});

		it('stops the channel subscriber and the control plane server, not the data plane', async () => {
			await module.init();

			await module.shutdown();

			expect(subscriber.disconnect).toHaveBeenCalledTimes(1);
			expect(controlPlaneServer.stop).toHaveBeenCalled();
			expect(runtime.shutdown).not.toHaveBeenCalled();
		});
	});

	describe('shutdown', () => {
		it('shuts the runtime down', async () => {
			await module.shutdown();

			expect(runtime.shutdown).toHaveBeenCalled();
		});

		it('stops the control plane server after the engine, so a running step can still resolve credentials', async () => {
			await module.shutdown();

			expect(controlPlaneServer.stop).toHaveBeenCalled();
			expect(vi.mocked(controlPlaneServer.stop).mock.invocationCallOrder[0]).toBeGreaterThan(
				vi.mocked(runtime.shutdown).mock.invocationCallOrder[0],
			);
		});

		it('stops watching the TLS files', async () => {
			const close = vi.spyOn(useTls(false), 'close');

			await module.shutdown();

			expect(close).toHaveBeenCalledOnce();
		});
	});
});
