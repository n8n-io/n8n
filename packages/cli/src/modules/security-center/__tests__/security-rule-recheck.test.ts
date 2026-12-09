import type { Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { WorkflowEntity, WorkflowHistoryRepository, WorkflowRepository } from '@n8n/db';
import type { ErrorReporter } from 'n8n-core';
import type { INode } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { SecurityRuleState } from '../database/entities/security-rule-state.entity';
import type { SecurityRuleStateRepository } from '../database/repositories/security-rule-state.repository';
import { GitNodeRule } from '../rules/git-node.rule';
import { SecurityRuleRecheckListener } from '../security-rule-recheck.listener';
import { SecurityRuleRecheckService } from '../security-rule-recheck.service';
import type { SecurityRuleRegistry } from '../security-rule-registry.service';
import { SecurityRuleScanner } from '../security-rule-scanner';

const gitNode = { type: 'n8n-nodes-base.git', typeVersion: 1 } as INode;

const workflow = (nodes: INode[], overrides: Partial<WorkflowEntity> = {}) =>
	({
		id: 'wf-1',
		name: 'Workflow',
		nodes,
		versionId: 'draft',
		activeVersionId: null,
		updatedAt: new Date(),
		...overrides,
	}) as WorkflowEntity;

describe('SecurityRuleScanner.scanWorkflow', () => {
	const workflowRepository = mock<WorkflowRepository>();
	const workflowHistoryRepository = mock<WorkflowHistoryRepository>();
	const scanner = new SecurityRuleScanner(
		mock<Logger>(),
		workflowRepository,
		workflowHistoryRepository,
	);

	beforeEach(() => {
		vi.resetAllMocks();
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([]);
	});

	it('finds the node in the draft', async () => {
		workflowRepository.findMigrationScanWorkflow.mockResolvedValue(workflow([gitNode]));

		expect(await scanner.scanWorkflow([new GitNodeRule()], 'wf-1')).toEqual(
			new Map([['git-node-risk', true]]),
		);
	});

	it('finds the node in a published version that differs from the draft', async () => {
		workflowRepository.findMigrationScanWorkflow.mockResolvedValue(
			workflow([], { activeVersionId: 'published' }),
		);
		workflowHistoryRepository.findNodesByVersionIds.mockResolvedValue([
			{ versionId: 'published', nodes: [gitNode] },
		]);

		expect((await scanner.scanWorkflow([new GitNodeRule()], 'wf-1'))?.get('git-node-risk')).toBe(
			true,
		);
	});

	it('reports a workflow without the node as not affected', async () => {
		workflowRepository.findMigrationScanWorkflow.mockResolvedValue(workflow([]));

		expect((await scanner.scanWorkflow([new GitNodeRule()], 'wf-1'))?.get('git-node-risk')).toBe(
			false,
		);
	});

	it('returns undefined for a workflow that does not exist', async () => {
		workflowRepository.findMigrationScanWorkflow.mockResolvedValue(null);

		expect(await scanner.scanWorkflow([new GitNodeRule()], 'wf-1')).toBeUndefined();
	});
});

describe('SecurityRuleRecheckService', () => {
	const rule = new GitNodeRule();
	const registry = mock<SecurityRuleRegistry>();
	const repository = mock<SecurityRuleStateRepository>();
	const scanner = mock<SecurityRuleScanner>();
	const service = new SecurityRuleRecheckService(registry, repository, scanner);

	beforeEach(() => {
		vi.resetAllMocks();
		registry.getStartupRules.mockReturnValue([rule]);
	});

	it.each([true, false])('stores affected = %s for a rule that already ran', async (affected) => {
		repository.findAll.mockResolvedValue([{ ruleId: 'git-node-risk' } as SecurityRuleState]);
		scanner.scanWorkflow.mockResolvedValue(new Map([['git-node-risk', affected]]));

		await service.recheckWorkflow('wf-1');

		expect(scanner.scanWorkflow).toHaveBeenCalledWith([rule], 'wf-1');
		expect(repository.setWorkflowAffected).toHaveBeenCalledWith('git-node-risk', 'wf-1', affected);
	});

	it('skips a rule that has not run yet, because it has no decision to attach rows to', async () => {
		repository.findAll.mockResolvedValue([]);

		await service.recheckWorkflow('wf-1');

		expect(scanner.scanWorkflow).not.toHaveBeenCalled();
		expect(repository.setWorkflowAffected).not.toHaveBeenCalled();
	});

	it('writes nothing for a workflow that no longer exists', async () => {
		repository.findAll.mockResolvedValue([{ ruleId: 'git-node-risk' } as SecurityRuleState]);
		scanner.scanWorkflow.mockResolvedValue(undefined);

		await service.recheckWorkflow('wf-1');

		expect(repository.setWorkflowAffected).not.toHaveBeenCalled();
	});
});

describe('SecurityRuleRecheckListener', () => {
	const eventService = mock<EventService>();
	const recheckService = mock<SecurityRuleRecheckService>();
	const errorReporter = mock<ErrorReporter>();
	const handlers = new Map<string, (payload: unknown) => Promise<void>>();

	beforeEach(() => {
		vi.resetAllMocks();
		handlers.clear();
		eventService.on.mockImplementation((event, handler) => {
			handlers.set(event as string, handler as (payload: unknown) => Promise<void>);
			return eventService;
		});
		new SecurityRuleRecheckListener(
			eventService,
			recheckService,
			mock<Logger>(),
			errorReporter,
		).init();
	});

	it.each([
		['workflow-created', { workflow: { id: 'wf-1' } }],
		['workflow-saved', { workflow: { id: 'wf-1' } }],
		['workflow-activated', { workflowId: 'wf-1' }],
		['workflow-deactivated', { workflowId: 'wf-1' }],
		['workflow-deactivated-by-system', { workflowId: 'wf-1' }],
		['workflow-archived', { workflowId: 'wf-1' }],
		['workflow-imported', { workflowId: 'wf-1' }],
	])('re-checks the workflow on %s', async (event, payload) => {
		await handlers.get(event)?.(payload);

		expect(recheckService.recheckWorkflow).toHaveBeenCalledWith('wf-1');
	});

	it('reports a failed re-check without rejecting into the save path', async () => {
		recheckService.recheckWorkflow.mockRejectedValue(new Error('database is down'));

		await expect(
			handlers.get('workflow-saved')?.({ workflow: { id: 'wf-1' } }),
		).resolves.toBeUndefined();
		expect(errorReporter.error).toHaveBeenCalled();
	});
});
