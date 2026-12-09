import type { Logger } from '@n8n/backend-common';
import type { User } from '@n8n/db';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { WorkflowService } from '@/workflows/workflow.service';

import {
	MockFixFailureRule,
	MockMigrationRule,
	MockResolvedAutomaticallyRule,
	MockStartupFailureRule,
} from '../rules/mock/mock-rules';
import { UnpublishWorkflowsFix } from '../rules/unpublish-workflows.fix';
import type { ScannedWorkflowInfo } from '../security-rule-scanner';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => {}) }));

const user = mock<User>({ id: 'user-1' });

const scanned = (id: string, activeVersionId: string | null): ScannedWorkflowInfo => ({
	id,
	name: id,
	activeVersionId,
	updatedAt: new Date('2026-01-02'),
	isArchived: false,
});

const withManualTrigger = new Map([
	['n8n-nodes-base.manualTrigger', [{ type: 'n8n-nodes-base.manualTrigger' } as INode]],
]);

describe('UnpublishWorkflowsFix', () => {
	const workflowService = mock<WorkflowService>();
	const fix = new UnpublishWorkflowsFix(mock<Logger>(), workflowService);

	beforeEach(() => vi.resetAllMocks());

	it('unpublishes only the published workflows', async () => {
		const result = await fix.apply([scanned('published', 'v1'), scanned('draft', null)]);

		expect(workflowService.deactivateWorkflowAsSystem).toHaveBeenCalledTimes(1);
		expect(workflowService.deactivateWorkflowAsSystem).toHaveBeenCalledWith(
			'published',
			'security-center',
		);
		expect(result).toEqual({ fixedWorkflowIds: ['published'], failedWorkflowIds: [] });
	});

	it('reports a workflow that fails to unpublish', async () => {
		workflowService.deactivateWorkflowAsSystem.mockRejectedValue(new Error('locked'));

		expect(await fix.apply([scanned('published', 'v1')])).toEqual({
			fixedWorkflowIds: [],
			failedWorkflowIds: ['published'],
		});
	});
});

describe('mock security rules', () => {
	it('resolves the rule that looks for a node no workflow has', () => {
		const scan = new MockResolvedAutomaticallyRule().startScan();
		scan.inspectWorkflow('1', withManualTrigger);

		expect(scan.produceResult()).toEqual({ decision: 'resolved', affectedWorkflowIds: [] });
	});

	it('fails the startup run of the failing rule', () => {
		const scan = new MockStartupFailureRule().startScan();

		expect(() => scan.produceResult()).toThrow('Mock security rule failed on purpose');
	});

	it('keeps the failing fix rule open and reports every workflow as failed', async () => {
		const rule = new MockFixFailureRule();
		const scan = rule.startScan();
		scan.inspectWorkflow('1', withManualTrigger);

		expect(scan.produceResult().decision).toBe('kept');
		expect(await rule.fix.apply([scanned('1', null)], user)).toEqual({
			fixedWorkflowIds: [],
			failedWorkflowIds: ['1'],
		});
		await expect(rule.fix.apply([], user)).rejects.toThrow('Mock security fix failed on purpose');
	});

	it('pretends to migrate every workflow, and changes nothing', async () => {
		const rule = new MockMigrationRule();

		expect(rule.fix.unpublishesWorkflows).toBe(false);
		expect(await rule.fix.apply([scanned('1', 'v1'), scanned('2', null)], user)).toEqual({
			fixedWorkflowIds: ['1', '2'],
			failedWorkflowIds: [],
		});
	});
});
