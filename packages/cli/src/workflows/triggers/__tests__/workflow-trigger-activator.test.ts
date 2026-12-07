/* eslint-disable @typescript-eslint/unbound-method */
import type { EventService } from '@n8n/backend-services';
import type { WorkflowsConfig } from '@n8n/config';
import type { IWorkflowDb, WorkflowEntity, WorkflowRepository } from '@n8n/db';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { ErrorReporter, Span, Tracing } from 'n8n-core';
import type {
	INode,
	IWebhookData,
	IWorkflowBase,
	IWorkflowExecuteAdditionalData,
} from 'n8n-workflow';
import {
	WebhookPathTakenError,
	WorkflowActivationError,
	WorkflowDeactivationError,
	WorkflowExpression,
} from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import { mock, type MockProxy } from 'vitest-mock-extended';

import type { ActivationErrorsService } from '@/activation-errors.service';
import { TRIGGER_ACTIVATION_MAX_ATTEMPTS, TRIGGER_TEARDOWN_MAX_ATTEMPTS } from '@/constants';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowPublicationLifecycleLock } from '@/workflows/publication/workflow-publication-lifecycle-lock';
import type { AsyncTriggerRegistrar } from '@/workflows/triggers/async-trigger-registrar';
import type {
	NonWebhookTriggerRegistrar,
	PreparedNonWebhookTriggerRegistration,
} from '@/workflows/triggers/non-webhook-trigger-registrar';
import type { TriggerCountService } from '@/workflows/triggers/trigger-count.service';
import type { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import type { WebhookTriggerRegistrar } from '@/workflows/triggers/webhook-trigger-registrar';
import { WorkflowTriggerActivator } from '@/workflows/triggers/workflow-trigger-activator';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';

import { createNodeTypes, logger, node } from './trigger-test-utils';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn(),
}));

const MAX_ATTEMPTS = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

const flushPromises = async () => await new Promise((resolve) => setImmediate(resolve));

const abort = { signal: new AbortController().signal, onDetached: vi.fn() };

const tracing = mock<Tracing>();
const eventService = mock<EventService>();

type ActivatorOverrides = {
	errorReporter?: ErrorReporter;
	nodeTypes?: ReturnType<typeof createNodeTypes>;
	workflowRepository?: WorkflowRepository;
	workflowStaticDataService?: WorkflowStaticDataService;
	workflowsConfig?: WorkflowsConfig;
	triggerExecutionContextFactory?: TriggerExecutionContextFactory;
	webhookTriggerRegistrar?: WebhookTriggerRegistrar;
	nonWebhookTriggerRegistrar?: NonWebhookTriggerRegistrar;
	triggerCountService?: TriggerCountService;
	activationErrorsService?: ActivationErrorsService;
	tracing?: Tracing;
	eventService?: EventService;
	lifecycleLock?: WorkflowPublicationLifecycleLock;
};

function buildActivator(overrides: ActivatorOverrides = {}) {
	return new WorkflowTriggerActivator(
		logger,
		overrides.errorReporter ?? mock<ErrorReporter>(),
		overrides.nodeTypes ?? createNodeTypes(),
		overrides.workflowRepository ?? mock<WorkflowRepository>(),
		overrides.workflowStaticDataService ?? mock<WorkflowStaticDataService>(),
		overrides.workflowsConfig ??
			mock<WorkflowsConfig>({
				useWorkflowPublicationService: true,
				publicationOutboxLeaseSeconds: 120,
			}),
		overrides.triggerExecutionContextFactory ?? mock<TriggerExecutionContextFactory>(),
		overrides.webhookTriggerRegistrar ?? mock<WebhookTriggerRegistrar>(),
		overrides.nonWebhookTriggerRegistrar ?? mock<NonWebhookTriggerRegistrar>(),
		overrides.triggerCountService ?? mock<TriggerCountService>(),
		overrides.activationErrorsService ?? mock<ActivationErrorsService>(),
		overrides.tracing ?? tracing,
		overrides.eventService ?? eventService,
		overrides.lifecycleLock ?? new WorkflowPublicationLifecycleLock(),
	);
}

describe('WorkflowTriggerActivator', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.restoreAllMocks();
		tracing.startSpan.mockImplementation(async (_opts, spanCb) => await spanCb(mock<Span>()));
	});

	test('requires workflow publication service to be enabled', () => {
		expect(() =>
			buildActivator({
				workflowsConfig: mock<WorkflowsConfig>({ useWorkflowPublicationService: false }),
			}),
		).toThrow('WorkflowTriggerActivator requires workflow publication service to be enabled');
	});

	test('returns enabled trigger, poll and webhook nodes, excluding regular and disabled nodes', () => {
		const activator = buildActivator();

		const result = activator.getEnabledTriggerNodes({
			nodes: [
				node('t', 'trigger'),
				node('p', 'poll'),
				node('w', 'webhook'),
				node('regular', 'n8n-nodes-base.set'),
				node('disabled', 'trigger', { disabled: true }),
			],
			connections: {},
		});

		expect(result.map((n) => n.id).sort()).toEqual(['p', 't', 'w']);
		expect(activator.getEnabledTriggerNodes(null)).toEqual([]);
	});

	describe('getUnregisteredNonWebhookTriggerNodeIds', () => {
		test('returns desired non-webhook triggers not registered in memory', () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds.mockReturnValue(new Set(['t']));
			const activator = buildActivator({ nonWebhookTriggerRegistrar });

			const result = activator.getUnregisteredNonWebhookTriggerNodeIds('wf-1', [
				node('t', 'trigger'),
				node('p', 'poll'),
			]);

			expect(result).toEqual(new Set(['p']));
			expect(nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds).toHaveBeenCalledWith('wf-1');
		});

		test('excludes webhook nodes since they are not tracked in memory', () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds.mockReturnValue(new Set());
			const activator = buildActivator({ nonWebhookTriggerRegistrar });

			const result = activator.getUnregisteredNonWebhookTriggerNodeIds('wf-1', [
				node('t', 'trigger'),
				node('w', 'webhook'),
			]);

			expect(result).toEqual(new Set(['t']));
		});

		test('returns empty when all desired non-webhook triggers are registered', () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds.mockReturnValue(new Set(['t', 'p']));
			const activator = buildActivator({ nonWebhookTriggerRegistrar });

			const result = activator.getUnregisteredNonWebhookTriggerNodeIds('wf-1', [
				node('t', 'trigger'),
				node('p', 'poll'),
			]);

			expect(result).toEqual(new Set());
		});
	});

	describe('getTriggerKinds', () => {
		test('classifies poll/trigger nodes as in-memory and webhook-only nodes as persisted', () => {
			const activator = buildActivator();

			const kinds = activator.getTriggerKinds([
				node('p', 'poll'),
				node('t', 'trigger'),
				node('w', 'webhook'),
				node('pw', 'poll-webhook'),
				node('tw', 'trigger-webhook'),
			]);

			expect(kinds.get('p')).toBe('in-memory');
			expect(kinds.get('t')).toBe('in-memory');
			expect(kinds.get('w')).toBe('persisted');
			// Hybrid nodes register in memory, so in-memory must win: classifying
			// them 'persisted' would hide them from reconciliation.
			expect(kinds.get('pw')).toBe('in-memory');
			expect(kinds.get('tw')).toBe('in-memory');
			expect(kinds.size).toBe(5);
		});

		test('classifies the no-op pseudo triggers as persisted despite their trigger function', () => {
			const activator = buildActivator();

			const kinds = activator.getTriggerKinds([
				node('manual', 'n8n-nodes-base.manualTrigger'),
				node('sub-workflow', 'n8n-nodes-base.executeWorkflowTrigger'),
				node('error', 'n8n-nodes-base.errorTrigger'),
				node('t', 'trigger'),
			]);

			// Their trigger() is a no-op — manual runs, sub-workflow calls and error
			// workflows are fired by the execution engine, never through the trigger
			// registry — so the reconciler must not diff them against the registry.
			expect(kinds.get('manual')).toBe('persisted');
			expect(kinds.get('sub-workflow')).toBe('persisted');
			expect(kinds.get('error')).toBe('persisted');
			// A genuine trigger with the same capability shape stays in-memory.
			expect(kinds.get('t')).toBe('in-memory');
		});
	});

	describe('getNodesWithUnregisteredWebhooks', () => {
		test("delegates to the registrar with the version's enabled trigger node ids", async () => {
			const additionalData = mock<IWorkflowExecuteAdditionalData>();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(additionalData);
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set(['w']));
			const activator = buildActivator({ webhookTriggerRegistrar });

			const result = await activator.getNodesWithUnregisteredWebhooks(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [node('w', 'webhook'), node('regular', 'n8n-nodes-base.set')],
					connections: {},
				},
				abort,
			);

			expect(result).toEqual(new Set(['w']));
			expect(webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				additionalData,
				new Set(['w']),
			);
		});

		test('returns empty without calling the registrar when there are no trigger nodes', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const activator = buildActivator({ webhookTriggerRegistrar });

			const result = await activator.getNodesWithUnregisteredWebhooks(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('regular', 'n8n-nodes-base.set')], connections: {} },
				abort,
			);

			expect(result).toEqual(new Set());
			expect(webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks).not.toHaveBeenCalled();
		});
	});

	test('activates webhook and non-webhook triggers concurrently, then counts and persists', async () => {
		const callOrder: string[] = [];
		vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate').mockImplementation(async () => {
			callOrder.push('acquire');
			return true;
		});
		vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockImplementation(async () => {
			callOrder.push('release');
		});
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const workflowRepository = mock<WorkflowRepository>();
		workflowRepository.updateWorkflowTriggerCount.mockImplementation(async () => {
			callOrder.push('persist-count');
			return await Promise.resolve(mock());
		});
		const workflowStaticDataService = mock<WorkflowStaticDataService>();
		workflowStaticDataService.saveStaticData.mockImplementation(async () => {
			callOrder.push('save-static');
		});
		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookData = mock<IWebhookData>({ node: 'Webhook' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhookData]);
		webhookTriggerRegistrar.register.mockImplementation(async () => {
			callOrder.push('webhooks');
		});
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		const nonWebhookRegistration = mock<PreparedNonWebhookTriggerRegistration>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(nonWebhookRegistration);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t', 'p']);
		nonWebhookTriggerRegistrar.register.mockImplementation(
			async (_workflow, _registration, nodeId) => {
				callOrder.push(`non-webhook:${nodeId}`);
			},
		);
		const triggerCountService = mock<TriggerCountService>();
		triggerCountService.count.mockImplementation(() => {
			callOrder.push('count');
			return 2;
		});

		const activator = buildActivator({
			workflowRepository,
			workflowStaticDataService,
			webhookTriggerRegistrar,
			nonWebhookTriggerRegistrar,
			triggerCountService,
		});

		await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{
				nodes: [
					node('t', 'trigger'),
					node('p', 'poll'),
					node('webhook-node', 'webhook', { name: 'Webhook' }),
				],
				connections: {},
			},
			new Set(['t', 'p', 'webhook-node']),
			'update',
			abort,
		);

		// Both phases overlap inside one isolate bracket, so their relative order is
		// not asserted — only that every registration is bracketed by acquire and
		// precedes the count, which itself precedes release and persistence.
		const indexOf = (entry: string) => callOrder.indexOf(entry);
		expect(callOrder[0]).toBe('acquire');
		for (const entry of ['webhooks', 'non-webhook:t', 'non-webhook:p']) {
			expect(indexOf(entry)).toBeGreaterThan(indexOf('acquire'));
			expect(indexOf(entry)).toBeLessThan(indexOf('count'));
		}
		expect(indexOf('count')).toBeLessThan(indexOf('release'));
		expect(callOrder.slice(indexOf('release') + 1).sort()).toEqual([
			'persist-count',
			'save-static',
		]);
		expect(workflowRepository.updateWorkflowTriggerCount).toHaveBeenCalledWith('wf-1', 2);
	});

	test('threads the activation mode to both the non-webhook and webhook registrations', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookData = mock<IWebhookData>({ node: 'Webhook' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhookData]);

		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t']);

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
		const dbWorkflow = mock<WorkflowEntity>({
			id: 'wf-1',
			name: 'Test workflow',
			staticData: {},
			settings: {},
		});

		await activator.activate(
			dbWorkflow,
			{
				nodes: [node('t', 'trigger'), node('webhook-node', 'webhook', { name: 'Webhook' })],
				connections: {},
			},
			new Set(['t', 'webhook-node']),
			'init',
			abort,
		);

		expect(nonWebhookTriggerRegistrar.createRegistrationContext).toHaveBeenCalledWith(
			dbWorkflow,
			expect.objectContaining({ activationMode: 'init' }),
		);
		expect(webhookTriggerRegistrar.register).toHaveBeenCalledWith(
			expect.objectContaining({ webhookData, activation: 'init' }),
		);
	});

	test('shares the static data of registered triggers before it registers any node', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);
		const callOrder: string[] = [];
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t']);
		nonWebhookTriggerRegistrar.shareStaticData.mockImplementation(() => {
			callOrder.push('share');
		});
		nonWebhookTriggerRegistrar.register.mockImplementation(async () => {
			callOrder.push('register');
		});
		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		webhookTriggerRegistrar.getWebhookTriggers.mockImplementation(() => {
			callOrder.push('webhooks');
			return [];
		});
		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
		const nodeIds = new Set(['t']);

		await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{ nodes: [node('t', 'trigger')], connections: {} },
			nodeIds,
			'update',
			abort,
		);

		const [sharedWorkflow, sharedNodeIds] =
			nonWebhookTriggerRegistrar.shareStaticData.mock.calls[0];
		expect(sharedWorkflow).toBe(nonWebhookTriggerRegistrar.register.mock.calls[0][0]);
		expect(sharedNodeIds).toBe(nodeIds);
		expect(callOrder[0]).toBe('share');
	});

	test('keeps the activation isolate until both concurrent phases settle after a phase error', async () => {
		const callOrder: string[] = [];
		vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate').mockImplementation(async () => {
			callOrder.push('acquire');
			return true;
		});
		vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockImplementation(async () => {
			callOrder.push('release');
		});
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		webhookTriggerRegistrar.getWebhookTriggers.mockImplementation(() => {
			callOrder.push('webhook-discovery-fail');
			throw new Error('webhook discovery failed');
		});

		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['trigger-node']);
		nonWebhookTriggerRegistrar.register.mockImplementation(async () => {
			callOrder.push('non-webhook-start');
			await flushPromises();
			callOrder.push('non-webhook-finish');
		});

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		await expect(
			activator.activate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('webhook-node', 'webhook', { name: 'Webhook' }),
						node('trigger-node', 'trigger'),
					],
					connections: {},
				},
				new Set(['webhook-node', 'trigger-node']),
				'update',
				abort,
			),
		).rejects.toThrow('webhook discovery failed');

		expect(callOrder).toContain('non-webhook-finish');
		expect(callOrder.indexOf('non-webhook-finish')).toBeLessThan(callOrder.indexOf('release'));
	});

	test('deactivates webhook and non-webhook triggers concurrently and waits for all deregistrations', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const callOrder: string[] = [];
		const deregisterA = createDeferredPromise();
		const deregisterB = createDeferredPromise();
		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookData = mock<IWebhookData>({ node: 'Webhook' });
		webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) =>
			node.name === 'Webhook' ? [webhookData] : [],
		);
		webhookTriggerRegistrar.deregister.mockImplementation(async () => {
			callOrder.push('deregister-webhooks');
			return 'Webhook';
		});
		webhookTriggerRegistrar.clearWorkflowWebhooksForNodes.mockImplementation(async () => {
			callOrder.push('clear-webhook-rows');
		});
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['trigger-a', 'trigger-b']);
		nonWebhookTriggerRegistrar.deregister.mockImplementation(async (_workflowId, nodeId) => {
			callOrder.push(`deregister-non-webhook:${nodeId}`);
			await (nodeId === 'trigger-a' ? deregisterA.promise : deregisterB.promise);
		});

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		let deactivateSettled = false;
		const deactivatePromise = activator
			.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('webhook-node', 'webhook', { name: 'Webhook' }),
						node('trigger-a', 'trigger'),
						node('trigger-b', 'trigger'),
					],
					connections: {},
				},
				new Set(['webhook-node', 'trigger-a', 'trigger-b']),
				abort,
			)
			.then(() => {
				deactivateSettled = true;
			});

		await flushPromises();

		expect(callOrder).toEqual(
			expect.arrayContaining([
				'clear-webhook-rows',
				'deregister-webhooks',
				'deregister-non-webhook:trigger-a',
			]),
		);
		expect(callOrder.indexOf('clear-webhook-rows')).toBeLessThan(
			callOrder.indexOf('deregister-webhooks'),
		);
		expect(deactivateSettled).toBe(false);

		deregisterA.resolve(undefined);
		await flushPromises();

		expect(callOrder).toContain('deregister-non-webhook:trigger-b');
		expect(deactivateSettled).toBe(false);

		deregisterB.resolve(undefined);
		await deactivatePromise;

		expect(deactivateSettled).toBe(true);
		expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledTimes(2);
		expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
			'wf-1',
			'trigger-a',
			expect.any(Function),
		);
		expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
			'wf-1',
			'trigger-b',
			expect.any(Function),
		);
	});

	test('waits for both concurrent deactivation phases before surfacing a phase error', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const callOrder: string[] = [];
		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		// A failed local row deletion is (still) fatal to the webhook phase:
		// routing was not stopped, so the operation must fail for retry.
		webhookTriggerRegistrar.clearWorkflowWebhooksForNodes.mockImplementation(async () => {
			callOrder.push('webhook-row-cleanup-fail');
			throw new Error('webhook row cleanup failed');
		});

		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['trigger-node']);
		nonWebhookTriggerRegistrar.deregister.mockImplementation(async () => {
			callOrder.push('deregister-non-webhook-start');
			await flushPromises();
			callOrder.push('deregister-non-webhook-finish');
		});

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		await expect(
			activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('webhook-node', 'webhook', { name: 'Webhook' }),
						node('trigger-node', 'trigger'),
					],
					connections: {},
				},
				new Set(['webhook-node', 'trigger-node']),
				abort,
			),
		).rejects.toThrow('webhook row cleanup failed');

		expect(callOrder).toContain('deregister-non-webhook-finish');
	});

	describe('local-first webhook teardown', () => {
		test('deletes local webhook rows before attempting external deregistration', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const callOrder: string[] = [];
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookData = mock<IWebhookData>({ node: 'Webhook' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([webhookData]);
			webhookTriggerRegistrar.clearWorkflowWebhooksForNodes.mockImplementation(async () => {
				callOrder.push('clear-webhook-rows');
			});
			webhookTriggerRegistrar.deregister.mockImplementation(async () => {
				callOrder.push('deregister-external');
				return 'Webhook';
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('webhook-node', 'webhook', { name: 'Webhook' })], connections: {} },
				new Set(['webhook-node']),
				abort,
			);

			expect(callOrder).toEqual(['clear-webhook-rows', 'deregister-external']);
			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Webhook',
			]);
		});

		test('deletes local webhook rows and proceeds when webhook discovery throws', async () => {
			// Discovery re-evaluates webhook expressions and can throw when the
			// evaluation context drifted since publish. Rows are already deleted at
			// that point, so the failure is collected — not thrown — or a publish
			// would fail after killing the old version's routing.
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation(() => {
				throw new Error('discovery failed');
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			const { externalTeardownFailures } = await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('webhook-node', 'webhook', { name: 'Webhook' })], connections: {} },
				new Set(['webhook-node']),
				abort,
			);

			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook',
					error: expect.objectContaining({ message: 'discovery failed' }),
				},
			]);
			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Webhook',
			]);
		});

		test('a discovery failure on one node still deregisters the other nodes externally', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookOk = mock<IWebhookData>({ node: 'Webhook OK' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) => {
				if (node.name === 'Webhook Broken') throw new Error('discovery failed');
				return [webhookOk];
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			const { externalTeardownFailures } = await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('ok-node', 'webhook', { name: 'Webhook OK' }),
						node('broken-node', 'webhook', { name: 'Webhook Broken' }),
					],
					connections: {},
				},
				new Set(['ok-node', 'broken-node']),
				abort,
			);

			// The healthy node's external subscription is still cleaned up; only
			// the node whose discovery failed is abandoned.
			expect(webhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
				expect.objectContaining({ webhookData: webhookOk }),
			);
			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook Broken',
					error: expect.objectContaining({ message: 'discovery failed' }),
				},
			]);
		});

		test('a discovery failure names only the failing node', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) => {
				if (node.name === 'Webhook') throw new Error('discovery failed');
				return [];
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['trigger-node']);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			const { externalTeardownFailures } = await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('webhook-node', 'webhook', { name: 'Webhook' }),
						node('trigger-node', 'trigger'),
					],
					connections: {},
				},
				new Set(['webhook-node', 'trigger-node']),
				abort,
			);

			// The schedule-style trigger has no external webhook to leak; naming it
			// in an "external webhook deregistration failed" report would be wrong.
			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook',
					error: expect.objectContaining({ message: 'discovery failed' }),
				},
			]);
		});
	});

	describe('deregisterUnresolvableNodes', () => {
		test('clears webhook rows by node name and registrations by node id, without resolving node types', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const gone = (id: string, name: string) => ({
				id,
				name,
				type: 'n8n-nodes-gone.trigger',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			});

			await activator.deregisterUnresolvableNodes(
				'wf-1',
				[gone('x', 'Gone Trigger'), gone('y', 'Gone Webhook')],
				abort,
			);

			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Gone Trigger',
				'Gone Webhook',
			]);
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
				'wf-1',
				'x',
				abort.onDetached,
			);
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
				'wf-1',
				'y',
				abort.onDetached,
			);
		});

		test('waits for every deregistration to settle before rethrowing a failure', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const pending = createDeferredPromise();
			nonWebhookTriggerRegistrar.deregister.mockImplementation(async (_workflowId, nodeId) => {
				if (nodeId === 'x') throw new Error('x failed');
				await pending.promise;
			});
			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const gone = (id: string) => ({
				id,
				name: id,
				type: 'n8n-nodes-gone.trigger',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			});

			let settled = false;
			const run = activator
				.deregisterUnresolvableNodes('wf-1', [gone('x'), gone('y')], abort)
				.catch((error: Error) => error)
				.finally(() => {
					settled = true;
				});
			await flushPromises();

			expect(settled).toBe(false);

			pending.resolve();
			await expect(run).resolves.toEqual(expect.objectContaining({ message: 'x failed' }));
		});
	});

	describe('deactivate teardown failures', () => {
		function buildDeactivationSetup(deregisterError: Error) {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookOk = mock<IWebhookData>({ node: 'Webhook OK' });
			const webhookBroken = mock<IWebhookData>({ node: 'Webhook Broken' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) =>
				node.name === 'Webhook OK' ? [webhookOk] : [webhookBroken],
			);
			webhookTriggerRegistrar.deregister.mockImplementation(async ({ webhookData }) => {
				if (webhookData.node === 'Webhook Broken') throw deregisterError;
				return webhookData.node;
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const deactivate = async () =>
				await activator.deactivate(
					mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
					{
						nodes: [
							node('ok-node', 'webhook', { name: 'Webhook OK' }),
							node('broken-node', 'webhook', { name: 'Webhook Broken' }),
						],
						connections: {},
					},
					new Set(['ok-node', 'broken-node']),
					abort,
				);

			return { webhookTriggerRegistrar, deactivate };
		}

		test('abandons a webhook whose deregistration fails with a UserError', async () => {
			// The failure can never succeed on retry (e.g. the delete hook's
			// credential was deleted): the remote registration is abandoned; the
			// node's rows were already cleared up front.
			const { webhookTriggerRegistrar, deactivate } = buildDeactivationSetup(
				new UserError('Credential with ID "c-1" does not exist for type "trelloApi".'),
			);

			await deactivate();

			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Webhook OK',
				'Webhook Broken',
			]);
		});

		test('collects a transient external failure instead of throwing, with rows already cleared', async () => {
			// Local routing already stopped (rows deleted up front), so an external
			// deregistration failure must not fail the whole deactivation — it is
			// returned for the caller to surface, leaving only external garbage.
			const { webhookTriggerRegistrar, deactivate } = buildDeactivationSetup(
				new Error('remote unreachable'),
			);

			const { externalTeardownFailures } = await deactivate();

			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook Broken',
					error: expect.objectContaining({ message: 'remote unreachable' }),
				},
			]);
			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Webhook OK',
				'Webhook Broken',
			]);
		});

		test('an abandoned UserError failure is not returned as an external teardown failure', async () => {
			const { deactivate } = buildDeactivationSetup(
				new UserError('Credential with ID "c-1" does not exist for type "trelloApi".'),
			);

			const { externalTeardownFailures } = await deactivate();

			expect(externalTeardownFailures).toEqual([]);
		});

		test('does not burn retries on a failure that can never succeed', async () => {
			const { webhookTriggerRegistrar, deactivate } = buildDeactivationSetup(
				new UserError('Credential with ID "c-1" does not exist for type "trelloApi".'),
			);

			await deactivate();

			// One call per webhook: 'Webhook OK' + a single, un-retried 'Webhook Broken'.
			expect(webhookTriggerRegistrar.deregister).toHaveBeenCalledTimes(2);
		});
	});

	describe('external deregistration retries', () => {
		function buildRetrySetup(deregisterImpl: (attempt: number) => Promise<string>) {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookData = mock<IWebhookData>({ node: 'Webhook' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([webhookData]);
			let attempt = 0;
			webhookTriggerRegistrar.deregister.mockImplementation(
				async () => await deregisterImpl(attempt++),
			);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const deactivate = async () =>
				await activator.deactivate(
					mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
					{ nodes: [node('webhook-node', 'webhook', { name: 'Webhook' })], connections: {} },
					new Set(['webhook-node']),
					abort,
				);

			return { webhookTriggerRegistrar, deactivate };
		}

		test('retries a transient external failure and reports nothing when a retry succeeds', async () => {
			const { webhookTriggerRegistrar, deactivate } = buildRetrySetup(async (attempt) => {
				if (attempt === 0) throw new Error('remote unreachable');
				return 'Webhook';
			});

			const { externalTeardownFailures } = await deactivate();

			expect(externalTeardownFailures).toEqual([]);
			expect(webhookTriggerRegistrar.deregister).toHaveBeenCalledTimes(2);
		});

		test('reports a node with multiple failing webhooks as a single teardown failure', async () => {
			// Failures are per node, not per webhook: metrics subtract the failure
			// count from the node count, and the reporter names failed nodes — a
			// multi-webhook node must not be counted (or named) twice.
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([
				mock<IWebhookData>({ node: 'Webhook', path: 'one' }),
				mock<IWebhookData>({ node: 'Webhook', path: 'two' }),
			]);
			webhookTriggerRegistrar.deregister.mockRejectedValue(new Error('remote unreachable'));
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			const { externalTeardownFailures } = await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('webhook-node', 'webhook', { name: 'Webhook' })], connections: {} },
				new Set(['webhook-node']),
				abort,
			);

			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook',
					error: expect.objectContaining({ message: 'remote unreachable' }),
				},
			]);
		});

		test('gives up on a transient external failure after exhausting the retry budget', async () => {
			const { webhookTriggerRegistrar, deactivate } = buildRetrySetup(async () => {
				throw new Error('remote unreachable');
			});

			const { externalTeardownFailures } = await deactivate();

			expect(externalTeardownFailures).toEqual([
				{
					nodeName: 'Webhook',
					error: expect.objectContaining({ message: 'remote unreachable' }),
				},
			]);
			expect(webhookTriggerRegistrar.deregister).toHaveBeenCalledTimes(
				TRIGGER_TEARDOWN_MAX_ATTEMPTS,
			);
		});

		test('skips a non-webhook trigger whose deregistration fails with a UserError, even when wrapped', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([]);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t']);
			nonWebhookTriggerRegistrar.deregister.mockRejectedValue(
				new WorkflowDeactivationError('Failed to deactivate trigger of workflow ID "wf-1"', {
					cause: new UserError('teardown broken'),
				}),
			);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('t', 'trigger')], connections: {} },
				new Set(['t']),
				abort,
			);

			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
				'wf-1',
				't',
				expect.any(Function),
			);
		});
	});

	test('isolates failures across the concurrent webhook and non-webhook phases', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookOk = mock<IWebhookData>({ node: 'Webhook OK' });
		const webhookBad = mock<IWebhookData>({ node: 'Webhook Bad' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhookOk, webhookBad]);
		webhookTriggerRegistrar.register.mockImplementation(async ({ webhookData }) => {
			if (webhookData === webhookBad) throw new WebhookPathTakenError('Webhook Bad');
		});

		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t', 'p']);
		nonWebhookTriggerRegistrar.register.mockImplementation(async (_workflow, _registration, id) => {
			if (id === 'p') throw new Error('poll failed');
		});

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{
				nodes: [
					node('webhook-ok', 'webhook', { name: 'Webhook OK' }),
					node('webhook-bad', 'webhook', { name: 'Webhook Bad' }),
					node('t', 'trigger'),
					node('p', 'poll'),
				],
				connections: {},
			},
			new Set(['webhook-ok', 'webhook-bad', 't', 'p']),
			'update',
			abort,
		);

		// Both registrars ran; each phase surfaced its own failure while keeping the
		// other phase's surviving node activated.
		expect(webhookTriggerRegistrar.register).toHaveBeenCalled();
		expect(nonWebhookTriggerRegistrar.register).toHaveBeenCalled();
		expect(outcome.activated.sort()).toEqual(['t', 'webhook-ok']);
		expect(outcome.failures.map((failure) => failure.nodeId).sort()).toEqual(['p', 'webhook-bad']);
	});

	test('isolates a webhook node that exhausts its retry budget, leaving other webhook nodes running', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookA = mock<IWebhookData>({ node: 'Webhook A' });
		const webhookB = mock<IWebhookData>({ node: 'Webhook B' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhookA, webhookB]);
		// Webhook A registers once; Webhook B fails transiently on every attempt.
		webhookTriggerRegistrar.register.mockImplementation(async ({ webhookData }) => {
			if (webhookData.node === 'Webhook B') throw new Error('registration failed');
		});
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({
				id: 'wf-1',
				name: 'Test workflow',
				staticData: {},
				settings: {},
			}),
			{
				nodes: [
					node('webhook-a', 'webhook', { name: 'Webhook A' }),
					node('webhook-b', 'webhook', { name: 'Webhook B' }),
				],
				connections: {},
			},
			new Set(['webhook-a', 'webhook-b']),
			'update',
			abort,
		);

		// Parallel fan-out: assert by membership, not order.
		expect(outcome.activated).toEqual(['webhook-a']);
		expect(outcome.failures).toHaveLength(1);
		expect(outcome.failures).toContainEqual({
			nodeId: 'webhook-b',
			nodeName: 'Webhook B',
			error: expect.objectContaining({ message: 'registration failed' }),
		});
		// Webhook B is retried up to its budget (1 success for A + MAX_ATTEMPTS for B).
		expect(webhookTriggerRegistrar.register).toHaveBeenCalledTimes(1 + MAX_ATTEMPTS);
		// The surviving node's webhook is never torn down by the failing node.
		expect(webhookTriggerRegistrar.deregister).not.toHaveBeenCalled();
		expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).not.toHaveBeenCalled();
	});

	test('activates a webhook node that recovers within its retry budget', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhook = mock<IWebhookData>({ node: 'Webhook A' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhook]);
		// Fails twice transiently, then succeeds within the attempt budget.
		webhookTriggerRegistrar.register
			.mockRejectedValueOnce(new Error('registration failed'))
			.mockRejectedValueOnce(new Error('registration failed'))
			.mockResolvedValueOnce(undefined);
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{ nodes: [node('webhook-a', 'webhook', { name: 'Webhook A' })], connections: {} },
			new Set(['webhook-a']),
			'update',
			abort,
		);

		expect(outcome).toEqual({ activated: ['webhook-a'], failures: [] });
		// Two transient failures then success within the budget.
		expect(webhookTriggerRegistrar.register).toHaveBeenCalledTimes(3);
	});

	test('records a deterministic webhook conflict as a failure without retry, keeping survivors', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const workflowRepository = mock<WorkflowRepository>();
		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const webhookA = mock<IWebhookData>({ node: 'Webhook A' });
		const webhookB = mock<IWebhookData>({ node: 'Webhook B' });
		const conflict = new WebhookPathTakenError('Webhook B');
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([webhookA, webhookB]);
		webhookTriggerRegistrar.register.mockImplementation(async ({ webhookData }) => {
			if (webhookData.node === 'Webhook B') throw conflict;
		});
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

		const activator = buildActivator({
			workflowRepository,
			webhookTriggerRegistrar,
			nonWebhookTriggerRegistrar,
		});

		const outcome = await activator.activate(
			mock<WorkflowEntity>({
				id: 'wf-1',
				name: 'Test workflow',
				staticData: {},
				settings: {},
			}),
			{
				nodes: [
					node('webhook-a', 'webhook', { name: 'Webhook A' }),
					node('webhook-b', 'webhook', { name: 'Webhook B' }),
				],
				connections: {},
			},
			new Set(['webhook-a', 'webhook-b']),
			'update',
			abort,
		);

		// Parallel fan-out: assert by membership, not order.
		expect(outcome.activated).toEqual(['webhook-a']);
		expect(outcome.failures).toHaveLength(1);
		expect(outcome.failures).toContainEqual({
			nodeId: 'webhook-b',
			nodeName: 'Webhook B',
			error: conflict,
		});
		// A deterministic conflict is recorded without retry (one call per node).
		expect(webhookTriggerRegistrar.register).toHaveBeenCalledTimes(2);
		// The surviving node's webhook is never torn down by the conflicting node.
		expect(webhookTriggerRegistrar.deregister).not.toHaveBeenCalled();
		expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).not.toHaveBeenCalled();
		expect(workflowRepository.updateWorkflowTriggerCount).toHaveBeenCalled();
	});

	test('records a node failure when one of its webhooks exhausts its retries, leaving the rest', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		const firstWebhook = mock<IWebhookData>({ node: 'Webhook' });
		const secondWebhook = mock<IWebhookData>({ node: 'Webhook' });
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([firstWebhook, secondWebhook]);
		// The node's first webhook registers; the second fails on every attempt.
		webhookTriggerRegistrar.register
			.mockResolvedValueOnce(undefined)
			.mockRejectedValue(new Error('second webhook failed'));
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{ nodes: [node('webhook-node', 'webhook', { name: 'Webhook' })], connections: {} },
			new Set(['webhook-node']),
			'update',
			abort,
		);

		expect(outcome.activated).toEqual([]);
		expect(outcome.failures).toEqual([
			{
				nodeId: 'webhook-node',
				nodeName: 'Webhook',
				error: expect.objectContaining({ message: 'second webhook failed' }),
			},
		]);
		// The first (already-registered) webhook of the node is left in place; no cleanup.
		expect(webhookTriggerRegistrar.deregister).not.toHaveBeenCalled();
		expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).not.toHaveBeenCalled();
	});

	test('isolates a failing non-webhook trigger, leaving the others running', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t', 'p']);
		nonWebhookTriggerRegistrar.register.mockImplementation(async (_workflow, _registration, id) => {
			if (id === 'p') throw new Error('poll failed');
		});

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{ nodes: [node('t', 'trigger'), node('p', 'poll')], connections: {} },
			new Set(['t', 'p']),
			'update',
			abort,
		);

		expect(outcome.activated).toEqual(expect.arrayContaining(['t']));
		expect(outcome.activated).toHaveLength(1);
		expect(outcome.failures).toEqual(
			expect.arrayContaining([
				{
					nodeId: 'p',
					nodeName: 'p',
					error: expect.objectContaining({ message: 'poll failed' }),
				},
			]),
		);
		expect(outcome.failures).toHaveLength(1);
		// 't' registers once; 'p' is retried up to its budget before being recorded as failed.
		expect(nonWebhookTriggerRegistrar.register).toHaveBeenCalledTimes(1 + MAX_ATTEMPTS);
	});

	test('activates a non-webhook trigger that recovers within its retry budget', async () => {
		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);

		const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);
		const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['p']);
		// Fails once transiently, then succeeds within the attempt budget.
		nonWebhookTriggerRegistrar.register
			.mockRejectedValueOnce(new Error('poll failed'))
			.mockResolvedValueOnce(undefined);

		const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

		const outcome = await activator.activate(
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
			{ nodes: [node('p', 'poll')], connections: {} },
			new Set(['p']),
			'update',
			abort,
		);

		expect(outcome).toEqual({ activated: ['p'], failures: [] });
		expect(nonWebhookTriggerRegistrar.register).toHaveBeenCalledTimes(2);
	});

	describe('runtime trigger failure recovery', () => {
		/**
		 * Activates a single active trigger node and returns the `onTriggerFailure`
		 * handler the activator wired into the registration, so a runtime failure
		 * can be simulated by invoking it directly.
		 */
		async function activateAndCaptureFailureHandler(deps: {
			nonWebhookTriggerRegistrar: MockProxy<NonWebhookTriggerRegistrar>;
			triggerExecutionContextFactory?: TriggerExecutionContextFactory;
			activationErrorsService?: ActivationErrorsService;
			errorReporter?: ErrorReporter;
			workflowStaticDataService?: WorkflowStaticDataService;
			workflowsConfig?: WorkflowsConfig;
			lifecycleLock?: WorkflowPublicationLifecycleLock;
		}) {
			vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate').mockResolvedValue(true);
			vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockResolvedValue(undefined);
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);

			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);

			deps.nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
				mock<PreparedNonWebhookTriggerRegistration>(),
			);
			deps.nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['t']);

			const activator = buildActivator({ webhookTriggerRegistrar, ...deps });

			await activator.activate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('t', 'trigger')], connections: {} },
				new Set(['t']),
				'update',
				abort,
			);

			const context = deps.nonWebhookTriggerRegistrar.createRegistrationContext.mock.calls[0][1];
			return context.onTriggerFailure;
		}

		const failure = {
			error: new Error('trigger crashed'),
			node: node('t', 'trigger'),
			workflowData: mock<IWorkflowDb>({ id: 'wf-1', name: 'Test workflow' }),
			mode: 'trigger' as const,
			activation: 'update' as const,
			isCurrentRegistration: () => true,
		};

		test('tears the node down, saves static data, surfaces the error and runs the error workflow, without starting the node again', async () => {
			const callOrder: string[] = [];
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.deregister.mockImplementation(async () => {
				callOrder.push('teardown');
			});
			nonWebhookTriggerRegistrar.register.mockImplementation(async () => {
				callOrder.push('reactivate');
			});
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			triggerExecutionContextFactory.executeErrorWorkflow.mockImplementation(() => {
				callOrder.push('error-workflow');
			});
			const activationErrorsService = mock<ActivationErrorsService>();
			activationErrorsService.register.mockImplementation(async () => {
				callOrder.push('register-error');
			});
			activationErrorsService.deregister.mockImplementation(async () => {
				callOrder.push('clear-error');
			});
			const workflowStaticDataService = mock<WorkflowStaticDataService>();
			workflowStaticDataService.saveStaticData.mockImplementation(async () => {
				callOrder.push('save-static');
			});

			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				triggerExecutionContextFactory,
				activationErrorsService,
				workflowStaticDataService,
			});
			// Drop the bookkeeping from the initial activation; only track the recovery.
			callOrder.length = 0;
			workflowStaticDataService.saveStaticData.mockClear();

			onTriggerFailure(failure);
			await flushPromises();

			expect(callOrder).toEqual(['teardown', 'save-static', 'register-error', 'error-workflow']);
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledWith(
				'wf-1',
				't',
				expect.any(Function),
			);
			expect(activationErrorsService.register).toHaveBeenCalledWith('wf-1', 'trigger crashed');
		});

		test('records the activation error before it releases the workflow lock', async () => {
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const activationErrorsService = mock<ActivationErrorsService>();
			let isLockedWhileRecording: boolean | undefined;
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar: mock<NonWebhookTriggerRegistrar>(),
				activationErrorsService,
				lifecycleLock,
			});
			activationErrorsService.register.mockImplementation(async () => {
				isLockedWhileRecording = lifecycleLock.isLocked('wf-1');
			});

			onTriggerFailure(failure);
			await flushPromises();

			expect(isLockedWhileRecording).toBe(true);
		});

		test('releases the workflow lock and runs the error workflow when recording the activation error stalls', async () => {
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const activationErrorsService = mock<ActivationErrorsService>();
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar: mock<NonWebhookTriggerRegistrar>(),
				activationErrorsService,
				triggerExecutionContextFactory,
				lifecycleLock,
			});
			activationErrorsService.register.mockReturnValue(new Promise(() => {}));
			vi.useFakeTimers();

			try {
				onTriggerFailure(failure);
				await vi.advanceTimersByTimeAsync(5_000);

				expect(lifecycleLock.isLocked('wf-1')).toBe(false);
				expect(activationErrorsService.register).toHaveBeenCalledTimes(1);
				expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		test('runs the error workflow with a workflow activation error wrapping the cause', async () => {
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();

			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar: mock<NonWebhookTriggerRegistrar>(),
				triggerExecutionContextFactory,
			});

			onTriggerFailure(failure);
			await flushPromises();

			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
			const [passedError, passedWorkflowData, passedMode] =
				triggerExecutionContextFactory.executeErrorWorkflow.mock.calls[0];
			expect(passedError).toBeInstanceOf(WorkflowActivationError);
			expect((passedError as WorkflowActivationError).node).toBe(failure.node);
			expect(passedError.message).toContain('"t"');
			expect(passedWorkflowData).toBe(failure.workflowData);
			expect(passedMode).toBe('trigger');
		});

		test('logs only, when the failing registration is no longer current', async () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const activationErrorsService = mock<ActivationErrorsService>();
			const errorReporter = mock<ErrorReporter>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				triggerExecutionContextFactory,
				activationErrorsService,
				errorReporter,
			});
			errorReporter.warn.mockClear();
			logger.info.mockClear();

			onTriggerFailure({ ...failure, isCurrentRegistration: () => false });
			await flushPromises();

			expect(logger.info).toHaveBeenCalledWith(
				'Ignored a runtime error of trigger node "t" from a connection that is not the current one',
				expect.objectContaining({ workflowId: 'wf-1', nodeId: 't' }),
			);
			expect(errorReporter.warn).not.toHaveBeenCalled();
			expect(nonWebhookTriggerRegistrar.deregister).not.toHaveBeenCalled();
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
			expect(activationErrorsService.register).not.toHaveBeenCalled();
		});

		test('surfaces the failure and runs the error workflow when the teardown fails', async () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const activationErrorsService = mock<ActivationErrorsService>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				triggerExecutionContextFactory,
				activationErrorsService,
			});
			nonWebhookTriggerRegistrar.deregister.mockRejectedValue(new Error('close failed'));

			onTriggerFailure(failure);
			await flushPromises();

			expect(activationErrorsService.register).toHaveBeenCalledWith('wf-1', 'trigger crashed');
			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
		});

		test('runs the error workflow and logs a recording failure when storing the activation error fails', async () => {
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const activationErrorsService = mock<ActivationErrorsService>();
			activationErrorsService.register.mockRejectedValue(new Error('cache unavailable'));
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar: mock<NonWebhookTriggerRegistrar>(),
				triggerExecutionContextFactory,
				activationErrorsService,
			});
			logger.error.mockClear();

			onTriggerFailure(failure);
			await flushPromises();

			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
			expect(logger.error.mock.calls.map(([message]) => message)).toEqual([
				'Failed to record the activation error of trigger node "t" of workflow "Test workflow" after a runtime failure',
			]);
		});

		test('waits for the workflow lock before it tears the failed node down', async () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				lifecycleLock,
			});
			const publication = createDeferredPromise();
			const heldByPublication = lifecycleLock.runExclusive({
				workflowId: 'wf-1',
				fn: async () => await publication.promise,
				signal: new AbortController().signal,
			});

			onTriggerFailure(failure);
			await flushPromises();
			expect(nonWebhookTriggerRegistrar.deregister).not.toHaveBeenCalled();

			publication.resolve();
			await heldByPublication;
			await flushPromises();
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledTimes(1);
		});

		test('saves static data before it releases the workflow lock', async () => {
			const workflowStaticDataService = mock<WorkflowStaticDataService>();
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar: mock<NonWebhookTriggerRegistrar>(),
				workflowStaticDataService,
				lifecycleLock,
			});
			workflowStaticDataService.saveStaticData.mockClear();
			const save = createDeferredPromise();
			workflowStaticDataService.saveStaticData.mockReturnValue(save.promise);

			onTriggerFailure(failure);
			await flushPromises();
			expect(lifecycleLock.isLocked('wf-1')).toBe(true);

			save.resolve();
			await flushPromises();
			expect(lifecycleLock.isLocked('wf-1')).toBe(false);
		});

		test('keeps the workflow lock until a teardown left pending by a failed durable removal settles', async () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				lifecycleLock,
			});
			const inMemoryTeardown = createDeferredPromise();
			nonWebhookTriggerRegistrar.deregister.mockImplementation(
				async (_workflowId, _nodeId, onDetached) => {
					onDetached?.(inMemoryTeardown.promise);
					throw new Error('durable job removal failed');
				},
			);

			onTriggerFailure(failure);
			await flushPromises();
			expect(lifecycleLock.isLocked('wf-1')).toBe(true);

			inMemoryTeardown.resolve();
			await flushPromises();
			expect(lifecycleLock.isLocked('wf-1')).toBe(false);
		});

		test('releases the workflow lock after half a lease when the teardown never settles', async () => {
			const LEASE_SECONDS = 0.02;
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const errorReporter = mock<ErrorReporter>();
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				errorReporter,
				lifecycleLock,
				workflowsConfig: mock<WorkflowsConfig>({
					useWorkflowPublicationService: true,
					publicationOutboxLeaseSeconds: LEASE_SECONDS,
				}),
			});
			errorReporter.error.mockClear();
			nonWebhookTriggerRegistrar.deregister.mockReturnValue(new Promise(() => {}));

			onTriggerFailure(failure);
			await new Promise((resolve) => setTimeout(resolve, LEASE_SECONDS * 1000 * 2));

			expect(lifecycleLock.isLocked('wf-1')).toBe(false);
			expect(errorReporter.error.mock.calls.map(([error]) => (error as Error).message)).toEqual([
				'Released the workflow lock while a runtime trigger teardown is still pending',
			]);
		});

		test('surfaces the failure and runs the error workflow when the teardown outlives the lock hold', async () => {
			const LEASE_SECONDS = 0.02;
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const activationErrorsService = mock<ActivationErrorsService>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				triggerExecutionContextFactory,
				activationErrorsService,
				workflowsConfig: mock<WorkflowsConfig>({
					useWorkflowPublicationService: true,
					publicationOutboxLeaseSeconds: LEASE_SECONDS,
				}),
			});
			nonWebhookTriggerRegistrar.deregister.mockReturnValue(new Promise(() => {}));

			onTriggerFailure(failure);
			await new Promise((resolve) => setTimeout(resolve, LEASE_SECONDS * 1000 * 2));

			expect(activationErrorsService.register).toHaveBeenCalledWith('wf-1', 'trigger crashed');
			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
		});

		test('reports a teardown that fails after it outlived the lock hold', async () => {
			const LEASE_SECONDS = 0.02;
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const errorReporter = mock<ErrorReporter>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				errorReporter,
				workflowsConfig: mock<WorkflowsConfig>({
					useWorkflowPublicationService: true,
					publicationOutboxLeaseSeconds: LEASE_SECONDS,
				}),
			});
			errorReporter.error.mockClear();
			const lateTeardown = createDeferredPromise();
			nonWebhookTriggerRegistrar.deregister.mockReturnValue(lateTeardown.promise);

			onTriggerFailure(failure);
			await new Promise((resolve) => setTimeout(resolve, LEASE_SECONDS * 1000 * 2));
			lateTeardown.reject(new Error('durable job removal failed'));
			await flushPromises();

			expect(errorReporter.error.mock.calls.map(([error]) => (error as Error).message)).toEqual([
				'Released the workflow lock while a runtime trigger teardown is still pending',
				'durable job removal failed',
			]);
		});

		test('starts one recovery for two back-to-back failures of the same node', async () => {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			const onTriggerFailure = await activateAndCaptureFailureHandler({
				nonWebhookTriggerRegistrar,
				triggerExecutionContextFactory,
			});
			let isRegistrationCurrent = true;
			nonWebhookTriggerRegistrar.deregister.mockImplementation(async () => {
				isRegistrationCurrent = false;
			});
			const sameConnectionFailure = {
				...failure,
				isCurrentRegistration: () => isRegistrationCurrent,
			};

			onTriggerFailure(sameConnectionFailure);
			onTriggerFailure(sameConnectionFailure);
			await flushPromises();

			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
		});
	});

	describe('metrics events', () => {
		const getEmissions = (event: string) =>
			eventService.emit.mock.calls
				.filter((call) => call[0] === event)
				.map((call) => call[1] as Record<string, unknown>);

		test('activate emits a success operation and success node count when all nodes activate', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([
				mock<IWebhookData>({ node: 'Webhook A' }),
			]);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			await activator.activate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('webhook-a', 'webhook', { name: 'Webhook A' })], connections: {} },
				new Set(['webhook-a']),
				'update',
				abort,
			);

			expect(getEmissions('workflow-publication-trigger-operation')).toContainEqual(
				expect.objectContaining({ operation: 'activate', result: 'success' }),
			);
			expect(getEmissions('workflow-publication-trigger-node-operations')).toContainEqual(
				expect.objectContaining({ operation: 'activate', result: 'success', count: 1 }),
			);
		});

		test('activate emits a failure operation and failure node count when a node fails', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([
				mock<IWebhookData>({ node: 'Webhook B' }),
			]);
			webhookTriggerRegistrar.register.mockRejectedValue(new WebhookPathTakenError('Webhook B'));
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			await activator.activate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('webhook-b', 'webhook', { name: 'Webhook B' })], connections: {} },
				new Set(['webhook-b']),
				'update',
				abort,
			);

			expect(getEmissions('workflow-publication-trigger-operation')).toContainEqual(
				expect.objectContaining({ operation: 'activate', result: 'failure' }),
			);
			expect(getEmissions('workflow-publication-trigger-node-operations')).toContainEqual(
				expect.objectContaining({ operation: 'activate', result: 'failure', count: 1 }),
			);
		});

		test('deactivate emits a success operation and deactivated node count', async () => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([]);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['trigger-a']);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });

			await activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('trigger-a', 'trigger')], connections: {} },
				new Set(['trigger-a']),
				abort,
			);

			expect(getEmissions('workflow-publication-trigger-operation')).toContainEqual(
				expect.objectContaining({ operation: 'deactivate', result: 'success' }),
			);
			expect(getEmissions('workflow-publication-trigger-node-operations')).toContainEqual(
				expect.objectContaining({ operation: 'deactivate', result: 'success', count: 1 }),
			);
		});
	});

	describe('abort', () => {
		beforeEach(() => {
			vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate').mockResolvedValue(true);
			vi.spyOn(WorkflowExpression.prototype, 'releaseIsolate').mockResolvedValue();
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
		});

		test('records a node whose registration hangs as failed once the signal aborts, keeping other nodes', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
				mock<PreparedNonWebhookTriggerRegistration>(),
			);
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['ok', 'stuck']);
			nonWebhookTriggerRegistrar.register.mockImplementation(async (_workflow, _reg, nodeId) => {
				if (nodeId === 'stuck') await new Promise(() => {});
			});

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const controller = new AbortController();
			const onDetached = vi.fn();

			const activation = activator.activate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('ok', 'trigger'), node('stuck', 'trigger')], connections: {} },
				new Set(['ok', 'stuck']),
				'update',
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			const outcome = await activation;
			expect(outcome.activated).toEqual(['ok']);
			expect(outcome.failures).toEqual([
				expect.objectContaining({
					nodeId: 'stuck',
					error: expect.objectContaining({ message: 'deadline' }),
				}),
			]);
			// The hung registration is handed back so the caller can outlive it.
			expect(onDetached).toHaveBeenCalledTimes(1);
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		});

		test('a deactivation whose teardown hangs rejects with the abort reason once the signal fires', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([]);
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue(['stuck']);
			nonWebhookTriggerRegistrar.deregister.mockImplementation(
				async () => await new Promise(() => {}),
			);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const controller = new AbortController();
			const onDetached = vi.fn();

			const deactivation = activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{ nodes: [node('stuck', 'trigger')], connections: {} },
				new Set(['stuck']),
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			await expect(deactivation).rejects.toThrow('deadline');
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		});

		test('an aborted deactivation rejects with the abort reason, not an earlier webhook failure', async () => {
			// One webhook fails with a UserError (policy: abandon silently) before a
			// sibling's hang triggers the deadline abort. The operation must fail
			// with the abort reason — blaming the UserError would mark the record
			// failed with an error the code explicitly abandons.
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookBroken = mock<IWebhookData>({ node: 'Webhook Broken', path: 'broken' });
			const webhookStuck = mock<IWebhookData>({ node: 'Webhook Stuck', path: 'hang' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) =>
				node.name === 'Webhook Broken' ? [webhookBroken] : [webhookStuck],
			);
			webhookTriggerRegistrar.deregister.mockImplementation(async ({ webhookData }) => {
				if (webhookData.path === 'hang') await new Promise(() => {});
				throw new UserError('Credential with ID "c-1" does not exist for type "trelloApi".');
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const controller = new AbortController();

			const deactivation = activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('broken-node', 'webhook', { name: 'Webhook Broken' }),
						node('stuck-node', 'webhook', { name: 'Webhook Stuck' }),
					],
					connections: {},
				},
				new Set(['broken-node', 'stuck-node']),
				{ signal: controller.signal, onDetached: vi.fn() },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			await expect(deactivation).rejects.toThrow('deadline');
		});

		test('clears all target webhook rows up front even when a deregistration hangs into the abort', async () => {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			const webhookOk = mock<IWebhookData>({ node: 'Webhook OK', path: 'ok' });
			const webhookStuck = mock<IWebhookData>({ node: 'Webhook Stuck', path: 'hang' });
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockImplementation((_workflow, node) =>
				node.name === 'Webhook OK' ? [webhookOk] : [webhookStuck],
			);
			webhookTriggerRegistrar.deregister.mockImplementation(async ({ webhookData }) => {
				if (webhookData.path === 'hang') await new Promise(() => {});
				return webhookData.node;
			});
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockReturnValue([]);

			const activator = buildActivator({ webhookTriggerRegistrar, nonWebhookTriggerRegistrar });
			const controller = new AbortController();

			const deactivation = activator.deactivate(
				mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} }),
				{
					nodes: [
						node('ok-node', 'webhook', { name: 'Webhook OK' }),
						node('stuck-node', 'webhook', { name: 'Webhook Stuck' }),
					],
					connections: {},
				},
				new Set(['ok-node', 'stuck-node']),
				{ signal: controller.signal, onDetached: vi.fn() },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			// Executions stop regardless of external teardown: rows for every target
			// node were deleted before the external calls, and the abort still
			// surfaces so the record is retried for external cleanup.
			await expect(deactivation).rejects.toThrow('deadline');
			expect(webhookTriggerRegistrar.clearWorkflowWebhooksForNodes).toHaveBeenCalledWith('wf-1', [
				'Webhook OK',
				'Webhook Stuck',
			]);
		});
	});

	describe('async trigger registrar', () => {
		function createAsyncTriggerRegistrar(
			handledTypes: string[] = ['leased'],
			registered: string[] = [],
		) {
			const registeredIds = new Set(registered);
			return {
				handles: vi.fn(({ type }: Pick<INode, 'type' | 'typeVersion'>) =>
					handledTypes.includes(type),
				),
				register: vi.fn(async (_workflowId: string, nodes: INode[]) => {
					for (const registeredNode of nodes) registeredIds.add(registeredNode.id);
				}),
				deregister: vi.fn(async (_workflowId: string, nodeIds: string[]) => {
					for (const nodeId of nodeIds) registeredIds.delete(nodeId);
				}),
				registeredNodeIds: vi.fn(async (_workflowId: string) => new Set(registeredIds)),
			} satisfies AsyncTriggerRegistrar;
		}

		function createLeasedNodeTypes() {
			const nodeTypes = createNodeTypes();
			const base = createNodeTypes();
			nodeTypes.getByNameAndVersion.mockImplementation((type: string, version?: number) =>
				base.getByNameAndVersion(type === 'leased' ? 'trigger' : type, version),
			);
			return nodeTypes;
		}

		function createInMemoryRegistrar(registered: string[] = []) {
			const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
			nonWebhookTriggerRegistrar.getTriggerNodeIds.mockImplementation((workflow) =>
				[...workflow.getTriggerNodes(), ...workflow.getPollNodes()].map(
					(triggerNode) => triggerNode.id,
				),
			);
			nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds.mockReturnValue(new Set(registered));
			nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
				mock<PreparedNonWebhookTriggerRegistration>(),
			);
			return nonWebhookTriggerRegistrar;
		}

		function createWebhookRegistrar() {
			const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
			webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);
			webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([]);
			webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set());
			return webhookTriggerRegistrar;
		}

		const dbWorkflow = () =>
			mock<WorkflowEntity>({ id: 'wf-1', name: 'Test workflow', staticData: {}, settings: {} });

		beforeEach(() => {
			vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
				mock<IWorkflowExecuteAdditionalData>(),
			);
		});

		test('classifies handled nodes as persisted', () => {
			const activator = buildActivator({ nodeTypes: createLeasedNodeTypes() });
			activator.setAsyncTriggerRegistrar(createAsyncTriggerRegistrar());

			const kinds = activator.getTriggerKinds([
				node('l', 'leased'),
				node('t', 'trigger'),
				node('w', 'webhook'),
			]);

			expect(kinds).toEqual(
				new Map([
					['l', 'persisted'],
					['t', 'in-memory'],
					['w', 'persisted'],
				]),
			);
		});

		test('never reports a handled node as missing from memory', () => {
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(createAsyncTriggerRegistrar());

			const result = activator.getUnregisteredNonWebhookTriggerNodeIds('wf-1', [
				node('l', 'leased'),
				node('t', 'trigger'),
			]);

			expect(result).toEqual(new Set(['t']));
		});

		test('reports enabled handled nodes the registrar has not registered', async () => {
			const webhookTriggerRegistrar = createWebhookRegistrar();
			webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set(['w']));
			const registrar = createAsyncTriggerRegistrar(['leased'], ['registered']);
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				webhookTriggerRegistrar,
			});
			activator.setAsyncTriggerRegistrar(registrar);

			const result = await activator.getNodesWithUnregisteredWebhooks(
				dbWorkflow(),
				{
					nodes: [
						node('registered', 'leased'),
						node('missing', 'leased'),
						node('disabled', 'leased', { disabled: true }),
						node('w', 'webhook'),
					],
					connections: {},
				},
				abort,
			);

			expect(result).toEqual(new Set(['w', 'missing']));
			expect(registrar.registeredNodeIds).toHaveBeenCalledWith('wf-1');
		});

		test('a check whose registrar read hangs rejects with the abort reason once the signal fires', async () => {
			const registrar = createAsyncTriggerRegistrar();
			registrar.registeredNodeIds.mockImplementation(async () => await new Promise(() => {}));
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const controller = new AbortController();
			const onDetached = vi.fn();

			const check = activator.getNodesWithUnregisteredWebhooks(
				dbWorkflow(),
				{ nodes: [node('a', 'leased')], connections: {} },
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			await expect(check).rejects.toThrow('deadline');
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		}, 1000);

		test('keeps versions of a handled type that the registrar declines on the leader', async () => {
			const nonWebhookTriggerRegistrar = createInMemoryRegistrar();
			const registrar = createAsyncTriggerRegistrar();
			registrar.handles.mockImplementation(
				({ type, typeVersion }: Pick<INode, 'type' | 'typeVersion'>) =>
					type === 'leased' && typeVersion >= 2,
			);
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar,
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const v1 = node('v1', 'leased');
			const v2 = node('v2', 'leased', { typeVersion: 2 });

			expect(activator.getTriggerKinds([v1, v2])).toEqual(
				new Map([
					['v1', 'in-memory'],
					['v2', 'persisted'],
				]),
			);

			const outcome = await activator.activate(
				dbWorkflow(),
				{ nodes: [v1, v2], connections: {} },
				new Set(['v1', 'v2']),
				'update',
				abort,
			);

			expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [v2]);
			expect(nonWebhookTriggerRegistrar.register).toHaveBeenCalledExactlyOnceWith(
				expect.anything(),
				expect.anything(),
				'v1',
			);
			expect([...outcome.activated].sort()).toEqual(['v1', 'v2']);
		});

		test('judges a handled node whose type has webhook methods only by the registrar', async () => {
			const nodeTypes = createNodeTypes();
			const base = createNodeTypes();
			nodeTypes.getByNameAndVersion.mockImplementation((type: string, version?: number) =>
				base.getByNameAndVersion(type === 'leased-webhook' ? 'webhook' : type, version),
			);
			const webhookTriggerRegistrar = createWebhookRegistrar();
			webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks.mockImplementation(
				async (_workflow, _additionalData, nodeIds) => new Set(nodeIds),
			);
			const registrar = createAsyncTriggerRegistrar(['leased-webhook'], ['lw']);
			const activator = buildActivator({ nodeTypes, webhookTriggerRegistrar });
			activator.setAsyncTriggerRegistrar(registrar);

			const result = await activator.getNodesWithUnregisteredWebhooks(
				dbWorkflow(),
				{
					nodes: [node('lw', 'leased-webhook'), node('w', 'webhook')],
					connections: {},
				},
				abort,
			);

			expect(result).toEqual(new Set(['w']));
		});

		test('passes the requested handled nodes to the registrar instead of registering them in memory', async () => {
			const nonWebhookTriggerRegistrar = createInMemoryRegistrar();
			const registrar = createAsyncTriggerRegistrar();
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar,
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const leasedA = node('a', 'leased');
			const leasedB = node('b', 'leased');

			const outcome = await activator.activate(
				dbWorkflow(),
				{
					nodes: [leasedA, leasedB, node('not-requested', 'leased'), node('t', 'trigger')],
					connections: {},
				},
				new Set(['a', 'b', 't']),
				'update',
				abort,
			);

			expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [leasedA, leasedB]);
			expect(nonWebhookTriggerRegistrar.register).toHaveBeenCalledExactlyOnceWith(
				expect.anything(),
				expect.anything(),
				't',
			);
			expect([...outcome.activated].sort()).toEqual(['a', 'b', 't']);
			expect(outcome.failures).toEqual([]);
		});

		test('fails every handled node of the call with the register error and leaves leader nodes activated', async () => {
			const error = new Error('lease store down');
			const registrar = createAsyncTriggerRegistrar();
			registrar.register.mockRejectedValue(error);
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);

			const outcome = await activator.activate(
				dbWorkflow(),
				{
					nodes: [node('a', 'leased'), node('b', 'leased'), node('t', 'trigger')],
					connections: {},
				},
				new Set(['a', 'b', 't']),
				'update',
				abort,
			);

			expect(outcome.activated).toEqual(['t']);
			expect(outcome.failures).toHaveLength(2);
			expect(outcome.failures).toEqual(
				expect.arrayContaining([
					{ nodeId: 'a', nodeName: 'a', error },
					{ nodeId: 'b', nodeName: 'b', error },
				]),
			);
		});

		test('passes handled nodes to the registrar on deactivation instead of the in-memory registry', async () => {
			const nonWebhookTriggerRegistrar = createInMemoryRegistrar(['t']);
			const registrar = createAsyncTriggerRegistrar(['leased'], ['a']);
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar,
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);

			await activator.deactivate(
				dbWorkflow(),
				{ nodes: [node('a', 'leased'), node('t', 'trigger')], connections: {} },
				new Set(['a', 't']),
				abort,
			);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['a']);
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				't',
				expect.any(Function),
			);
		});

		test('fails deactivation when the registrar cannot deregister', async () => {
			const registrar = createAsyncTriggerRegistrar(['leased'], ['a']);
			registrar.deregister.mockRejectedValue(new Error('lease store down'));
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);

			await expect(
				activator.deactivate(
					dbWorkflow(),
					{ nodes: [node('a', 'leased')], connections: {} },
					new Set(['a']),
					abort,
				),
			).rejects.toThrow('lease store down');
		});

		test('abandons handled nodes whose registrar deregistration fails with a UserError', async () => {
			const registrar = createAsyncTriggerRegistrar(['leased'], ['a']);
			registrar.deregister.mockRejectedValue(
				new WorkflowDeactivationError('Failed to deactivate trigger of workflow ID "wf-1"', {
					cause: new UserError('teardown broken'),
				}),
			);
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);

			await activator.deactivate(
				dbWorkflow(),
				{ nodes: [node('a', 'leased')], connections: {} },
				new Set(['a']),
				abort,
			);

			expect(logger.warn).toHaveBeenCalledWith(
				'Abandoned trigger whose deregistration can never succeed',
				{
					workflowId: 'wf-1',
					nodeId: 'a',
					error: 'Failed to deactivate trigger of workflow ID "wf-1"',
				},
			);
		});

		test('passes unresolvable handled nodes to the registrar by type without loading the type', async () => {
			const nodeTypes = createNodeTypes();
			const registrar = createAsyncTriggerRegistrar(['n8n-nodes-gone.trigger']);
			const activator = buildActivator({
				nodeTypes,
				webhookTriggerRegistrar: createWebhookRegistrar(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);

			await activator.deregisterUnresolvableNodes(
				'wf-1',
				[node('x', 'n8n-nodes-gone.trigger'), node('y', 'n8n-nodes-gone.other')],
				abort,
			);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['x']);
			expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
		});

		test('tears down unresolvable handled nodes only through the registrar', async () => {
			const nonWebhookTriggerRegistrar = createInMemoryRegistrar();
			const registrar = createAsyncTriggerRegistrar(['n8n-nodes-gone.trigger']);
			const activator = buildActivator({
				nodeTypes: createNodeTypes(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
				nonWebhookTriggerRegistrar,
			});
			activator.setAsyncTriggerRegistrar(registrar);

			await activator.deregisterUnresolvableNodes(
				'wf-1',
				[node('x', 'n8n-nodes-gone.trigger'), node('y', 'n8n-nodes-gone.other')],
				abort,
			);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['x']);
			expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				'y',
				abort.onDetached,
			);
		});

		test('records handled nodes whose registration hangs as failed once the signal aborts', async () => {
			const registrar = createAsyncTriggerRegistrar();
			registrar.register.mockImplementation(async () => await new Promise(() => {}));
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const controller = new AbortController();
			const onDetached = vi.fn();

			const activation = activator.activate(
				dbWorkflow(),
				{ nodes: [node('a', 'leased')], connections: {} },
				new Set(['a']),
				'update',
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			const outcome = await activation;
			expect(outcome.activated).toEqual([]);
			expect(outcome.failures).toEqual([
				expect.objectContaining({
					nodeId: 'a',
					error: expect.objectContaining({ message: 'deadline' }),
				}),
			]);
			expect(onDetached).toHaveBeenCalledTimes(1);
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		}, 1000);

		test('a deactivation whose registrar deregistration hangs rejects with the abort reason once the signal fires', async () => {
			const registrar = createAsyncTriggerRegistrar(['leased'], ['a']);
			registrar.deregister.mockImplementation(async () => await new Promise(() => {}));
			const activator = buildActivator({
				nodeTypes: createLeasedNodeTypes(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const controller = new AbortController();
			const onDetached = vi.fn();

			const deactivation = activator.deactivate(
				dbWorkflow(),
				{ nodes: [node('a', 'leased')], connections: {} },
				new Set(['a']),
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			await expect(deactivation).rejects.toThrow('deadline');
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		}, 1000);

		test('an unresolvable node teardown whose registrar deregistration hangs rejects with the abort reason once the signal fires', async () => {
			const registrar = createAsyncTriggerRegistrar(['n8n-nodes-gone.trigger']);
			registrar.deregister.mockImplementation(async () => await new Promise(() => {}));
			const activator = buildActivator({
				nodeTypes: createNodeTypes(),
				webhookTriggerRegistrar: createWebhookRegistrar(),
				nonWebhookTriggerRegistrar: createInMemoryRegistrar(),
			});
			activator.setAsyncTriggerRegistrar(registrar);
			const controller = new AbortController();
			const onDetached = vi.fn();

			const teardown = activator.deregisterUnresolvableNodes(
				'wf-1',
				[node('x', 'n8n-nodes-gone.trigger')],
				{ signal: controller.signal, onDetached },
			);
			await flushPromises();
			controller.abort(new Error('deadline'));

			await expect(teardown).rejects.toThrow('deadline');
			expect(onDetached).toHaveBeenCalledWith(expect.any(Promise));
		}, 1000);
	});

	describe('async trigger results', () => {
		const leasedNode = node('n-1', 'leased', { name: 'Leased trigger' });

		const publishedWorkflow = (nodes: INode[] = [leasedNode]) =>
			({ id: 'wf-1', name: 'Test workflow', nodes, connections: {} }) as unknown as IWorkflowBase;

		function setup(published: IWorkflowBase | null) {
			const triggerExecutionContextFactory = mock<TriggerExecutionContextFactory>();
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValue(published);
			const activationErrorsService = mock<ActivationErrorsService>();
			const errorReporter = mock<ErrorReporter>();
			const lifecycleLock = new WorkflowPublicationLifecycleLock();
			const nodeTypes = createNodeTypes();
			const base = createNodeTypes();
			nodeTypes.getByNameAndVersion.mockImplementation((type: string, version?: number) =>
				base.getByNameAndVersion(type === 'leased' ? 'trigger' : type, version),
			);
			const activator = buildActivator({
				triggerExecutionContextFactory,
				activationErrorsService,
				errorReporter,
				lifecycleLock,
				nodeTypes,
			});
			activator.setAsyncTriggerRegistrar(
				mock<AsyncTriggerRegistrar>({ handles: ({ type }) => type === 'leased' }),
			);
			return {
				activator,
				triggerExecutionContextFactory,
				activationErrorsService,
				errorReporter,
				lifecycleLock,
			};
		}

		test('reports a failure of a published node as an activation error and runs the error workflow', async () => {
			const published = publishedWorkflow();
			const { activator, triggerExecutionContextFactory, activationErrorsService, errorReporter } =
				setup(published);
			const error = new Error('lease lost');

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, error);

			expect(triggerExecutionContextFactory.findPublishedWorkflowData.mock.calls[0][0]).toBe(
				'wf-1',
			);
			expect(activationErrorsService.register).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				'lease lost',
			);
			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
			const [passedError, passedWorkflowData, passedMode] =
				triggerExecutionContextFactory.executeErrorWorkflow.mock.calls[0];
			expect(passedError).toBeInstanceOf(WorkflowActivationError);
			expect((passedError as WorkflowActivationError).node).toEqual(leasedNode);
			expect(passedError.cause).toBe(error);
			expect((passedError as WorkflowActivationError).level).toBe('warning');
			expect(passedError.message).toBe('The trigger node "Leased trigger" failed at runtime');
			expect(passedWorkflowData).toBe(published);
			expect(passedMode).toBe('trigger');
			expect(errorReporter.warn).toHaveBeenCalledExactlyOnceWith(passedError, {
				extra: expect.objectContaining({
					workflowId: 'wf-1',
					nodeId: 'n-1',
					nodeName: 'Leased trigger',
					mode: 'trigger',
				}),
				shouldBeLogged: true,
			});
		});

		test('ignores a failure for an unpublished workflow', async () => {
			const { activator, triggerExecutionContextFactory, activationErrorsService, errorReporter } =
				setup(null);

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(activationErrorsService.register).not.toHaveBeenCalled();
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
			expect(errorReporter.warn).not.toHaveBeenCalled();
		});

		test('ignores a failure for a node missing from the published version', async () => {
			const { activator, triggerExecutionContextFactory, activationErrorsService, errorReporter } =
				setup(publishedWorkflow([node('other', 'leased')]));

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(activationErrorsService.register).not.toHaveBeenCalled();
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
			expect(errorReporter.warn).not.toHaveBeenCalled();
		});

		test('ignores a failure for a node whose registration changed in the published version', async () => {
			const republishedNode = { ...leasedNode, parameters: { interval: 5 } };
			const { activator, triggerExecutionContextFactory, activationErrorsService, errorReporter } =
				setup(publishedWorkflow([republishedNode]));

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(activationErrorsService.register).not.toHaveBeenCalled();
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
			expect(errorReporter.warn).not.toHaveBeenCalled();
		});

		test('ignores a failure for a node disabled in the published version', async () => {
			const { activator, triggerExecutionContextFactory, activationErrorsService, errorReporter } =
				setup(publishedWorkflow([{ ...leasedNode, disabled: true }]));

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(activationErrorsService.register).not.toHaveBeenCalled();
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
			expect(errorReporter.warn).not.toHaveBeenCalled();
		});

		test('reads the published version only after a publication holding the workflow lock ends', async () => {
			const { activator, triggerExecutionContextFactory, lifecycleLock } = setup(
				publishedWorkflow(),
			);
			const publication = createDeferredPromise();
			const held = lifecycleLock.runExclusive({
				workflowId: 'wf-1',
				fn: async () => await publication.promise,
				signal: new AbortController().signal,
			});

			const report = activator.reportAsyncTriggerFailure(
				'wf-1',
				leasedNode,
				new Error('lease lost'),
			);
			await flushPromises();
			expect(triggerExecutionContextFactory.findPublishedWorkflowData).not.toHaveBeenCalled();

			publication.resolve();
			await Promise.all([held, report]);
			expect(triggerExecutionContextFactory.findPublishedWorkflowData).toHaveBeenCalled();
		});

		test('clears the recorded error when a version with a changed node is published during the record', async () => {
			const { activator, triggerExecutionContextFactory, activationErrorsService } = setup(
				publishedWorkflow(),
			);
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValueOnce(
				publishedWorkflow(),
			);
			triggerExecutionContextFactory.findPublishedWorkflowData.mockResolvedValueOnce(
				publishedWorkflow([{ ...leasedNode, parameters: { interval: 5 } }]),
			);

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(activationErrorsService.deregister).toHaveBeenCalledExactlyOnceWith('wf-1');
			expect(triggerExecutionContextFactory.executeErrorWorkflow).not.toHaveBeenCalled();
		});

		test('logs the trigger error and settles when the published workflow cannot be read', async () => {
			const { activator, triggerExecutionContextFactory } = setup(publishedWorkflow());
			triggerExecutionContextFactory.findPublishedWorkflowData.mockRejectedValue(
				new Error('database down'),
			);
			const error = new Error('lease lost');

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, error);

			expect(logger.error).toHaveBeenCalledWith(
				expect.any(String),
				expect.objectContaining({ workflowId: 'wf-1', triggerError: error }),
			);
		});

		test('releases the workflow lock when reading the published workflow stalls', async () => {
			const { activator, triggerExecutionContextFactory, lifecycleLock } = setup(
				publishedWorkflow(),
			);
			triggerExecutionContextFactory.findPublishedWorkflowData.mockReturnValue(
				new Promise(() => {}),
			);
			vi.useFakeTimers();

			try {
				void activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));
				await vi.advanceTimersByTimeAsync(5_000);

				expect(lifecycleLock.isLocked('wf-1')).toBe(false);
			} finally {
				vi.useRealTimers();
			}
		});

		test('runs the error workflow when recording the activation error fails', async () => {
			const { activator, triggerExecutionContextFactory, activationErrorsService } = setup(
				publishedWorkflow(),
			);
			activationErrorsService.register.mockRejectedValue(new Error('cache down'));

			await activator.reportAsyncTriggerFailure('wf-1', leasedNode, new Error('lease lost'));

			expect(triggerExecutionContextFactory.executeErrorWorkflow).toHaveBeenCalledTimes(1);
		});

		test('clears the activation error when a published workflow recovers', async () => {
			const { activator, activationErrorsService } = setup(publishedWorkflow());

			await activator.reportAsyncTriggerRecovered('wf-1');

			expect(activationErrorsService.deregister).toHaveBeenCalledExactlyOnceWith('wf-1');
		});

		test('clears the error of a failure queued on the workflow lock before a later recovery', async () => {
			const { activator, activationErrorsService, lifecycleLock } = setup(publishedWorkflow());
			const publication = createDeferredPromise();
			const held = lifecycleLock.runExclusive({
				workflowId: 'wf-1',
				fn: async () => await publication.promise,
				signal: new AbortController().signal,
			});

			const failure = activator.reportAsyncTriggerFailure(
				'wf-1',
				leasedNode,
				new Error('lease lost'),
			);
			const recovery = activator.reportAsyncTriggerRecovered('wf-1');
			publication.resolve();
			await Promise.all([held, failure, recovery]);

			expect(activationErrorsService.deregister.mock.invocationCallOrder[0]).toBeGreaterThan(
				activationErrorsService.register.mock.invocationCallOrder[0],
			);
		});

		test('keeps the activation error on recovery when the workflow also has a leader trigger', async () => {
			const { activator, activationErrorsService } = setup(
				publishedWorkflow([leasedNode, node('t', 'trigger')]),
			);

			await activator.reportAsyncTriggerRecovered('wf-1');

			expect(activationErrorsService.deregister).not.toHaveBeenCalled();
		});

		test('ignores a recovery for an unpublished workflow', async () => {
			const { activator, activationErrorsService } = setup(null);

			await activator.reportAsyncTriggerRecovered('wf-1');

			expect(activationErrorsService.deregister).not.toHaveBeenCalled();
		});
	});
});
