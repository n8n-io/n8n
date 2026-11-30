import type {
	WorkflowEntity,
	WorkflowHistory,
	WorkflowPublicationOutbox,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersion as WorkflowPublishedVersionEntity,
	WorkflowPublishedVersionRepository,
	WorkflowHistoryRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { Logger } from '@n8n/backend-common';
import { NODE_ID_MAX_LENGTH } from '@n8n/constants';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import { UnrecognizedNodeTypeError } from 'n8n-core';
import type { INode, INodeType } from 'n8n-workflow';
import { WebhookPathTakenError } from 'n8n-workflow';

import { TELEMETRY_EVENT } from '@n8n/telemetry';

import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import type { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { OwnershipService } from '@/services/ownership.service';
import type { Telemetry } from '@/telemetry';
import { WorkflowPublicationApplier } from '@/workflows/publication/workflow-publication-applier';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';
import type { WorkflowScheduledJobOwner } from '@/scheduling/workflow-scheduled-job-owner';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import type { WorkflowTriggerActivator } from '@/workflows/triggers/workflow-trigger-activator';
import type { WorkflowPublishedDataService } from '@n8n/backend-services';
import type { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import type { WorkflowService } from '@/workflows/workflow.service';

describe('WorkflowPublicationApplier', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const workflowPublishedVersionRepository = mock<WorkflowPublishedVersionRepository>();
	const workflowTriggerActivator = mock<WorkflowTriggerActivator>();
	const workflowPublishedDataService = mock<WorkflowPublishedDataService>();
	const nodeTypes = mock<NodeTypes>();
	const workflowService = mock<WorkflowService>();
	const telemetry = mock<Telemetry>();
	// Clears by default, which is what the real service does with no policy backend.
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const ownershipService = mock<OwnershipService>();
	const workflowScheduledJobOwner = mock<WorkflowScheduledJobOwner>();
	workflowScheduledJobOwner.ref.mockImplementation((workflowId) => ({
		ownerType: 'workflow',
		ownerId: workflowId,
	}));
	const durableJobProvisioner = mock<DurableJobProvisioner>();
	const credentialsPermissionChecker = mock<CredentialsPermissionChecker>();
	const workflowPublisherService = mock<WorkflowPublisherService>();
	const triggerStatusRepository = mock<WorkflowPublicationTriggerStatusRepository>();
	const leasedTriggerPolicy = mock<LeasedTriggerPolicy>();

	const applier = new WorkflowPublicationApplier(
		logger,
		workflowRepository,
		workflowHistoryRepository,
		workflowPublishedVersionRepository,
		workflowTriggerActivator,
		workflowPublishedDataService,
		nodeTypes,
		workflowService,
		telemetry,
		policyEnforcementService,
		ownershipService,
		workflowScheduledJobOwner,
		durableJobProvisioner,
		credentialsPermissionChecker,
		workflowPublisherService,
		triggerStatusRepository,
		leasedTriggerPolicy,
	);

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

	function makeWorkflow(overrides: Partial<WorkflowEntity> = {}): WorkflowEntity {
		return {
			id: 'wf-1',
			active: true,
			activeVersionId: 'v-2',
			...overrides,
		} as WorkflowEntity;
	}

	function makeVersion(versionId: string): WorkflowHistory {
		return {
			versionId,
			workflowId: 'wf-1',
			nodes: [],
			connections: {},
		} as unknown as WorkflowHistory;
	}

	function triggerNode(id: string, overrides: Partial<INode> = {}): INode {
		return {
			id,
			name: id,
			type: 'n8n-nodes-base.scheduleTrigger',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
			...overrides,
		};
	}

	/** The `workflow_published_version` mapping read by `resolveVersions`. */
	function makePublishedVersion(
		publishedVersion: WorkflowHistory | null,
	): WorkflowPublishedVersionEntity {
		return {
			workflowId: 'wf-1',
			publishedVersionId: publishedVersion?.versionId ?? 'v-1',
			publishedVersion,
		} as unknown as WorkflowPublishedVersionEntity;
	}

	const newVersion = makeVersion('v-2');
	const oldVersion = makeVersion('v-1');

	const abort = { signal: new AbortController().signal, onDetached: vi.fn() };

	/** Drives the trigger diff: `oldVersion` (or none) returns old triggers, any other version returns new. */
	function setTriggerSets(oldTriggers: INode[], newTriggers: INode[]) {
		workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation((version) =>
			version === null || version === oldVersion ? oldTriggers : newTriggers,
		);
	}

	function leaseNodes(...ids: string[]) {
		const leasedIds = new Set(ids);
		leasedTriggerPolicy.isLeased.mockImplementation((node) => leasedIds.has(node.id));
		leasedTriggerPolicy.partition.mockImplementation((nodes) => ({
			leased: nodes.filter((node) => leasedIds.has(node.id)),
			leaderOwned: nodes.filter((node) => !leasedIds.has(node.id)),
		}));
	}

	beforeEach(() => {
		vi.clearAllMocks();
		leasedTriggerPolicy.isLeased.mockReturnValue(false);
		leasedTriggerPolicy.partition.mockImplementation((nodes) => ({
			leased: [],
			leaderOwned: nodes,
		}));
		workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: 'v-1' }));
		workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(oldVersion));
		workflowPublishedVersionRepository.setPublishedVersion.mockResolvedValue(undefined);
		workflowHistoryRepository.findOneBy.mockResolvedValue(newVersion);
		workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([]);
		workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockReturnValue(new Set());
		workflowTriggerActivator.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set());
		workflowTriggerActivator.activate.mockResolvedValue({ activated: [], failures: [] });
		workflowTriggerActivator.deactivate.mockResolvedValue({ externalTeardownFailures: [] });
		triggerStatusRepository.findRetriedTriggerNodeIds.mockResolvedValue(new Set());
		workflowTriggerActivator.updateTriggerCount.mockResolvedValue(undefined);
		// The test nodes are scheduleTrigger nodes, so default every node to 'in-memory'.
		workflowTriggerActivator.getTriggerKinds.mockImplementation(
			(nodes) => new Map(nodes.map((node) => [node.id, 'in-memory'])),
		);
		ownershipService.getWorkflowProjectCached.mockResolvedValue(mock({ id: 'project-1' }));
		// `clearAllMocks` keeps implementations, so restore the clearing default.
		policyEnforcementService.hasChecksFor.mockReturnValue(true);
		policyEnforcementService.enforceWorkflowPublish.mockResolvedValue(mock());
		credentialsPermissionChecker.check.mockResolvedValue({ personalCredentialsCount: 0 });
		workflowPublisherService.findPublisherUserIdForAccessCheck.mockResolvedValue('publisher-1');
	});

	test('skips with workflow-not-found when the workflow is gone', async () => {
		workflowRepository.findOneBy.mockResolvedValue(null);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({ type: 'skipped', reason: 'workflow-not-found' });
		expect(workflowTriggerActivator.getEnabledTriggerNodes).not.toHaveBeenCalled();
		expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
	});

	describe('leased trigger nodes', () => {
		test('publishes exactly as before when the policy leases nothing', async () => {
			setTriggerSets([triggerNode('b')], [triggerNode('a')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['a']),
				'update',
				abort,
				new Set(),
			);
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['b']),
				abort,
			);
		});

		test('passes the settings of the new and old versions to the policy', async () => {
			const newSettings = { engineType: 'v2' as const };
			const oldSettings = { engineType: 'v1' as const };
			const versionWithSettings = { ...newVersion, settings: newSettings } as WorkflowHistory;
			const oldWithSettings = { ...oldVersion, settings: oldSettings } as WorkflowHistory;
			workflowHistoryRepository.findOneBy.mockResolvedValue(versionWithSettings);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(oldWithSettings),
			);
			const newNodes = [triggerNode('a')];
			const oldNodes = [triggerNode('b')];
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation((version) =>
				version === null || version === oldWithSettings ? oldNodes : newNodes,
			);

			await applier.apply(makeRecord(), abort);

			expect(leasedTriggerPolicy.partition).toHaveBeenCalledWith(newNodes, newSettings);
			expect(leasedTriggerPolicy.partition).toHaveBeenCalledWith(oldNodes, oldSettings);
		});

		test('activates a listed node on the leader when the version is Engine v2', async () => {
			leasedTriggerPolicy.partition.mockImplementation((nodes, settings) => ({
				leased: settings?.engineType === 'v2' ? [] : nodes,
				leaderOwned: settings?.engineType === 'v2' ? nodes : [],
			}));
			const v2Version = { ...newVersion, settings: { engineType: 'v2' } } as WorkflowHistory;
			workflowHistoryRepository.findOneBy.mockResolvedValue(v2Version);
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation((version) =>
				version === null || version === oldVersion ? [] : [triggerNode('L')],
			);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				v2Version,
				new Set(['L']),
				'update',
				abort,
				new Set(),
			);
		});

		test('does not activate a leased node on the leader', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['A']),
				'update',
				abort,
				new Set(),
			);
		});

		test('does not offer leased nodes to the unregistered-trigger augmentation', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A')]);
			workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockImplementation(
				(_workflowId, nodes) => new Set(nodes.map((node) => node.id)),
			);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds).toHaveBeenCalledWith(
				'wf-1',
				[expect.objectContaining({ id: 'A' })],
			);
			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['A']),
				'update',
				abort,
				new Set(),
			);
		});

		test('completes without activating when only a leased node is added', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L')]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalled();
		});

		test('does not tear down a leased node of the old version', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L'), triggerNode('B')], []);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['B']),
				abort,
			);
		});

		test('does not deactivate when only a leased node is removed', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L')], []);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		});

		test('does not tear down a leased old node on unpublish', async () => {
			leaseNodes('L');
			workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: null }));
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				triggerNode('L'),
				triggerNode('B'),
			]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['B']),
				abort,
			);
		});

		test('refreshes the trigger count when a leased node is added and the leader diff is empty', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledTimes(1);
			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
			);
		});

		test('refreshes the trigger count when a leased node is removed and the leader diff is empty', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L')], []);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledTimes(1);
			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
			);
		});

		test('keeps the published version unchanged when the trigger count refresh fails', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L')]);
			workflowTriggerActivator.updateTriggerCount.mockRejectedValueOnce(new Error('db down'));

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('db down');

			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test('does not refresh the trigger count when neither the leased set nor the leader diff changed', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L')], [triggerNode('L')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.updateTriggerCount).not.toHaveBeenCalled();
		});

		test('refreshes the trigger count when one leased node replaces another', async () => {
			leaseNodes('L1', 'L2');
			setTriggerSets([triggerNode('L1')], [triggerNode('L2')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledTimes(1);
		});

		test('leaves leased nodes out of a transfer replace-all', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L'), triggerNode('B')], [triggerNode('L'), triggerNode('A')]);

			await applier.apply(makeRecord({ reason: 'transfer' }), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['A']),
				'update',
				abort,
				new Set(),
			);
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['B']),
				abort,
			);
		});

		test('does not tear down anything on unpublish when every old node is leased', async () => {
			leaseNodes('L');
			workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: null }));
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([triggerNode('L')]);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deregisterUnresolvableNodes).not.toHaveBeenCalled();
		});
	});

	describe('leased trigger status rows', () => {
		const leasedRow = (id: string) => ({
			nodeId: id,
			nodeName: id,
			status: 'activated',
			triggerKind: 'leased',
		});
		const leaderRow = (id: string) => ({
			nodeId: id,
			nodeName: id,
			status: 'activated',
			triggerKind: 'in-memory',
		});

		test('writes a leased row next to the leader rows when a trigger is added', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A')]);
			workflowTriggerActivator.activate.mockResolvedValue({ activated: ['A'], failures: [] });

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({
				type: 'completed',
				triggerStatuses: [leasedRow('L'), leaderRow('A')],
			});
		});

		test('writes a leased row when the leader diff is empty', async () => {
			leaseNodes('L');
			setTriggerSets([triggerNode('L'), triggerNode('A')], [triggerNode('L'), triggerNode('A')]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({
				type: 'completed',
				triggerStatuses: [leasedRow('L'), leaderRow('A')],
			});
		});

		test('completes with one leased row when the workflow holds only a leased trigger', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L')]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'completed', triggerStatuses: [leasedRow('L')] });
		});

		test('stays failed when every leader trigger fails, keeping the leased row', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A')]);
			const error = new WebhookPathTakenError('A');
			workflowTriggerActivator.activate.mockResolvedValue({
				activated: [],
				failures: [{ nodeId: 'A', nodeName: 'A', error }],
			});

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						leasedRow('L'),
						{ nodeId: 'A', status: 'failed', triggerKind: 'in-memory' },
					],
				},
			});
		});

		test('keeps the leased row when a refusal fails every leader trigger', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A')]);
			credentialsPermissionChecker.check.mockRejectedValue(new UserError('No access'));

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						leasedRow('L'),
						{ nodeId: 'A', status: 'failed', triggerKind: 'in-memory', errorMessage: 'No access' },
					],
				},
			});
		});

		test('keeps the leased row when the version holds an unresolvable node', async () => {
			leaseNodes('L');
			const unknownNode = triggerNode('x', { type: 'n8n-nodes-base.executeCommand' });
			nodeTypes.getByNameAndVersion.mockImplementation((type) => {
				if (type === unknownNode.type) {
					throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'executeCommand');
				}
				return mock<INodeType>();
			});
			workflowHistoryRepository.findOneBy.mockResolvedValue({
				...newVersion,
				nodes: [triggerNode('L'), triggerNode('A'), unknownNode],
			} as WorkflowHistory);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				triggerNode('L'),
				triggerNode('A'),
			]);

			const result = await applier.apply(makeRecord(), abort);

			nodeTypes.getByNameAndVersion.mockReset();
			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					triggerStatuses: [
						leasedRow('L'),
						{ nodeId: 'A', status: 'failed', triggerKind: 'in-memory' },
						{ nodeId: 'x', status: 'failed', triggerKind: 'persisted' },
					],
				},
			});
		});

		test('keeps the leased row when a node id is too long', async () => {
			leaseNodes('L');
			const longTrigger = triggerNode('x'.repeat(NODE_ID_MAX_LENGTH + 1), { name: 'Long' });
			workflowHistoryRepository.findOneBy.mockResolvedValue({
				...newVersion,
				nodes: [longTrigger, triggerNode('L'), triggerNode('A')],
			} as WorkflowHistory);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				longTrigger,
				triggerNode('L'),
				triggerNode('A'),
			]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						leasedRow('L'),
						{ nodeId: 'A', status: 'failed', triggerKind: 'in-memory' },
					],
				},
			});
		});

		test('is partial when one leader trigger activates and another fails beside a leased one', async () => {
			leaseNodes('L');
			setTriggerSets([], [triggerNode('L'), triggerNode('A'), triggerNode('B')]);
			workflowTriggerActivator.activate.mockResolvedValue({
				activated: ['A'],
				failures: [{ nodeId: 'B', nodeName: 'B', error: new WebhookPathTakenError('B') }],
			});

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'partial',
				triggerStatuses: [
					leasedRow('L'),
					leaderRow('A'),
					{ nodeId: 'B', status: 'failed', triggerKind: 'in-memory' },
				],
			});
		});

		test('keeps the plain refusal when the live version holds only a leased trigger', async () => {
			leaseNodes('L');
			const version = { ...newVersion, nodes: [triggerNode('L')] };
			workflowHistoryRepository.findOneBy.mockResolvedValue(version);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(version));
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation(
				(candidate) => candidate?.nodes ?? [],
			);
			credentialsPermissionChecker.check.mockRejectedValueOnce(new UserError('No access'));

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({ type: 'failed' });
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		});

		test('does not report a leased node of the live version as not registered after a refusal', async () => {
			leaseNodes('L');
			const version = { ...newVersion, nodes: [triggerNode('L'), triggerNode('B')] };
			workflowHistoryRepository.findOneBy.mockResolvedValue(version);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(version));
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation(
				(candidate) => candidate?.nodes ?? [],
			);
			workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockImplementation(
				(_workflowId, nodes) => new Set(nodes.filter((node) => node.id === 'L').map((n) => n.id)),
			);
			credentialsPermissionChecker.check.mockRejectedValueOnce(new UserError('No access'));

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [leasedRow('L'), leaderRow('B')],
				},
			});
		});
	});

	describe('unpublish (activeVersionId is null)', () => {
		// `activeVersionId` is the source of truth, not the deprecated `active` flag.
		beforeEach(() => {
			workflowRepository.findOneBy.mockResolvedValue(
				makeWorkflow({ active: true, activeVersionId: null }),
			);
		});

		test('tears down the published triggers and removes the mapping', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(oldVersion),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				triggerNode('a'),
				triggerNode('b'),
			]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'unpublished' });
			expect(durableJobProvisioner.deprovisionOwner).toHaveBeenCalledWith({
				ownerType: 'workflow',
				ownerId: 'wf-1',
			});
			expect(workflowTriggerActivator.getEnabledTriggerNodes).toHaveBeenCalledWith(oldVersion);
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['a', 'b']),
				abort,
			);
			expect(workflowPublishedVersionRepository.removePublishedVersion).toHaveBeenCalledWith(
				'wf-1',
			);
			expect(workflowPublishedDataService.invalidateCache).toHaveBeenCalledWith('wf-1');
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test('removes the mapping without deactivating when there are no triggers', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(oldVersion),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'unpublished' });
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.removePublishedVersion).toHaveBeenCalledWith(
				'wf-1',
			);
		});

		test('completes as unpublished when there is no published-version mapping, so stale trigger-status rows are cleared', async () => {
			// A retried/reconciled unpublish whose mapping is already gone must still
			// end in `unpublished` (not a skip): the reporter clears the workflow's
			// trigger-status rows only on that result, and an interrupted unpublish
			// can leave rows behind after the mapping was removed.
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(null));

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'unpublished' });
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.removePublishedVersion).toHaveBeenCalledWith(
				'wf-1',
			);
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test('completes as unpublished carrying external teardown failures, still removing the mapping', async () => {
			// Local routing already stopped inside `deactivate` (rows deleted before
			// any external call), so an abandoned external deregistration must not
			// keep the mapping alive — that would make the reconciler re-enqueue the
			// unpublish forever and block deleting the workflow.
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(oldVersion),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([triggerNode('a')]);
			const failure = { nodeName: 'a', error: new Error('remote unreachable') };
			workflowTriggerActivator.deactivate.mockResolvedValue({
				externalTeardownFailures: [failure],
			});

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'unpublished', teardownFailures: [failure] });
			expect(workflowPublishedVersionRepository.removePublishedVersion).toHaveBeenCalledWith(
				'wf-1',
			);
		});

		test('propagates a teardown failure and leaves the mapping in place', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(oldVersion),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([triggerNode('a')]);
			workflowTriggerActivator.deactivate.mockRejectedValue(new Error('teardown boom'));

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('teardown boom');
			expect(workflowPublishedVersionRepository.removePublishedVersion).not.toHaveBeenCalled();
			expect(durableJobProvisioner.deprovisionOwner).not.toHaveBeenCalled();
		});

		test('deprovisions the scheduled jobs the workflow owned even when its mapping is already gone', async () => {
			// The retried leg of an interrupted unpublish. Nothing left to deactivate, but
			// jobs the first attempt never reached would otherwise keep firing.
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(null));

			await applier.apply(makeRecord(), abort);

			expect(durableJobProvisioner.deprovisionOwner).toHaveBeenCalledWith({
				ownerType: 'workflow',
				ownerId: 'wf-1',
			});
		});
	});

	describe('credential access', () => {
		const refusal = () => new UserError('Node "a" does not have access to the credential');

		test('checks every node of the new version, sub-nodes included, as its publisher', async () => {
			const trigger = triggerNode('a');
			// A trigger can load this sub-node with its credential in the webhook phase.
			const subNode = triggerNode('tool', {
				type: '@n8n/n8n-nodes-langchain.mcpClientTool',
				credentials: { httpBearerAuth: { id: 'cred-1', name: 'Owner token' } },
			});
			const nodes = [trigger, subNode];
			workflowHistoryRepository.findOneBy.mockResolvedValue({ ...newVersion, nodes });
			setTriggerSets([], [trigger]);

			await applier.apply(makeRecord(), abort);

			expect(workflowPublisherService.findPublisherUserIdForAccessCheck).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
			);
			expect(credentialsPermissionChecker.check).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				nodes,
				'publisher-1',
			);
		});

		// At startup, the triggers register again with the current state of access.
		test('checks again when the trigger diff is empty', async () => {
			const trigger = triggerNode('a');
			setTriggerSets([trigger], [{ ...trigger }]);
			credentialsPermissionChecker.check.mockRejectedValue(refusal());

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('failed');
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test('fails the record without registering triggers when the check refuses', async () => {
			setTriggerSets([], [triggerNode('a'), triggerNode('b')]);
			credentialsPermissionChecker.check.mockRejectedValue(refusal());

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						{ nodeId: 'a', status: 'failed', errorMessage: refusal().message },
						{ nodeId: 'b', status: 'failed', errorMessage: refusal().message },
					],
				},
			});
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		// A transient error is no verdict, so the record must be retried.
		test('propagates an error that is not a refusal', async () => {
			credentialsPermissionChecker.check.mockRejectedValue(new Error('db down'));

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('db down');

			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});

		// Refusing on a failed lookup would make a transient error final.
		test('propagates a failed publisher lookup so the record is retried', async () => {
			setTriggerSets([], [triggerNode('a')]);
			workflowPublisherService.findPublisherUserIdForAccessCheck.mockRejectedValue(
				new Error('db down'),
			);

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('db down');

			expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});

		test('does not check while unpublishing', async () => {
			workflowRepository.findOneBy.mockResolvedValue(
				makeWorkflow({ active: true, activeVersionId: null }),
			);

			await applier.apply(makeRecord(), abort);

			expect(credentialsPermissionChecker.check).not.toHaveBeenCalled();
		});
	});

	describe('policy enforcement', () => {
		const violation = () =>
			new PolicyViolationError([
				{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked by policy' },
			]);

		test('enforces with the version being published and the owning project', async () => {
			workflowRepository.findOneBy.mockResolvedValue(
				makeWorkflow({ activeVersionId: 'v-1', name: 'My workflow' }),
			);
			const versionWithNodes = {
				...makeVersion('v-2'),
				nodes: [triggerNode('a')],
			} as WorkflowHistory;
			workflowHistoryRepository.findOneBy.mockResolvedValue(versionWithNodes);

			await applier.apply(makeRecord(), abort);

			expect(policyEnforcementService.enforceWorkflowPublish).toHaveBeenCalledExactlyOnceWith(
				{
					workflow: {
						id: 'wf-1',
						name: 'My workflow',
						nodes: versionWithNodes.nodes,
					},
					projectId: 'project-1',
				},
				{ kind: 'system', reason: 'publication' },
			);
		});

		// The no-change branch still advances the published version, which running
		// triggers re-read on their next fire.
		test('enforces even when the trigger diff is empty', async () => {
			const trigger = triggerNode('a');
			setTriggerSets([trigger], [{ ...trigger }]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(policyEnforcementService.enforceWorkflowPublish).toHaveBeenCalledTimes(1);
		});

		test('fails the record without advancing or touching triggers when policy blocks', async () => {
			policyEnforcementService.enforceWorkflowPublish.mockRejectedValue(violation());

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({ type: 'failed' });
			expect((result as { error: Error }).error).toBeInstanceOf(PolicyViolationError);
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		});

		test('reports the refusal for every requested trigger', async () => {
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				triggerNode('a'),
				triggerNode('b'),
			]);
			policyEnforcementService.enforceWorkflowPublish.mockRejectedValue(violation());

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						{
							nodeId: 'a',
							nodeName: 'a',
							status: 'failed',
							triggerKind: 'in-memory',
							errorMessage: 'Blocked by policy',
						},
						{
							nodeId: 'b',
							nodeName: 'b',
							status: 'failed',
							triggerKind: 'in-memory',
							errorMessage: 'Blocked by policy',
						},
					],
				},
			});
		});

		// An unevaluated project rule is not a passed one, so the lookup is unguarded.
		test('propagates a failed ownership lookup instead of policing a null scope', async () => {
			ownershipService.getWorkflowProjectCached.mockRejectedValue(new Error('no owner row'));

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('no owner row');

			expect(policyEnforcementService.enforceWorkflowPublish).not.toHaveBeenCalled();
		});

		// A feature that is merely absent must not cost a lookup on every publication.
		test('does not resolve ownership when no check is registered', async () => {
			policyEnforcementService.hasChecksFor.mockReturnValue(false);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
			expect(policyEnforcementService.enforceWorkflowPublish).not.toHaveBeenCalled();
		});

		test('does not enforce while unpublishing', async () => {
			workflowRepository.findOneBy.mockResolvedValue(
				makeWorkflow({ active: true, activeVersionId: null }),
			);

			await applier.apply(makeRecord(), abort);

			expect(policyEnforcementService.enforceWorkflowPublish).not.toHaveBeenCalled();
		});

		// Only a violation is a verdict; a broken check must not read as "blocked".
		test('propagates a non-violation error instead of failing the record', async () => {
			policyEnforcementService.enforceWorkflowPublish.mockRejectedValue(new Error('boom'));

			await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('boom');
		});
	});

	test.each(['credentials', 'policy'] as const)(
		'keeps live trigger state when %s refuse a same-version retry',
		async (refusalSource) => {
			const version = { ...newVersion, nodes: [triggerNode('a')] };
			workflowHistoryRepository.findOneBy.mockResolvedValue(version);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(version));
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation(
				(candidate) => candidate?.nodes ?? [],
			);
			const error =
				refusalSource === 'credentials'
					? new UserError('Credential access changed')
					: new PolicyViolationError([
							{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Blocked by policy' },
						]);
			if (refusalSource === 'credentials') {
				credentialsPermissionChecker.check.mockRejectedValueOnce(error);
			} else {
				policyEnforcementService.enforceWorkflowPublish.mockRejectedValueOnce(error);
			}

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				error,
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [{ nodeId: 'a', status: 'activated' }],
				},
			});
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		},
	);

	describe('after a refusal that leaves the previous version live', () => {
		const refuse = (version: typeof newVersion) => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(version);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(makePublishedVersion(version));
			workflowTriggerActivator.getEnabledTriggerNodes.mockImplementation(
				(candidate) => candidate?.nodes ?? [],
			);
			const error = new UserError('Credential access changed');
			credentialsPermissionChecker.check.mockRejectedValueOnce(error);
			return error;
		};

		test('marks unregistered previous triggers with their own cause, not the refusal', async () => {
			const version = { ...newVersion, nodes: [triggerNode('a'), triggerNode('b')] };
			refuse(version);
			workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockReturnValue(
				new Set(['b']),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: {
					triggerStatuses: [
						{ nodeId: 'a', status: 'activated' },
						{ nodeId: 'b', status: 'failed', errorMessage: 'Trigger is not registered' },
					],
				},
			});
		});

		test('keeps stored trigger state when the registration probe fails', async () => {
			const version = { ...newVersion, nodes: [triggerNode('a')] };
			const error = refuse(version);
			workflowTriggerActivator.getNodesWithUnregisteredWebhooks.mockRejectedValueOnce(
				new Error('Webhook lookup failed'),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({ type: 'failed', error });
			expect(result).not.toHaveProperty('triggerState', expect.anything());
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});
	});

	test('returns version-missing when the published version history row is gone', async () => {
		workflowHistoryRepository.findOneBy.mockResolvedValue(null);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({ type: 'version-missing' });
		expect(workflowTriggerActivator.getEnabledTriggerNodes).not.toHaveBeenCalled();
		expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
	});

	test('advances the published version and completes when no triggers changed', async () => {
		const trigger = triggerNode('a');
		setTriggerSets([trigger], [{ ...trigger }]);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
		// The unchanged-triggers path still advances the version, so the cache is
		// invalidated and repopulated for the new version to be served on next fire.
		expect(workflowPublishedDataService.invalidateCache).toHaveBeenCalledWith('wf-1');
		expect(workflowPublishedDataService.refreshCache).toHaveBeenCalledWith('wf-1');
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
	});

	test('stamps each trigger status with its execution kind', async () => {
		const hook = triggerNode('hook', { type: 'n8n-nodes-base.webhook' });
		const poll = triggerNode('poll', { type: 'n8n-nodes-base.rssFeedReadTrigger' });
		setTriggerSets([], [hook, poll]);
		workflowTriggerActivator.getTriggerKinds.mockReturnValue(
			new Map([
				['hook', 'persisted'],
				['poll', 'in-memory'],
			]),
		);
		workflowTriggerActivator.activate.mockResolvedValue({
			activated: ['hook', 'poll'],
			failures: [],
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'hook', nodeName: 'hook', status: 'activated', triggerKind: 'persisted' },
				{ nodeId: 'poll', nodeName: 'poll', status: 'activated', triggerKind: 'in-memory' },
			],
		});
	});

	test('registers only added triggers', async () => {
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
				{ nodeId: 'b', nodeName: 'b', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['b']),
			'update',
			abort,
			new Set(),
		);
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	describe('activation mode from the record reason', () => {
		test.each([
			['publish', 'update'],
			['startup', 'init'],
			['leadership-takeover', 'leadershipChange'],
			['reconcile', 'update'],
			['transfer', 'update'],
		] as const)('reason %s activates with mode %s', async (reason, expectedMode) => {
			setTriggerSets([], [triggerNode('a')]);

			await applier.apply(makeRecord({ reason }), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['a']),
				expectedMode,
				abort,
				new Set(),
			);
		});

		test('a record without a reason (pre-migration row) activates with update', async () => {
			setTriggerSets([], [triggerNode('a')]);

			await applier.apply(makeRecord({ reason: undefined }), abort);

			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['a']),
				'update',
				abort,
				new Set(),
			);
		});

		describe('first publication (no published-version mapping)', () => {
			beforeEach(() => {
				workflowPublishedVersionRepository.findOne.mockResolvedValue(null);
			});

			test.each(['publish', 'transfer'] as const)(
				'reason %s activates with mode activate',
				async (reason) => {
					setTriggerSets([], [triggerNode('a')]);

					await applier.apply(makeRecord({ reason }), abort);

					expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
						expect.objectContaining({ id: 'wf-1' }),
						newVersion,
						new Set(['a']),
						'activate',
						abort,
						new Set(),
					);
				},
			);

			test('a record without a reason (pre-migration row) activates with mode activate', async () => {
				setTriggerSets([], [triggerNode('a')]);

				await applier.apply(makeRecord({ reason: undefined }), abort);

				expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'wf-1' }),
					newVersion,
					new Set(['a']),
					'activate',
					abort,
					new Set(),
				);
			});

			test.each([
				['startup', 'init'],
				['leadership-takeover', 'leadershipChange'],
				['reconcile', 'update'],
			] as const)('reason %s still activates with mode %s', async (reason, expectedMode) => {
				setTriggerSets([], [triggerNode('a')]);

				await applier.apply(makeRecord({ reason }), abort);

				expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'wf-1' }),
					newVersion,
					new Set(['a']),
					expectedMode,
					abort,
					new Set(),
				);
			});
		});
	});

	describe('retried trigger nodes', () => {
		beforeEach(() => {
			triggerStatusRepository.findRetriedTriggerNodeIds.mockResolvedValue(new Set(['a']));
			setTriggerSets([], [triggerNode('a')]);
		});

		test.each(['startup', 'leadership-takeover', 'reconcile'] as const)(
			'reason %s passes the retried trigger nodes to the activator',
			async (reason) => {
				await applier.apply(makeRecord({ reason }), abort);

				expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'wf-1' }),
					newVersion,
					new Set(['a']),
					expect.any(String),
					abort,
					new Set(['a']),
				);
			},
		);

		test.each(['publish', 'transfer'] as const)(
			'reason %s passes no retried trigger nodes to the activator',
			async (reason) => {
				await applier.apply(makeRecord({ reason }), abort);

				expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
					expect.objectContaining({ id: 'wf-1' }),
					newVersion,
					new Set(['a']),
					expect.any(String),
					abort,
					new Set(),
				);
			},
		);
	});

	test('reconciles by registering desired non-webhook triggers missing from memory', async () => {
		// Same version on both sides: a pure version diff is empty, but a live
		// trigger is not actually registered, so it must be re-added.
		const trigger = triggerNode('a');
		setTriggerSets([trigger], [{ ...trigger }]);
		workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockReturnValue(
			new Set(['a']),
		);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds).toHaveBeenCalledWith(
			'wf-1',
			[trigger],
		);
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['a']),
			'update',
			abort,
			new Set(),
		);
	});

	test('is a no-op when the version is unchanged and all non-webhook triggers are registered', async () => {
		const trigger = triggerNode('a');
		setTriggerSets([trigger], [{ ...trigger }]);
		workflowTriggerActivator.getUnregisteredNonWebhookTriggerNodeIds.mockReturnValue(new Set());

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('reconciles by registering desired webhook nodes missing from storage', async () => {
		// Same version on both sides: the version diff is empty, but a desired
		// webhook is not registered locally (e.g. a crash after the version
		// advanced), so it must be re-added.
		const trigger = triggerNode('a');
		setTriggerSets([trigger], [{ ...trigger }]);
		workflowTriggerActivator.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set(['a']));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.getNodesWithUnregisteredWebhooks).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
		);
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['a']),
			'update',
			abort,
			new Set(),
		);
	});

	test('merges webhook reconciliation with the version diff', async () => {
		// The diff adds 'b'; reconciliation surfaces an unregistered webhook 'c'.
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);
		workflowTriggerActivator.getNodesWithUnregisteredWebhooks.mockResolvedValue(new Set(['c']));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
				{ nodeId: 'b', nodeName: 'b', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['b', 'c']),
			'update',
			abort,
			new Set(),
		);
	});

	test('deregisters only removed triggers and refreshes the trigger count', async () => {
		setTriggerSets([triggerNode('a'), triggerNode('b')], [triggerNode('a')]);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			oldVersion,
			new Set(['b']),
			abort,
		);
		expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
		);
	});

	test('reapplies modified triggers as remove-then-add, advancing in between', async () => {
		setTriggerSets(
			[triggerNode('a', { parameters: { interval: 1 } })],
			[triggerNode('a', { parameters: { interval: 5 } })],
		);

		const callOrder: string[] = [];
		workflowTriggerActivator.deactivate.mockImplementation(async () => {
			callOrder.push('remove');
			return { externalTeardownFailures: [] };
		});
		workflowPublishedVersionRepository.setPublishedVersion.mockImplementation(async () => {
			callOrder.push('advance');
		});
		workflowPublishedDataService.invalidateCache.mockImplementation(async () => {
			callOrder.push('invalidate');
		});
		workflowPublishedDataService.refreshCache.mockImplementation(async () => {
			callOrder.push('refresh');
		});
		workflowTriggerActivator.activate.mockImplementation(async () => {
			callOrder.push('add');
			return { activated: ['a'], failures: [] };
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			oldVersion,
			new Set(['a']),
			abort,
		);
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['a']),
			'update',
			abort,
			new Set(),
		);
		// The cache is invalidated before the version is advanced and repopulated
		// straight after, so the empty window never serves a stale version, all
		// before the new triggers are added.
		expect(callOrder).toEqual(['remove', 'invalidate', 'advance', 'refresh', 'add']);
	});

	describe('n8n Trigger', () => {
		// Emits "Published Workflow Updated" from `trigger()` itself, so it only fires
		// when re-registered: the diff must re-apply it on every version change.
		const n8nTrigger = triggerNode('n8n', {
			type: 'n8n-nodes-base.n8nTrigger',
			parameters: { events: ['update'] },
		});

		test('re-applies an unchanged n8n Trigger when the published version changes', async () => {
			setTriggerSets([n8nTrigger], [{ ...n8nTrigger }]);
			workflowTriggerActivator.activate.mockResolvedValue({ activated: ['n8n'], failures: [] });

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				oldVersion,
				new Set(['n8n']),
				abort,
			);
			expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				newVersion,
				new Set(['n8n']),
				'update',
				abort,
				new Set(),
			);
		});

		test('leaves an unchanged n8n Trigger running when the record targets the already-published version', async () => {
			setTriggerSets([n8nTrigger], [{ ...n8nTrigger }]);
			workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: 'v-2' }));
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(newVersion),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});
	});

	test('completes carrying external teardown failures from removed triggers, still advancing', async () => {
		setTriggerSets([triggerNode('a'), triggerNode('b')], [triggerNode('a')]);
		const failure = { nodeName: 'b', error: new Error('remote unreachable') };
		workflowTriggerActivator.deactivate.mockResolvedValue({
			externalTeardownFailures: [failure],
		});

		const result = await applier.apply(makeRecord(), abort);

		// The new version must not be blocked by a third party refusing to release
		// an old trigger: the publication completes and the failures ride along.
		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
			teardownFailures: [failure],
		});
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('propagates without advancing when removing triggers throws', async () => {
		setTriggerSets([triggerNode('a'), triggerNode('b')], [triggerNode('a')]);
		workflowTriggerActivator.deactivate.mockRejectedValue(new Error('teardown failed'));

		// A teardown failure happens before the version advances, so it bubbles up
		// to the consumer (which turns it into a failed result) rather than leaving
		// a half-applied publication marked completed.
		await expect(applier.apply(makeRecord(), abort)).rejects.toThrow('teardown failed');

		expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
	});

	test('returns failed (after advancing) when adding triggers throws unexpectedly', async () => {
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);
		workflowTriggerActivator.activate.mockRejectedValue(new Error('registration failed'));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'failed',
			error: expect.objectContaining({ message: 'registration failed' }),
		});
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('returns partial when some added triggers fail, advancing and keeping survivors', async () => {
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);
		const error = new Error('third-party unavailable');
		workflowTriggerActivator.activate.mockResolvedValue({
			activated: ['a'],
			failures: [{ nodeId: 'b', nodeName: 'b', error }],
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
				{
					nodeId: 'b',
					nodeName: 'b',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: 'third-party unavailable',
				},
			],
			error,
		});
		// The new version is published despite the partial activation; no deactivation.
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
	});

	test('carries external teardown failures on a partial activation outcome', async () => {
		// The teardown ran (and the version advanced) before activation classified
		// the result: the abandoned deregistration must survive the classification
		// so the reporter can still surface it.
		setTriggerSets(
			[triggerNode('a'), triggerNode('removed')],
			[triggerNode('a'), triggerNode('b')],
		);
		const teardownFailure = { nodeName: 'removed', error: new Error('remote unreachable') };
		workflowTriggerActivator.deactivate.mockResolvedValue({
			externalTeardownFailures: [teardownFailure],
		});
		workflowTriggerActivator.activate.mockResolvedValue({
			activated: ['a'],
			failures: [{ nodeId: 'b', nodeName: 'b', error: new Error('third-party unavailable') }],
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({ type: 'partial', teardownFailures: [teardownFailure] });
	});

	test('carries external teardown failures when adding triggers throws', async () => {
		setTriggerSets(
			[triggerNode('a'), triggerNode('removed')],
			[triggerNode('a'), triggerNode('b')],
		);
		const teardownFailure = { nodeName: 'removed', error: new Error('remote unreachable') };
		workflowTriggerActivator.deactivate.mockResolvedValue({
			externalTeardownFailures: [teardownFailure],
		});
		workflowTriggerActivator.activate.mockRejectedValue(new Error('registration failed'));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({ type: 'failed', teardownFailures: [teardownFailure] });
	});

	test('carries external teardown failures when advancing the version throws', async () => {
		// The teardown (and its abandoned deregistrations) already happened;
		// an advance failure must not throw past them and lose the report.
		setTriggerSets([triggerNode('a'), triggerNode('removed')], [triggerNode('a')]);
		const teardownFailure = { nodeName: 'removed', error: new Error('remote unreachable') };
		workflowTriggerActivator.deactivate.mockResolvedValue({
			externalTeardownFailures: [teardownFailure],
		});
		workflowPublishedVersionRepository.setPublishedVersion.mockRejectedValue(new Error('db down'));

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toMatchObject({
			type: 'failed',
			error: expect.objectContaining({ message: 'db down' }),
			teardownFailures: [teardownFailure],
		});
	});

	test('returns partial when a deterministic failure coexists with an activated trigger', async () => {
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);
		const error = new WebhookPathTakenError('b');
		workflowTriggerActivator.activate.mockResolvedValue({
			activated: ['a'],
			failures: [{ nodeId: 'b', nodeName: 'b', error }],
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
				{
					nodeId: 'b',
					nodeName: 'b',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: error.message,
				},
			],
			error,
		});
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('returns failed when every failure is deterministic and nothing activated', async () => {
		setTriggerSets([], [triggerNode('b')]);
		const error = new WebhookPathTakenError('b');
		workflowTriggerActivator.activate.mockResolvedValue({
			activated: [],
			failures: [{ nodeId: 'b', nodeName: 'b', error }],
		});

		const result = await applier.apply(makeRecord(), abort);

		// A single failure passes its error through, preserving the type.
		expect(result).toEqual({
			type: 'failed',
			error,
			nodeId: 'b',
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'b',
						nodeName: 'b',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: error.message,
					},
				],
			},
		});
		expect((result as { error: Error }).error).toBe(error);
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('returns failed when nothing activated even if a failure is transient', async () => {
		setTriggerSets([], [triggerNode('b'), triggerNode('c')]);
		const deterministic = new WebhookPathTakenError('b');
		const transient = new Error('third-party unavailable');
		const failures = [
			{ nodeId: 'b', nodeName: 'b', error: deterministic },
			{ nodeId: 'c', nodeName: 'c', error: transient },
		];
		workflowTriggerActivator.activate.mockResolvedValue({ activated: [], failures });

		const result = await applier.apply(makeRecord(), abort);

		// Nothing is running, so the publication failed; the combined error names both nodes.
		expect(result).toEqual({
			type: 'failed',
			error: expect.objectContaining({
				message: `Triggers failed to activate: "b": ${deterministic.message}; "c": third-party unavailable`,
			}),
			triggerState: {
				versionId: 'v-2',
				triggerStatuses: [
					{
						nodeId: 'b',
						nodeName: 'b',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: deterministic.message,
					},
					{
						nodeId: 'c',
						nodeName: 'c',
						status: 'failed',
						triggerKind: 'in-memory',
						errorMessage: 'third-party unavailable',
					},
				],
			},
		});
	});

	test('returns partial when a newly-added trigger fails but an unchanged trigger keeps running', async () => {
		// `a` is unchanged (old ∩ desired) and stays running; only `b` is added and fails.
		setTriggerSets([triggerNode('a')], [triggerNode('a'), triggerNode('b')]);
		const error = new WebhookPathTakenError('b');
		workflowTriggerActivator.activate.mockResolvedValue({
			// `a` is unchanged, so it never appears in the activation outcome.
			activated: [],
			failures: [{ nodeId: 'b', nodeName: 'b', error }],
		});

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'partial',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
				{
					nodeId: 'b',
					nodeName: 'b',
					status: 'failed',
					triggerKind: 'in-memory',
					errorMessage: error.message,
				},
			],
			error,
		});
		expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
			'wf-1',
			'v-2',
		);
	});

	test('treats a first publication (no published-version mapping yet) as all-added', async () => {
		workflowPublishedVersionRepository.findOne.mockResolvedValue(null);
		setTriggerSets([], [triggerNode('a')]);

		const result = await applier.apply(makeRecord(), abort);

		expect(result).toEqual({
			type: 'completed',
			triggerStatuses: [
				{ nodeId: 'a', nodeName: 'a', status: 'activated', triggerKind: 'in-memory' },
			],
		});
		expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
		expect(workflowTriggerActivator.activate).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'wf-1' }),
			newVersion,
			new Set(['a']),
			'activate',
			abort,
			new Set(),
		);
	});

	describe('abort', () => {
		function abortedContext() {
			const controller = new AbortController();
			controller.abort(new Error('deadline'));
			return { signal: controller.signal, onDetached: vi.fn() };
		}

		test('a publish aborted before teardown neither deactivates nor advances the version', async () => {
			setTriggerSets([triggerNode('a')], []);

			await expect(applier.apply(makeRecord(), abortedContext())).rejects.toThrow('deadline');

			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test('a publish aborted after teardown advances the version but fails before activation', async () => {
			setTriggerSets([triggerNode('a')], [triggerNode('b')]);
			const controller = new AbortController();
			workflowTriggerActivator.deactivate.mockImplementation(async () => {
				controller.abort(new Error('deadline'));
				return { externalTeardownFailures: [] };
			});

			const result = await applier.apply(makeRecord(), {
				signal: controller.signal,
				onDetached: vi.fn(),
			});

			expect(result).toEqual({
				type: 'failed',
				error: expect.objectContaining({ message: 'deadline' }),
			});
			expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalled();
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});

		test('an unpublish aborted before teardown leaves the published-version mapping in place', async () => {
			workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: null }));
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([triggerNode('a')]);

			await expect(applier.apply(makeRecord(), abortedContext())).rejects.toThrow('deadline');

			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.removePublishedVersion).not.toHaveBeenCalled();
		});
	});
	describe('unresolvable node types', () => {
		const unknownNode: INode = {
			id: 'x',
			name: 'Execute Command',
			type: 'n8n-nodes-base.executeCommand',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};
		const withNodes = (version: WorkflowHistory, nodes: INode[]): WorkflowHistory =>
			({ ...version, nodes }) as WorkflowHistory;

		beforeEach(() => {
			nodeTypes.getByNameAndVersion.mockImplementation((type) => {
				if (type === unknownNode.type) {
					throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'executeCommand');
				}
				return mock<INodeType>();
			});
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				withNodes(newVersion, [triggerNode('a'), unknownNode]),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([triggerNode('a')]);
		});

		afterEach(() => {
			nodeTypes.getByNameAndVersion.mockReset();
		});

		test('fails with every trigger and the unknown node marked failed, without activating', async () => {
			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				error: expect.objectContaining({
					message: expect.stringContaining('n8n-nodes-base.executeCommand'),
				}),
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						{
							nodeId: 'a',
							nodeName: 'a',
							status: 'failed',
							triggerKind: 'in-memory',
							errorMessage: expect.stringContaining('n8n-nodes-base.executeCommand'),
						},
						{
							nodeId: 'x',
							nodeName: 'Execute Command',
							status: 'failed',
							triggerKind: 'persisted',
							errorMessage: 'Unrecognized node type: n8n-nodes-base.executeCommand',
						},
					],
				},
			});
			expect(result).not.toHaveProperty('nodeId', expect.anything());
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});

		test('tears down the published triggers and advances the version', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(withNodes(oldVersion, [triggerNode('a')])),
			);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				expect.objectContaining({ nodes: [triggerNode('a')] }),
				new Set(['a']),
				abort,
			);
			expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
			);
		});

		test('hands the activator the published version without the unknown node, so teardown can build it', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(withNodes(oldVersion, [triggerNode('a'), unknownNode])),
			);

			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.anything(),
				{ nodes: [triggerNode('a')], connections: {} },
				new Set(['a']),
				abort,
			);
			for (const [version] of workflowTriggerActivator.getEnabledTriggerNodes.mock.calls) {
				expect(version?.nodes).not.toContainEqual(unknownNode);
			}
			expect(workflowTriggerActivator.deregisterUnresolvableNodes).toHaveBeenCalledWith(
				'wf-1',
				[unknownNode],
				abort,
			);
		});

		test('writes a single failed row when the unknown node is the only trigger', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(withNodes(newVersion, [unknownNode]));
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				nodeId: 'x',
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [{ nodeId: 'x', status: 'failed', triggerKind: 'persisted' }],
				},
			});
		});

		test('recomputes the trigger count from the part of the new version it can build', async () => {
			await applier.apply(makeRecord(), abort);

			expect(workflowTriggerActivator.updateTriggerCount).toHaveBeenCalledWith(
				expect.objectContaining({ id: 'wf-1' }),
				{ nodes: [triggerNode('a')], connections: {} },
			);
		});

		test('returns failed without rows when advancing the version throws, leaving the retry to reconciliation', async () => {
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(withNodes(oldVersion, [triggerNode('a')])),
			);
			workflowPublishedVersionRepository.setPublishedVersion.mockRejectedValueOnce(
				new Error('db down'),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({
				type: 'failed',
				error: expect.objectContaining({ message: 'db down' }),
			});
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalled();
		});

		test('republishing a version without the unknown node tears the old one down and completes', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				withNodes(newVersion, [triggerNode('a')]),
			);
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(withNodes(oldVersion, [triggerNode('a'), unknownNode])),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
			);
			expect(workflowTriggerActivator.deregisterUnresolvableNodes).toHaveBeenCalledWith(
				'wf-1',
				[unknownNode],
				abort,
			);
			for (const [version] of workflowTriggerActivator.getEnabledTriggerNodes.mock.calls) {
				expect(version?.nodes).not.toContainEqual(unknownNode);
			}
		});

		test('unpublishing a workflow whose published version holds the unknown node tears down and removes the mapping', async () => {
			workflowRepository.findOneBy.mockResolvedValue(makeWorkflow({ activeVersionId: null }));
			workflowPublishedVersionRepository.findOne.mockResolvedValue(
				makePublishedVersion(withNodes(oldVersion, [triggerNode('a'), unknownNode])),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'unpublished' });
			expect(workflowTriggerActivator.deactivate).toHaveBeenCalledWith(
				expect.anything(),
				{ nodes: [triggerNode('a')], connections: {} },
				new Set(['a']),
				abort,
			);
			expect(workflowTriggerActivator.deregisterUnresolvableNodes).toHaveBeenCalledWith(
				'wf-1',
				[unknownNode],
				abort,
			);
			expect(workflowPublishedVersionRepository.removePublishedVersion).toHaveBeenCalledWith(
				'wf-1',
			);
		});

		test('fails even when the unknown node is disabled', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				withNodes(newVersion, [triggerNode('a'), { ...unknownNode, disabled: true }]),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('failed');
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
		});

		test('an abort before teardown neither deactivates nor advances the version', async () => {
			const controller = new AbortController();
			controller.abort(new Error('deadline'));

			await expect(
				applier.apply(makeRecord(), { signal: controller.signal, onDetached: vi.fn() }),
			).rejects.toThrow('deadline');

			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});
	});

	describe('node id healing', () => {
		const dupTriggerVersion = (): WorkflowHistory =>
			({
				versionId: 'v-2',
				workflowId: 'wf-1',
				nodes: [
					triggerNode('shared', { name: 'Trigger A' }),
					triggerNode('shared', { name: 'Trigger B' }),
				],
				connections: {},
				nodeGroups: [{ id: 'g1', name: 'Group', nodeIds: ['shared'] }],
			}) as unknown as WorkflowHistory;

		beforeEach(() => {
			nodeTypes.getByNameAndVersion.mockImplementation((type: string) =>
				type.toLowerCase().includes('trigger')
					? ({ trigger: async () => ({}) } as unknown as INodeType)
					: ({} as INodeType),
			);
			workflowService.publishAsSystem.mockResolvedValue({
				published: true,
				versionId: 'v-healed',
			});
		});

		it('publishes a healed system version instead of applying one with duplicate node ids', async () => {
			const version = dupTriggerVersion();
			workflowHistoryRepository.findOneBy.mockResolvedValue(version);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'skipped', reason: 'node-ids-healed' });
			expect(workflowService.publishAsSystem).toHaveBeenCalledTimes(1);
			const [workflowId, versionData, expectedActiveVersionId] =
				workflowService.publishAsSystem.mock.calls[0];
			expect(workflowId).toBe('wf-1');
			// Baseline = the version the healed copy was derived from, so a newer
			// publish in flight resolves as superseded instead of being overwritten.
			expect(expectedActiveVersionId).toBe('v-2');
			expect(versionData.connections).toBe(version.connections);
			expect(versionData.nodeGroups).toBe(version.nodeGroups);
			const ids = versionData.nodes.map((node: INode) => node.id);
			expect(new Set(ids).size).toBe(2);
			// The contested id survives on one node, so state keyed on it stays valid.
			expect(ids).toContain('shared');
			// The broken version itself is never applied.
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(TELEMETRY_EVENT.WORKFLOW.NODE_IDS_HEALED, {
				workflow_id: 'wf-1',
				filled_count: 0,
				reassigned_count: 1,
				dropped_count: 0,
				superseded: false,
			});
		});

		it('keeps the contested id on the trigger-like sharer, not the first sharer', async () => {
			// Keeper preference needs real node-type resolution: poller_state rows and
			// processed_data contexts follow the surviving id, so it must stay on the
			// node that owns that state.
			workflowHistoryRepository.findOneBy.mockResolvedValue({
				versionId: 'v-2',
				workflowId: 'wf-1',
				nodes: [
					triggerNode('shared', { name: 'Set', type: 'n8n-nodes-base.set' }),
					triggerNode('shared', { name: 'Trigger' }),
				],
				connections: {},
			} as unknown as WorkflowHistory);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'skipped', reason: 'node-ids-healed' });
			const [, versionData] = workflowService.publishAsSystem.mock.calls[0];
			const byName = new Map(versionData.nodes.map((node: INode) => [node.name, node.id]));
			expect(byName.get('Trigger')).toBe('shared');
			expect(byName.get('Set')).not.toBe('shared');
		});

		it('skips as superseded when the system publish loses its race', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(dupTriggerVersion());
			workflowService.publishAsSystem.mockResolvedValue({
				published: false,
				reason: 'superseded',
			});

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'skipped', reason: 'superseded' });
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
			expect(telemetry.track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.WORKFLOW.NODE_IDS_HEALED,
				expect.objectContaining({ superseded: true }),
			);
		});

		it('does not publish anything for a healthy version', async () => {
			const result = await applier.apply(makeRecord(), abort);

			expect(workflowService.publishAsSystem).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
			expect(result.type).toBe('completed');
		});

		it('heals even when a node type cannot be resolved', async () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('Unknown node type');
			});
			workflowHistoryRepository.findOneBy.mockResolvedValue(dupTriggerVersion());

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toEqual({ type: 'skipped', reason: 'node-ids-healed' });
		});
	});

	describe('trigger node ids longer than the column width', () => {
		const longId = 'x'.repeat(NODE_ID_MAX_LENGTH + 1);
		const fittingId = 'y'.repeat(NODE_ID_MAX_LENGTH);
		const setNode = (id: string): INode =>
			triggerNode(id, { name: 'Set', type: 'n8n-nodes-base.set' });
		const versionWith = (nodes: INode[]): WorkflowHistory =>
			({ ...makeVersion('v-2'), nodes }) as WorkflowHistory;

		beforeEach(() => {
			nodeTypes.getByNameAndVersion.mockImplementation((type: string) => {
				if (type === 'n8n-nodes-base.executeCommand') {
					throw new UnrecognizedNodeTypeError('n8n-nodes-base', 'executeCommand');
				}
				return type.toLowerCase().includes('trigger')
					? ({ trigger: async () => ({}) } as unknown as INodeType)
					: ({} as INodeType);
			});
		});

		afterEach(() => {
			nodeTypes.getByNameAndVersion.mockReset();
		});

		test('fails before touching triggers, and reports only the triggers whose id fits', async () => {
			const longTrigger = triggerNode(longId, { name: 'Long' });
			const fittingTrigger = triggerNode(fittingId, { name: 'Fitting' });
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				versionWith([longTrigger, fittingTrigger]),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([
				longTrigger,
				fittingTrigger,
			]);

			const result = await applier.apply(makeRecord(), abort);

			const message = `Cannot publish workflow: trigger "Long" has a node ID longer than ${NODE_ID_MAX_LENGTH} characters. Remove and re-add the affected nodes to give them new IDs.`;
			expect(result).toEqual({
				type: 'failed',
				nodeId: longId,
				error: expect.objectContaining({
					message,
					affectedNodes: [{ id: longId, name: 'Long' }],
				}),
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [
						{
							nodeId: fittingId,
							nodeName: 'Fitting',
							status: 'failed',
							triggerKind: 'in-memory',
							errorMessage: message,
						},
					],
				},
			});
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.activate).not.toHaveBeenCalled();
			expect(workflowTriggerActivator.deactivate).not.toHaveBeenCalled();
			expect(policyEnforcementService.enforceWorkflowPublish).not.toHaveBeenCalled();
		});

		test('counts node id length in characters, not UTF-16 code units', async () => {
			const astralId = '😀'.repeat(NODE_ID_MAX_LENGTH);
			const longTrigger = triggerNode(longId, { name: 'Long' });
			const astralTrigger = triggerNode(astralId, { name: 'Astral' });
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				versionWith([longTrigger, astralTrigger]),
			);
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue([longTrigger, astralTrigger]);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				error: { affectedNodes: [{ id: longId, name: 'Long' }] },
				triggerState: {
					versionId: 'v-2',
					triggerStatuses: [{ nodeId: astralId, nodeName: 'Astral', status: 'failed' }],
				},
			});
		});

		test('names every trigger whose id is too long', async () => {
			const triggers = [
				triggerNode(longId, { name: 'First' }),
				triggerNode(`${longId}z`, { name: 'Second' }),
			];
			workflowHistoryRepository.findOneBy.mockResolvedValue(versionWith(triggers));
			workflowTriggerActivator.getEnabledTriggerNodes.mockReturnValue(triggers);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				error: expect.objectContaining({
					message: expect.stringContaining('triggers "First", "Second" have node IDs longer than'),
					affectedNodes: [
						{ id: longId, name: 'First' },
						{ id: `${longId}z`, name: 'Second' },
					],
				}),
			});
		});

		test('fails when a node whose type cannot load has a long id, since it gets its own row', async () => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(
				versionWith([
					triggerNode(longId, { name: 'Execute Command', type: 'n8n-nodes-base.executeCommand' }),
				]),
			);

			const result = await applier.apply(makeRecord(), abort);

			expect(result).toMatchObject({
				type: 'failed',
				triggerState: { versionId: 'v-2', triggerStatuses: [] },
			});
			expect(workflowPublishedVersionRepository.setPublishedVersion).not.toHaveBeenCalled();
		});

		test.each([
			['a non-trigger node', setNode(longId)],
			['a disabled trigger', triggerNode(longId, { disabled: true })],
		])('publishes a version where only %s has a long id', async (_, node) => {
			workflowHistoryRepository.findOneBy.mockResolvedValue(versionWith([node]));

			const result = await applier.apply(makeRecord(), abort);

			expect(result.type).toBe('completed');
			expect(workflowPublishedVersionRepository.setPublishedVersion).toHaveBeenCalledWith(
				'wf-1',
				'v-2',
			);
		});
	});
});
