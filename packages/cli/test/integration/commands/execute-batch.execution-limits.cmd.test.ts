/**
 * Regression test for GOV-562: `n8n execute-batch` must enforce execution limits
 * at the `executionAdmission` policy point and count admitted runs, matching `n8n execute`.
 *
 * One command run per file: the policy module registers its implementation once per process,
 * so a second `init()` in the same file would throw.
 */
import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { foldAllLedgerRows } from '@n8n/backend-module-execution-ledger/testing';
import {
	ExecutionLimitAssignmentService,
	ExecutionLimitsService,
} from '@n8n/backend-module-execution-limits';
import {
	createTeamProject,
	createWorkflow,
	mockInstance,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import { GlobalConfig } from '@n8n/config';
import { LICENSE_FEATURES, type BooleanLicenseFeature } from '@n8n/constants';
import { ExecutionRepository, type Project } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { BinaryDataService } from 'n8n-core';

import '@/zod-alias-support';
import { ExecuteBatch } from '@/commands/execute-batch';
import { ExternalHooks } from '@/external-hooks';
import { License } from '@/license';
import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { CommunityPackagesService } from '@/modules/community-packages/community-packages.service';
import { packagedModules } from '@/modules/modules.manifest';
import { ShutdownService } from '@/shutdown/shutdown.service';
import { TaskRunnerModule } from '@/task-runners/task-runner-module';
import type { IResult } from '@/types/commands.types';
import { initNodeTypes } from '@test-integration/utils';
import { loadNodesFromDist } from '@test-integration/utils/node-types-data';
import { setupTestCommand } from '@test-integration/utils/test-command';

import { createOwner } from '../shared/db/users';

beforeAll(async () => {
	await testModules.loadModules(
		['policy-infrastructure', 'execution-limits', 'execution-ledger'],
		packagedModules,
	);
});

mockInstance(TaskRunnerModule);
mockInstance(CommunityPackagesService);
mockInstance(BinaryDataService);
mockInstance(ExternalHooks, { hasHook: () => false });
mockInstance(License, {
	isLicensed: (feature: BooleanLicenseFeature) => feature === LICENSE_FEATURES.EXECUTION_LIMITS,
	loadCertStr: async () => '',
});

const command = setupTestCommand(ExecuteBatch);

function todayUtc(): string {
	return new Date().toISOString().slice(0, 10);
}

function manualTriggerWorkflow(id: string, name: string) {
	return {
		id,
		name,
		nodes: [
			{
				id: `trigger-${id}`,
				name: 'Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0] as [number, number],
				parameters: {},
			},
		],
		connections: {},
		pinData: {},
	};
}

describe('GOV-562: execute-batch execution limit enforcement', () => {
	let teamAtLimit: Project;
	let teamUnderLimit: Project;
	let blockedWorkflowId: string;
	let allowedWorkflowId: string;
	let batchResult: IResult;
	let exitCalls: unknown[][];

	beforeAll(async () => {
		Container.get(GlobalConfig).expressionEngine.engine = 'legacy';
		await initNodeTypes(loadNodesFromDist(['n8n-nodes-base.manualTrigger']));
		vi.spyOn(Container.get(LoadNodesAndCredentials), 'init').mockResolvedValue(undefined);

		const owner = await createOwner();
		teamAtLimit = await createTeamProject('Team A (at limit)', owner);
		teamUnderLimit = await createTeamProject('Team B (under limit)', owner);

		const assignmentService = Container.get(ExecutionLimitAssignmentService);
		const actor = { userId: owner.id, publicApi: false } as const;
		await assignmentService.setProjectSpecificLimits(
			teamAtLimit.id,
			{ periodUnit: 'month', maxExecutions: 1 },
			actor,
		);
		await assignmentService.setProjectSpecificLimits(
			teamUnderLimit.id,
			{ periodUnit: 'month', maxExecutions: 5 },
			actor,
		);

		const day = todayUtc();
		const dataSource = Container.get(DataSource);
		await dataSource.getRepository('ExecutionLimitUsage').insert({
			projectId: teamAtLimit.id,
			day,
			entityType: 'workflow',
			startedCount: 1,
			blockedCount: 0,
			updatedAt: new Date(),
		});
		await dataSource.getRepository('ExecutionLimitInstanceUsage').insert({
			day,
			entityType: 'workflow',
			startedCount: 1,
			blockedCount: 0,
			updatedAt: new Date(),
		});

		const blockedWorkflow = await createWorkflow(
			manualTriggerWorkflow('101', 'Workflow in limited project'),
			teamAtLimit,
		);
		const allowedWorkflow = await createWorkflow(
			manualTriggerWorkflow('102', 'Workflow in allowed project'),
			teamUnderLimit,
		);
		blockedWorkflowId = blockedWorkflow.id;
		allowedWorkflowId = allowedWorkflow.id;

		const loggedInfo: string[] = [];
		const infoSpy = vi.spyOn(Container.get(Logger), 'info').mockImplementation((message) => {
			loggedInfo.push(message);
		});
		const exitMock = vi.mocked(process.exit);
		exitMock.mockClear();

		ExecuteBatch.cancelled = false;
		try {
			await command.run([`--ids=${blockedWorkflowId},${allowedWorkflowId}`, '--retries=0']);
		} finally {
			infoSpy.mockRestore();
			ExecuteBatch.cancelled = false;
		}

		exitCalls = exitMock.mock.calls.map((call) => [...call]);
		const jsonOutput = loggedInfo.find((entry) => entry.trimStart().startsWith('{'));
		if (!jsonOutput) {
			throw new Error(`Expected execute-batch to log JSON output, got: ${loggedInfo.join('\n')}`);
		}
		batchResult = JSON.parse(jsonOutput) as IResult;

		await Container.get(ModuleRegistry).registerFoldSteps();
		await foldAllLedgerRows();
	});

	afterAll(async () => {
		Container.get(ShutdownService).shutdown();
		const dataSource = Container.get(DataSource);
		await dataSource.getRepository('ExecutionLimitUsage').clear();
		await dataSource.getRepository('ExecutionLimitInstanceUsage').clear();
		await dataSource.getRepository('ExecutionLimitPolicy').delete({});
		await testDb.truncate([
			'ExecutionEntity',
			'ExecutionLimitAudit',
			'SharedWorkflow',
			'WorkflowEntity',
			'ProjectRelation',
			'Project',
			'User',
		]);
	});

	test('runs the workflow under the limit and counts it once in project usage', async () => {
		const executionRepository = Container.get(ExecutionRepository);
		const limitsService = Container.get(ExecutionLimitsService);

		expect(await executionRepository.countBy({ workflowId: allowedWorkflowId })).toBe(1);
		expect(batchResult.executions).toContainEqual(
			expect.objectContaining({
				workflowId: allowedWorkflowId,
				executionStatus: 'success',
			}),
		);

		const underLimitUsage = await limitsService.getProjectUsage(teamUnderLimit.id);
		expect(underLimitUsage.usage?.executions).toBe(1);
	});

	test('refuses the workflow at the limit, reports the limit message, exits with 1, and does not count it', async () => {
		const executionRepository = Container.get(ExecutionRepository);
		const limitsService = Container.get(ExecutionLimitsService);

		expect(await executionRepository.countBy({ workflowId: blockedWorkflowId })).toBe(0);

		expect(batchResult.summary.successfulExecutions).toBe(1);
		expect(batchResult.summary.failedExecutions).toBe(1);
		expect(batchResult.executions).toContainEqual(
			expect.objectContaining({
				workflowId: blockedWorkflowId,
				executionStatus: 'error',
				error: expect.stringContaining('The execution limit of this project is reached'),
			}),
		);
		expect(batchResult.summary.errors).toContainEqual(
			expect.objectContaining({
				workflowId: blockedWorkflowId,
				error: expect.stringContaining('The execution limit of this project is reached'),
			}),
		);

		const atLimitUsage = await limitsService.getProjectUsage(teamAtLimit.id);
		expect(atLimitUsage.usage?.executions).toBe(1);

		const instanceUsage = await limitsService.getInstanceUsage();
		expect(instanceUsage.usage.executions).toBe(2);

		expect(exitCalls).toContainEqual([1]);
	});
});
