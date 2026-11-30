import type { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { WorkflowsConfig } from '@n8n/config';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { NodeTypes } from '@/node-types';
import {
	LeasedTriggerPolicy,
	isEngineV2Workflow,
} from '@/workflows/triggers/leased-trigger-policy';

import { node } from './trigger-test-utils';

describe('LeasedTriggerPolicy', () => {
	const triggerType = { description: { properties: [] }, trigger: vi.fn() };
	const pollType = { description: { properties: [] }, poll: vi.fn() };
	const webhookType = { description: { properties: [] }, webhook: vi.fn() };
	const triggerAndPollType = { description: { properties: [] }, trigger: vi.fn(), poll: vi.fn() };

	let logger: ReturnType<typeof mock<Logger>>;
	let moduleRegistry: ReturnType<typeof mock<ModuleRegistry>>;
	let nodeTypes: ReturnType<typeof mock<NodeTypes>>;

	const create = (list: Array<{ nodeType: string; minVersion: number }>) =>
		new LeasedTriggerPolicy(
			logger,
			mock<WorkflowsConfig>({ leasedTriggerNodeTypes: list }),
			moduleRegistry,
			nodeTypes,
		);

	const listed = (type: string, minVersion = 1) => [{ nodeType: type, minVersion }];

	beforeEach(() => {
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		moduleRegistry = mock<ModuleRegistry>();
		moduleRegistry.isActive.mockReturnValue(true);
		nodeTypes = mock<NodeTypes>();
		nodeTypes.getByNameAndVersion.mockReturnValue(triggerType as never);
	});

	it('should not lease and never check the module when the list is empty', () => {
		const policy = create([]);

		expect(policy.isLeased(node('n1', 'custom.trigger'), undefined)).toBe(false);
		expect(moduleRegistry.isActive).not.toHaveBeenCalled();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('should lease a listed type at and above the minimum version', () => {
		const policy = create(listed('custom.trigger', 2));

		expect(policy.isLeased(node('n1', 'custom.trigger', { typeVersion: 2 }), undefined)).toBe(true);
		expect(policy.isLeased(node('n2', 'custom.trigger', { typeVersion: 3 }), undefined)).toBe(true);
		expect(moduleRegistry.isActive).toHaveBeenCalledWith('durable-leases');
	});

	it('should compare fractional versions against the minimum', () => {
		const policy = create(listed('custom.trigger', 1.2));

		expect(policy.isLeased(node('n1', 'custom.trigger', { typeVersion: 1.1 }), undefined)).toBe(
			false,
		);
		expect(policy.isLeased(node('n2', 'custom.trigger', { typeVersion: 1.2 }), undefined)).toBe(
			true,
		);
		expect(policy.isLeased(node('n3', 'custom.trigger', { typeVersion: 1.3 }), undefined)).toBe(
			true,
		);
	});

	it('should match a scoped type name', () => {
		const type = '@scope/n8n-nodes-x.fooTrigger';
		const policy = create(listed(type, 2));

		expect(policy.isLeased(node('n1', type, { typeVersion: 2 }), undefined)).toBe(true);
		expect(
			policy.isLeased(node('n2', 'n8n-nodes-x.fooTrigger', { typeVersion: 2 }), undefined),
		).toBe(false);
	});

	it('should resolve the node type with the node version', () => {
		const policy = create(listed('custom.trigger', 2));

		policy.isLeased(node('n1', 'custom.trigger', { typeVersion: 3 }), undefined);

		expect(nodeTypes.getByNameAndVersion).toHaveBeenCalledWith('custom.trigger', 3);
	});

	it('should not resolve the node type when the version is below the minimum', () => {
		const policy = create(listed('custom.trigger', 2));

		policy.isLeased(node('n1', 'custom.trigger', { typeVersion: 1 }), undefined);

		expect(nodeTypes.getByNameAndVersion).not.toHaveBeenCalled();
	});

	it('should return an empty partition for no nodes', () => {
		const policy = create(listed('custom.trigger'));

		expect(policy.partition([], undefined)).toEqual({ leased: [], leaderOwned: [] });
	});

	it('should put every node in leaderOwned when the module is inactive', () => {
		moduleRegistry.isActive.mockReturnValue(false);
		const policy = create(listed('custom.trigger'));
		const a = node('a', 'custom.trigger');

		expect(policy.partition([a], undefined)).toEqual({ leased: [], leaderOwned: [a] });
	});

	it('should not lease a listed type below the minimum version', () => {
		const policy = create(listed('custom.trigger', 2));

		expect(policy.isLeased(node('n1', 'custom.trigger', { typeVersion: 1 }), undefined)).toBe(
			false,
		);
	});

	it('should not lease an unlisted type', () => {
		const policy = create(listed('custom.trigger'));

		expect(policy.isLeased(node('n1', 'other.trigger'), undefined)).toBe(false);
	});

	it('should not lease when the module is inactive', () => {
		moduleRegistry.isActive.mockReturnValue(false);
		const policy = create(listed('custom.trigger'));

		expect(policy.isLeased(node('n1', 'custom.trigger'), undefined)).toBe(false);
	});

	it('should warn exactly once across calls when the module is inactive', () => {
		moduleRegistry.isActive.mockReturnValue(false);
		const policy = create(listed('custom.trigger'));

		policy.isLeased(node('n1', 'custom.trigger'), undefined);
		policy.isLeased(node('n2', 'custom.trigger'), undefined);
		policy.isLeased(node('n3', 'other.trigger'), undefined);

		expect(logger.warn).toHaveBeenCalledTimes(1);
	});

	it('should not warn when the module is active', () => {
		const policy = create(listed('custom.trigger'));

		policy.isLeased(node('n1', 'custom.trigger'), undefined);

		expect(logger.warn).not.toHaveBeenCalled();
	});

	it('should check the module once across calls and not at construction', () => {
		const policy = create(listed('custom.trigger'));
		expect(moduleRegistry.isActive).not.toHaveBeenCalled();

		policy.isLeased(node('n1', 'custom.trigger'), undefined);
		policy.isLeased(node('n2', 'custom.trigger'), undefined);
		policy.isLeased(node('n3', 'custom.trigger'), undefined);

		expect(moduleRegistry.isActive).toHaveBeenCalledTimes(1);
	});

	it.each(['n8n-nodes-base.n8nTrigger', 'n8n-nodes-base.workflowTrigger'])(
		'should refuse %s even when listed',
		(type) => {
			const policy = create(listed(type));

			expect(policy.isLeased(node('n1', type), undefined)).toBe(false);
		},
	);

	it.each(['n8n-nodes-base.scheduleTrigger', 'n8n-nodes-base.cron'])(
		'should refuse %s even when listed',
		(type) => {
			const policy = create(listed(type));

			expect(policy.isLeased(node('n1', type), undefined)).toBe(false);
		},
	);

	it.each([
		['poll', pollType],
		['webhook', webhookType],
		['trigger and poll', triggerAndPollType],
	])('should refuse a listed %s node type', (_, nodeType) => {
		nodeTypes.getByNameAndVersion.mockReturnValue(nodeType as never);
		const policy = create(listed('custom.node'));

		expect(policy.isLeased(node('n1', 'custom.node'), undefined)).toBe(false);
	});

	it('should refuse a listed type that cannot be resolved', () => {
		nodeTypes.getByNameAndVersion.mockImplementation(() => {
			throw new Error('Unrecognized node type');
		});
		const policy = create(listed('custom.trigger'));

		expect(policy.isLeased(node('n1', 'custom.trigger'), undefined)).toBe(false);
	});

	it('should refuse a listed pseudo trigger type', () => {
		const type = 'n8n-nodes-base.manualTrigger';
		const policy = create(listed(type));

		expect(policy.isLeased(node('n1', type), undefined)).toBe(false);
	});

	it('should partition nodes into leased and leader-owned in order', () => {
		const policy = create(listed('custom.trigger'));
		const a = node('a', 'custom.trigger');
		const b = node('b', 'other.trigger');
		const c = node('c', 'custom.trigger');
		const d = node('d', 'n8n-nodes-base.cron');
		const nodes: INode[] = [a, b, c, d];

		expect(policy.partition(nodes, undefined)).toEqual({ leased: [a, c], leaderOwned: [b, d] });
	});

	it('should not lease a listed node on an Engine v2 workflow', () => {
		const policy = create(listed('custom.trigger'));
		const a = node('a', 'custom.trigger');

		expect(policy.isLeased(a, { engineType: 'v2' })).toBe(false);
		expect(policy.partition([a], { engineType: 'v2' })).toEqual({ leased: [], leaderOwned: [a] });
	});

	it.each([[undefined], [{}], [{ engineType: 'v1' as const }]])(
		'should still lease a listed node when the workflow settings are %j',
		(settings) => {
			const policy = create(listed('custom.trigger'));

			expect(policy.isLeased(node('n1', 'custom.trigger'), settings)).toBe(true);
		},
	);
});

describe('isEngineV2Workflow', () => {
	it('should be true only for engineType v2', () => {
		expect(isEngineV2Workflow({ engineType: 'v2' })).toBe(true);
		expect(isEngineV2Workflow({ engineType: 'v1' })).toBe(false);
		expect(isEngineV2Workflow({})).toBe(false);
		expect(isEngineV2Workflow(undefined)).toBe(false);
	});
});
