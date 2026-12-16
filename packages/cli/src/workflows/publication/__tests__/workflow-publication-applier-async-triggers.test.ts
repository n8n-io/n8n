import type { Logger } from '@n8n/backend-common';
import type { EventService, WorkflowPublishedDataService } from '@n8n/backend-services';
import type { WorkflowsConfig } from '@n8n/config';
import { NODE_ID_MAX_LENGTH } from '@n8n/constants';
import type {
	WorkflowEntity,
	WorkflowHistory,
	WorkflowHistoryRepository,
	WorkflowPublicationOutbox,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersion as WorkflowPublishedVersionEntity,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import { WorkflowPublicationReason } from '@n8n/db';
import { UserError } from '@n8n/errors';
import type { ErrorReporter, Span, Tracing } from 'n8n-core';
import { UnrecognizedNodeTypeError } from 'n8n-core';
import type { INode, INodeType, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { ActivationErrorsService } from '@/activation-errors.service';
import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import type { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';
import type { WorkflowScheduledJobOwner } from '@/scheduling/workflow-scheduled-job-owner';
import type { OwnershipService } from '@/services/ownership.service';
import type { Telemetry } from '@/telemetry';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { PublicationLifecycleHooks } from '@/workflows/publication/publication-lifecycle-hooks';
import { WorkflowPublicationApplier } from '@/workflows/publication/workflow-publication-applier';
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
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';
import type { WorkflowService } from '@/workflows/workflow.service';

vi.mock('@n8n/utils/sleep', () => ({
	sleep: vi.fn(),
}));

const LEASED_TYPE = 'leased';
const GONE_TYPE = 'n8n-nodes-gone.trigger';
const GONE_OTHER_TYPE = 'n8n-nodes-gone.other';
const IMAP_TYPE = 'n8n-nodes-base.emailReadImap';

function createAsyncTriggerRegistrar(registered: string[] = []) {
	const registeredIds = new Set(registered);
	return {
		handles: vi.fn(({ type }: Pick<INode, 'type' | 'typeVersion'>) =>
			[LEASED_TYPE, GONE_TYPE, IMAP_TYPE].includes(type),
		),
		register: vi.fn(async (_workflowId: string, nodes: INode[]) => {
			for (const node of nodes) registeredIds.add(node.id);
		}),
		deregister: vi.fn(async (_workflowId: string, nodeIds: string[]) => {
			for (const nodeId of nodeIds) registeredIds.delete(nodeId);
		}),
		registeredNodeIds: vi.fn(async (_workflowId: string) => new Set(registeredIds)),
	} satisfies AsyncTriggerRegistrar;
}

describe('WorkflowPublicationApplier with an async trigger registrar', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const workflowPublishedVersionRepository = mock<WorkflowPublishedVersionRepository>();
	const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
	const nodeTypes = mock<NodeTypes>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const ownershipService = mock<OwnershipService>();
	const workflowScheduledJobOwner = mock<WorkflowScheduledJobOwner>();
	const durableJobProvisioner = mock<DurableJobProvisioner>();
	const credentialsPermissionChecker = mock<CredentialsPermissionChecker>();
	const workflowPublisherService = mock<WorkflowPublisherService>();
	const triggerStatusRepository = mock<WorkflowPublicationTriggerStatusRepository>();
	const tracing = mock<Tracing>();
	const webhookTriggerRegistrar = mock<WebhookTriggerRegistrar>();
	const nonWebhookTriggerRegistrar = mock<NonWebhookTriggerRegistrar>();
	const inMemory = new Set<string>();

	const activator = new WorkflowTriggerActivator(
		logger,
		mock<ErrorReporter>(),
		nodeTypes,
		workflowRepository,
		mock<WorkflowStaticDataService>(),
		mock<WorkflowsConfig>({ useWorkflowPublicationService: true }),
		mock<TriggerExecutionContextFactory>(),
		webhookTriggerRegistrar,
		nonWebhookTriggerRegistrar,
		mock<TriggerCountService>(),
		mock<ActivationErrorsService>(),
		tracing,
		mock<EventService>(),
		new WorkflowPublicationLifecycleLock(),
	);

	const applier = new WorkflowPublicationApplier(
		logger,
		workflowRepository,
		workflowHistoryRepository,
		workflowPublishedVersionRepository,
		activator,
		workflowPublishedDataService,
		nodeTypes,
		mock<WorkflowService>(),
		mock<Telemetry>(),
		policyEnforcementService,
		ownershipService,
		workflowScheduledJobOwner,
		durableJobProvisioner,
		credentialsPermissionChecker,
		workflowPublisherService,
		triggerStatusRepository,
		mock<PublicationLifecycleHooks>(),
	);

	const abort = { signal: new AbortController().signal, onDetached: vi.fn() };

	let registrar: ReturnType<typeof createAsyncTriggerRegistrar>;

	function useRegistrar(registered: string[]) {
		registrar = createAsyncTriggerRegistrar(registered);
		activator.setAsyncTriggerRegistrar(registrar);
	}

	function triggerNode(id: string, type: string, overrides: Partial<INode> = {}): INode {
		return {
			id,
			name: id,
			type,
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			...overrides,
		};
	}

	const leased = (id: string, overrides: Partial<INode> = {}) =>
		triggerNode(id, LEASED_TYPE, overrides);
	const leader = (id: string) => triggerNode(id, 'trigger');

	function makeVersion(versionId: string, nodes: INode[]): WorkflowHistory {
		return { versionId, workflowId: 'wf-1', nodes, connections: {} } as unknown as WorkflowHistory;
	}

	function makeRecord(
		overrides: Partial<WorkflowPublicationOutbox> = {},
	): WorkflowPublicationOutbox {
		return {
			id: 1,
			workflowId: 'wf-1',
			publishedVersionId: 'v-2',
			status: 'in_progress',
			errorMessage: null,
			createdAt: new Date(),
			updatedAt: new Date(),
			...overrides,
		} as WorkflowPublicationOutbox;
	}

	function setVersions(
		oldVersion: WorkflowHistory | null,
		newVersion: WorkflowHistory,
		activeVersionId: string | null = 'v-2',
	) {
		workflowRepository.findOneBy.mockResolvedValue({
			id: 'wf-1',
			name: 'Test workflow',
			active: activeVersionId !== null,
			activeVersionId,
		} as WorkflowEntity);
		workflowPublishedVersionRepository.findOne.mockResolvedValue(
			oldVersion === null
				? null
				: ({
						workflowId: 'wf-1',
						publishedVersionId: oldVersion.versionId,
						publishedVersion: oldVersion,
					} as unknown as WorkflowPublishedVersionEntity),
		);
		workflowHistoryRepository.findOneBy.mockResolvedValue(newVersion);
	}

	beforeEach(() => {
		vi.clearAllMocks();
		inMemory.clear();
		useRegistrar([]);

		vi.spyOn(WorkflowExecuteAdditionalData, 'getBase').mockResolvedValue(
			mock<IWorkflowExecuteAdditionalData>(),
		);
		tracing.startSpan.mockImplementation(async (_opts, spanCb) => await spanCb(mock<Span>()));
		nodeTypes.getByNameAndVersion.mockImplementation((type: string) => {
			if (type === GONE_TYPE || type === GONE_OTHER_TYPE) {
				throw new UnrecognizedNodeTypeError('n8n-nodes-gone', type);
			}
			return {
				description: {
					name: type,
					properties: [{ displayName: 'Interval', name: 'interval', type: 'number', default: 1 }],
				},
				trigger: vi.fn(),
			} as unknown as INodeType;
		});

		webhookTriggerRegistrar.getWebhookTriggers.mockReturnValue([]);
		webhookTriggerRegistrar.getNodeWebhookTriggers.mockReturnValue([]);
		webhookTriggerRegistrar.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set());
		webhookTriggerRegistrar.clearWorkflowWebhooksForNodes.mockResolvedValue(undefined);

		nonWebhookTriggerRegistrar.getTriggerNodeIds.mockImplementation((workflow) =>
			[...workflow.getTriggerNodes(), ...workflow.getPollNodes()].map((node) => node.id),
		);
		nonWebhookTriggerRegistrar.getRegisteredTriggerNodeIds.mockImplementation(
			() => new Set(inMemory),
		);
		nonWebhookTriggerRegistrar.createRegistrationContext.mockReturnValue(
			mock<PreparedNonWebhookTriggerRegistration>(),
		);
		nonWebhookTriggerRegistrar.register.mockImplementation(async (_workflow, _context, nodeId) => {
			inMemory.add(nodeId);
		});
		nonWebhookTriggerRegistrar.deregister.mockImplementation(async (_workflowId, nodeId) => {
			inMemory.delete(nodeId);
		});

		workflowPublishedVersionRepository.setPublishedVersion.mockResolvedValue(undefined);
		workflowScheduledJobOwner.ref.mockImplementation((workflowId) => ({
			ownerType: 'workflow',
			ownerId: workflowId,
		}));
		triggerStatusRepository.findRetriedTriggerNodeIds.mockResolvedValue(new Set());
		ownershipService.getWorkflowProjectCached.mockResolvedValue(mock({ id: 'project-1' }));
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
		policyEnforcementService.enforceWorkflowPublish.mockResolvedValue(mock());
		credentialsPermissionChecker.check.mockResolvedValue({ personalCredentialsCount: 0 });
		workflowPublisherService.findPublisherUserIdForAccessCheck.mockResolvedValue('publisher-1');
	});

	test('registers a handled node with the registrar as a persisted, activated trigger', async () => {
		const node = leased('l');
		setVersions(null, makeVersion('v-2', [node]));

		const result = await applier.apply(makeRecord(), abort);

		expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [node]);
		expect(nonWebhookTriggerRegistrar.register).not.toHaveBeenCalled();
		expect(inMemory.has('l')).toBe(false);
		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'l', nodeName: 'l', status: 'activated', triggerKind: 'persisted' },
			],
		});
	});

	test('reports partial with the handled node activated when a leader node fails', async () => {
		setVersions(null, makeVersion('v-2', [leased('l'), leader('t')]));
		nonWebhookTriggerRegistrar.register.mockRejectedValue(new Error('leader trigger broke'));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'l', status: 'activated', triggerKind: 'persisted' },
				{
					nodeId: 't',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'leader trigger broke',
				},
			],
		});
	});

	test('fails every handled node with the register error and leaves leader nodes running', async () => {
		setVersions(null, makeVersion('v-2', [leased('l1'), leased('l2'), leader('t')]));
		registrar.register.mockRejectedValue(new Error('lease store down'));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({
			type: 'partial',
			triggerStatuses: [
				{
					nodeId: 'l1',
					status: 'failed',
					triggerKind: 'persisted',
					errorMessage: 'lease store down',
				},
				{
					nodeId: 'l2',
					status: 'failed',
					triggerKind: 'persisted',
					errorMessage: 'lease store down',
				},
				{ nodeId: 't', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(inMemory).toEqual(new Set(['t']));
	});

	describe('a new version', () => {
		test('leaves an unchanged handled node alone', async () => {
			const node = leased('l');
			useRegistrar(['l']);
			setVersions(makeVersion('v-1', [node]), makeVersion('v-2', [{ ...node }]));

			const result = await applier.apply(makeRecord(), abort);

			expect(registrar.register).not.toHaveBeenCalled();
			expect(registrar.deregister).not.toHaveBeenCalled();
			expect(nonWebhookTriggerRegistrar.register).not.toHaveBeenCalled();
			expect(result).toEqual({
				type: 'completed',
				triggerStatuses: [
					{ nodeId: 'l', nodeName: 'l', status: 'activated', triggerKind: 'persisted' },
				],
			});
		});

		test('deregisters and then registers a handled node whose configuration changed', async () => {
			const changed = leased('l', { parameters: { interval: 5 } });
			useRegistrar(['l']);
			setVersions(makeVersion('v-1', [leased('l')]), makeVersion('v-2', [changed]));

			await applier.apply(makeRecord(), abort);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['l']);
			expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [changed]);
			expect(registrar.deregister.mock.invocationCallOrder[0]).toBeLessThan(
				registrar.register.mock.invocationCallOrder[0],
			);
		});

		test('re-registers an unchanged handled node of an always-re-register type', async () => {
			const node = triggerNode('imap', IMAP_TYPE);
			useRegistrar(['imap']);
			setVersions(makeVersion('v-1', [node]), makeVersion('v-2', [{ ...node }]));

			await applier.apply(makeRecord(), abort);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['imap']);
			expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [node]);
		});

		test('re-registers an unchanged handled node on transfer', async () => {
			const node = leased('l');
			useRegistrar(['l']);
			setVersions(makeVersion('v-1', [node]), makeVersion('v-2', [{ ...node }]));

			await applier.apply(makeRecord({ reason: WorkflowPublicationReason.Transfer }), abort);

			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['l']);
			expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [node]);
			expect(registrar.deregister.mock.invocationCallOrder[0]).toBeLessThan(
				registrar.register.mock.invocationCallOrder[0],
			);
		});
	});

	test('registers a handled node again when the registrar lost it', async () => {
		const node = leased('l');
		const version = makeVersion('v-2', [node]);
		setVersions(version, version);

		await applier.apply(makeRecord(), abort);

		expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [node]);
		expect(nonWebhookTriggerRegistrar.register).not.toHaveBeenCalled();
	});

	test('registers the handled nodes again and starts the leader nodes when the registrar cannot list its registrations', async () => {
		registrar.registeredNodeIds.mockRejectedValue(new Error('lease store down'));
		const node = leased('l');
		const version = makeVersion('v-2', [node, leader('t')]);
		setVersions(version, version);

		const result = await applier.apply(makeRecord(), abort);

		expect(registrar.register).toHaveBeenCalledExactlyOnceWith('wf-1', [node]);
		expect(inMemory).toEqual(new Set(['t']));
		expect(result.type).toBe('completed');
	});

	test('deregisters handled nodes on unpublish', async () => {
		useRegistrar(['l']);
		inMemory.add('t');
		const version = makeVersion('v-1', [leased('l'), leader('t')]);
		setVersions(version, version, null);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({ type: 'unpublished' });
		expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['l']);
		expect(nonWebhookTriggerRegistrar.deregister).toHaveBeenCalledExactlyOnceWith(
			'wf-1',
			't',
			expect.any(Function),
		);
	});

	describe('a version this instance cannot run', () => {
		test('deregisters the handled nodes of the old version', async () => {
			const node = leased('l');
			useRegistrar(['l']);
			setVersions(
				makeVersion('v-1', [node]),
				makeVersion('v-2', [{ ...node }, triggerNode('x', GONE_OTHER_TYPE)]),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('failed');
			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['l']);
			expect(registrar.register).not.toHaveBeenCalled();
		});

		test('deregisters a handled node whose own type cannot be loaded', async () => {
			const node = triggerNode('g', GONE_TYPE);
			useRegistrar(['g']);
			setVersions(makeVersion('v-1', [node]), makeVersion('v-2', [{ ...node }]));

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('failed');
			expect(registrar.deregister).toHaveBeenCalledExactlyOnceWith('wf-1', ['g']);
			expect(registrar.register).not.toHaveBeenCalled();
		});
	});

	describe('a refusal that leaves the previous version live', () => {
		const refusals: Array<[string, () => INode[]]> = [
			[
				'credential',
				() => {
					credentialsPermissionChecker.check.mockRejectedValueOnce(
						new UserError('Credential access changed'),
					);
					return [leased('l'), leader('t')];
				},
			],
			[
				'policy',
				() => {
					policyEnforcementService.enforceWorkflowPublish.mockRejectedValueOnce(
						new PolicyViolationError([
							{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked by policy' },
						]),
					);
					return [leased('l'), leader('t')];
				},
			],
			[
				'oversized node id',
				() => [leased('l'), leader('t'), leader('x'.repeat(NODE_ID_MAX_LENGTH + 1))],
			],
		];

		test.each(refusals)(
			'keeps the stored rows of a handled node the registrar still holds (%s)',
			async (_name, refuse) => {
				useRegistrar(['l']);
				inMemory.add('t');
				const newNodes = refuse();
				setVersions(makeVersion('v-1', [leased('l'), leader('t')]), makeVersion('v-2', newNodes));

				const result = await applier.apply(makeRecord(), abort);

				expect(result).toMatchObject({
					type: 'failed',
					triggerState: {
						versionId: 'v-1',
						triggerStatuses: [
							{ nodeId: 'l', status: 'activated', triggerKind: 'persisted' },
							{ nodeId: 't', status: 'activated', triggerKind: 'in-memory' },
						],
					},
				});
				expect(registrar.register).not.toHaveBeenCalled();
				expect(registrar.deregister).not.toHaveBeenCalled();
			},
		);

		test.each(refusals)(
			'reports a handled node the registrar lost as failed (%s)',
			async (_name, refuse) => {
				inMemory.add('t');
				const newNodes = refuse();
				setVersions(makeVersion('v-1', [leased('l'), leader('t')]), makeVersion('v-2', newNodes));

				const result = await applier.apply(makeRecord(), abort);

				expect(result).toMatchObject({
					type: 'failed',
					triggerState: {
						versionId: 'v-1',
						triggerStatuses: [
							{ nodeId: 'l', status: 'failed', errorMessage: 'Trigger is not registered' },
							{ nodeId: 't', status: 'activated', triggerKind: 'in-memory' },
						],
					},
				});
			},
		);

		test.each(refusals)(
			'keeps the stored rows when the registrar cannot list its registrations (%s)',
			async (_name, refuse) => {
				useRegistrar(['l']);
				registrar.registeredNodeIds.mockRejectedValue(new Error('lease store down'));
				inMemory.add('t');
				const newNodes = refuse();
				setVersions(makeVersion('v-1', [leased('l'), leader('t')]), makeVersion('v-2', newNodes));

				const result = await applier.apply(makeRecord(), abort);

				expect(result).toMatchObject({ type: 'failed', triggerState: undefined });
			},
		);
	});
});
