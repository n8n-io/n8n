import type { LicenseState } from '@n8n/backend-common';
import type { ProjectScopeService, WorkflowSharingService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflow,
	linkUserToProject,
	mockLogger,
	testDb,
	testModules,
} from '@n8n/backend-test-utils';
import type { InstanceType } from '@n8n/constants';
import type { IWorkflowDb, Project, User, WorkflowEntity } from '@n8n/db';
import { WorkflowRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { ForbiddenError, UserError } from '@n8n/errors';
import { DateTime } from 'luxon';
import type { InstanceSettings } from 'n8n-core';
import type { MockInstance, Mocked } from 'vitest';
import type { MockProxy } from 'vitest-mock-extended';
import { mock } from 'vitest-mock-extended';

import type { InsightsByPeriod } from '../insights-by-period.entity';
import type { InsightsByPeriodRepository } from '../insights-by-period.repository';
import { InsightsCollectionService } from '../insights-collection.service';
import { InsightsService } from '../insights.service';
import { createCompactedInsightsEvent } from '../testing/db-utils';
import { createMember } from './test-users';

describe('InsightsService (Integration)', () => {
	beforeAll(async () => {
		await testModules.loadModules(['insights'], {
			insights: async () => await import('../insights.module.js'),
		});
		await testDb.init();
	});

	beforeEach(async () => {
		await testDb.truncate([
			'InsightsRaw',
			'InsightsByPeriod',
			'InsightsMetadata',
			'SharedWorkflow',
			'WorkflowEntity',
			'ProjectRelation',
			'Project',
			'User',
		]);
	});

	// Terminate DB once after all tests complete
	afterAll(async () => {
		await testDb.terminate();
	});

	describe('collection lifecycle', () => {
		let insightsService: InsightsService;
		let instanceSettings: MockProxy<InstanceSettings>;
		let realCollectionService: InsightsCollectionService;
		let initSpy: MockInstance;
		let shutdownSpy: MockInstance;

		beforeEach(() => {
			instanceSettings = mock<InstanceSettings>({
				instanceType: 'main',
			});
			insightsService = new InsightsService(
				mock<InsightsByPeriodRepository>(),
				mock<LicenseState>(),
				instanceSettings,
				mockLogger(),
				mock<WorkflowSharingService>(),
				mock<ProjectScopeService>(),
			);

			// Get the real service from the container and spy on it
			realCollectionService = Container.get(InsightsCollectionService);
			initSpy = vi.spyOn(realCollectionService, 'init');
			shutdownSpy = vi.spyOn(realCollectionService, 'shutdown');

			vi.clearAllMocks();
		});

		afterEach(async () => {
			// Shutdown the service to clear timers
			await insightsService.shutdown();
			// Clean up spies
			initSpy.mockRestore();
			shutdownSpy.mockRestore();
		});

		const setupMocks = (instanceType: InstanceType) => {
			Object.defineProperty(instanceSettings, 'instanceType', { value: instanceType });
		};

		test('starts collection for main instance', async () => {
			setupMocks('main');

			await insightsService.init();

			expect(initSpy).toHaveBeenCalled();
		});

		test('starts collection for webhook instance', async () => {
			setupMocks('webhook');

			await insightsService.init();

			expect(initSpy).toHaveBeenCalled();
		});

		test('does not start collection for non-main instances', async () => {
			setupMocks('worker');

			await insightsService.init();

			expect(initSpy).not.toHaveBeenCalled();
		});
	});

	describe('getInsightsSummary', () => {
		let insightsService: InsightsService;
		beforeAll(() => {
			insightsService = Container.get(InsightsService);
		});

		let project: Project;
		let workflow: IWorkflowDb & WorkflowEntity;

		const globalWorkflowReadUser = {
			role: { scopes: [{ slug: 'workflow:read' }] },
		} as unknown as User;

		beforeEach(async () => {
			project = await createTeamProject();
			workflow = await createWorkflow({}, project);
		});

		test('should get summarized insights for the last 7', async () => {
			// ARRANGE
			const endDate = DateTime.utc();
			const startDate = endDate.minus({ days: 6 });

			// Insights withing range
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 8,
				periodUnit: 'day',
				periodStart: endDate.minus({ day: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 2,
				periodUnit: 'hour',
				periodStart: endDate.minus({ day: 2 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'failure',
				value: 2,
				periodUnit: 'day',
				periodStart: endDate.minus({ day: 2 }),
			});

			// Insights within previous period
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 15,
				periodUnit: 'day',
				periodStart: startDate.minus({ days: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'failure',
				value: 3,
				periodUnit: 'day',
				periodStart: startDate.minus({ days: 2 }),
			});

			// Insights outside range should not be taken into account
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 2,
				periodUnit: 'day',
				periodStart: startDate.minus({ days: 10 }),
			});

			// ACT
			const summary = await insightsService.getInsightsSummary({
				user: globalWorkflowReadUser,
				startDate: startDate.toJSDate(),
				endDate: endDate.toJSDate(),
			});

			// ASSERT
			expect(summary).toEqual({
				averageRunTime: { deviation: 0, unit: 'millisecond', value: 0 },
				failed: { deviation: -1, unit: 'count', value: 2 },
				failureRate: { deviation: 0, unit: 'ratio', value: 0.167 },
				timeSaved: { deviation: 0, unit: 'minute', value: 0 },
				total: { deviation: -6, unit: 'count', value: 12 },
			});
		});

		test('does not expose stored billable rows on the summary', async () => {
			const endDate = DateTime.utc();
			const startDate = endDate.minus({ days: 6 });

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 10,
				periodUnit: 'day',
				periodStart: endDate.minus({ day: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'failure',
				value: 2,
				periodUnit: 'day',
				periodStart: endDate.minus({ day: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'billable',
				value: 9,
				periodUnit: 'day',
				periodStart: endDate.minus({ day: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'billable',
				value: 4,
				periodUnit: 'day',
				periodStart: startDate.minus({ days: 1 }),
			});
			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: startDate.minus({ days: 1 }),
			});

			const summary = await insightsService.getInsightsSummary({
				user: globalWorkflowReadUser,
				startDate: startDate.toJSDate(),
				endDate: endDate.toJSDate(),
			});

			expect(summary.total.value).toBe(12);
			expect(summary).not.toHaveProperty('billable');
		});

		test('does not count billable rows toward total', async () => {
			const now = DateTime.utc();

			await createCompactedInsightsEvent(workflow, {
				type: 'billable',
				value: 7,
				periodUnit: 'day',
				periodStart: now.minus({ day: 1 }),
			});

			const summary = await insightsService.getInsightsSummary({
				user: globalWorkflowReadUser,
				startDate: now.minus({ days: 7 }).toJSDate(),
				endDate: now.toJSDate(),
			});

			expect(summary.total.value).toBe(0);
			expect(summary).not.toHaveProperty('billable');
		});

		test('no data for previous period should return null deviation', async () => {
			// ARRANGE
			const now = DateTime.utc();

			await createCompactedInsightsEvent(workflow, {
				type: 'success',
				value: 1,
				periodUnit: 'day',
				periodStart: now,
			});

			const startDate = now.minus({ days: 7 }).toJSDate();

			// ACT
			const summary = await insightsService.getInsightsSummary({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});

			// ASSERT
			expect(Object.values(summary).map((v) => v.deviation)).toEqual([
				null,
				null,
				null,
				null,
				null,
			]);
		});

		test('filter by projectId', async () => {
			// ARRANGE
			const endDate = DateTime.utc();
			const startDate = endDate.minus({ days: 6 });
			const otherProject = await createTeamProject();
			const otherWorkflow = await createWorkflow({}, otherProject);

			for (const wf of [workflow, otherWorkflow]) {
				// Insights for the current period
				await createCompactedInsightsEvent(wf, {
					type: 'success',
					value: 10,
					periodUnit: 'day',
					periodStart: endDate.minus({ days: 1 }),
				});
				await createCompactedInsightsEvent(wf, {
					type: 'runtime_ms',
					value: 400,
					periodUnit: 'day',
					periodStart: endDate.minus({ days: 1 }),
				});

				// Insights for the previous period
				await createCompactedInsightsEvent(wf, {
					type: 'success',
					value: 15,
					periodUnit: 'day',
					periodStart: startDate.minus({ days: 2 }),
				});
				await createCompactedInsightsEvent(wf, {
					type: 'runtime_ms',
					value: 600,
					periodUnit: 'day',
					periodStart: startDate.minus({ days: 2 }),
				});

				// Insights outside range should not be taken into account
				await createCompactedInsightsEvent(wf, {
					type: 'success',
					value: 2,
					periodUnit: 'day',
					periodStart: startDate.minus({ days: 10 }),
				});
				await createCompactedInsightsEvent(wf, {
					type: 'runtime_ms',
					value: 200,
					periodUnit: 'day',
					periodStart: startDate.minus({ days: 10 }),
				});
			}

			// ACT
			const summary = await insightsService.getInsightsSummary({
				user: globalWorkflowReadUser,
				startDate: startDate.toJSDate(),
				endDate: endDate.toJSDate(),
				projectId: project.id,
			});

			// ASSERT
			expect(summary).toEqual({
				averageRunTime: { value: 40, unit: 'millisecond', deviation: 0 },
				failed: { value: 0, unit: 'count', deviation: 0 },
				failureRate: { value: 0, unit: 'ratio', deviation: 0 },
				timeSaved: { value: 0, unit: 'minute', deviation: 0 },
				total: { value: 10, unit: 'count', deviation: -5 },
			});
		});

		describe('project scoping', () => {
			let member: User;
			let otherProject: Project;
			let startDate: Date;
			let endDate: Date;

			let workflowInsights: InsightsByPeriod;
			let otherWorkflowInsights: InsightsByPeriod;

			beforeEach(async () => {
				member = await createMember();
				otherProject = await createTeamProject();
				const otherWorkflow = await createWorkflow({}, otherProject);

				const now = DateTime.utc();
				startDate = now.minus({ days: 6 }).toJSDate();
				endDate = now.toJSDate();

				// 4 successes in `project`, 10 in `otherProject`
				[workflowInsights, otherWorkflowInsights] = await Promise.all([
					createCompactedInsightsEvent(workflow, {
						type: 'success',
						value: 4,
						periodUnit: 'day',
						periodStart: now.minus({ days: 1 }),
					}),
					createCompactedInsightsEvent(otherWorkflow, {
						type: 'success',
						value: 10,
						periodUnit: 'day',
						periodStart: now.minus({ days: 1 }),
					}),
				]);
			});

			test('should aggregate only accessible projects when no project is requested', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const summary = await insightsService.getInsightsSummary({
					user: member,
					startDate,
					endDate,
				});

				expect(summary.total.value).toBe(workflowInsights.value);
			});

			test('should return no results for a user with no accessible projects', async () => {
				const summary = await insightsService.getInsightsSummary({
					user: member,
					startDate,
					endDate,
				});

				expect(summary.total.value).toBe(0);
				expect(summary.failed.value).toBe(0);
			});

			test('should aggregate all projects for users with the global workflow read scope', async () => {
				const summary = await insightsService.getInsightsSummary({
					user: globalWorkflowReadUser,
					startDate,
					endDate,
				});

				expect(summary.total.value).toBe(workflowInsights.value + otherWorkflowInsights.value);
			});

			test('should aggregate the requested project when it is accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const summary = await insightsService.getInsightsSummary({
					user: member,
					startDate,
					endDate,
					projectId: project.id,
				});

				expect(summary.total.value).toBe(workflowInsights.value);
			});

			test('should throw a forbidden error when the requested project is not accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				await expect(
					insightsService.getInsightsSummary({
						user: member,
						startDate,
						endDate,
						projectId: otherProject.id,
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should throw a forbidden error when the requested project does not exist', async () => {
				await expect(
					insightsService.getInsightsSummary({
						user: member,
						startDate,
						endDate,
						projectId: 'non-existing-project-id',
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should retain history from deleted workflows for users with the global workflow read scope', async () => {
				// Deleting a workflow nulls the insights metadata FK but keeps the row
				await Container.get(WorkflowRepository).delete({ id: workflow.id });

				const summary = await insightsService.getInsightsSummary({
					user: globalWorkflowReadUser,
					startDate,
					endDate,
				});

				expect(summary.total.value).toBe(workflowInsights.value + otherWorkflowInsights.value);
			});

			test('should exclude deleted workflow history when scoped to the requested project', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const deletedWorkflow = await createWorkflow({}, project);
				await createCompactedInsightsEvent(deletedWorkflow, {
					type: 'success',
					value: 5,
					periodUnit: 'day',
					periodStart: DateTime.utc().minus({ days: 1 }),
				});

				await Container.get(WorkflowRepository).delete({ id: deletedWorkflow.id });

				const summary = await insightsService.getInsightsSummary({
					user: member,
					startDate,
					endDate,
					projectId: project.id,
				});

				// Only the live workflow's 4 successes; the deleted workflows are excluded
				expect(summary.total.value).toBe(workflowInsights.value);
			});
		});
	});

	describe('getInsightsByWorkflow', () => {
		let insightsService: InsightsService;

		const globalWorkflowReadUser = {
			role: { scopes: [{ slug: 'workflow:read' }] },
		} as unknown as User;

		beforeAll(() => {
			insightsService = Container.get(InsightsService);
		});

		let project: Project;
		let project2: Project;
		let workflow1: IWorkflowDb & WorkflowEntity;
		let workflow2: IWorkflowDb & WorkflowEntity;
		let workflow3: IWorkflowDb & WorkflowEntity;
		let workflow4: IWorkflowDb & WorkflowEntity;

		beforeEach(async () => {
			project = await createTeamProject();
			workflow1 = await createWorkflow({}, project);
			workflow2 = await createWorkflow({}, project);
			workflow3 = await createWorkflow({}, project);

			project2 = await createTeamProject();
			workflow4 = await createWorkflow({}, project2);
		});

		test('compacted data are are grouped by workflow correctly', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now.minus({ day: 2 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ day: 3 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'day',
					periodStart: now.minus({ day: 6 }),
				});
				// last 14 days
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'runtime_ms',
					value: 123,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});

				// Barely in range insight (should be included)
				// 1 hour before 14 days ago
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: now.minus({ days: 14 }).startOf('day').plus({ hours: 1 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: now.minus({ days: 2 }),
				});

				// Out of date range insight (should not be included)
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 20,
					periodUnit: 'day',
					periodStart: now.minus({ days: 15 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 10,
					periodUnit: 'day',
					periodStart: now.minus({ months: 3 }),
				});

				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 2,
					periodUnit: 'day',
					periodStart: now,
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();
			const endDate = now.minus({ days: 1 }).toJSDate();

			// ACT
			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate,
			});

			// ASSERT
			expect(byWorkflow.count).toEqual(2);
			expect(byWorkflow.data).toHaveLength(2);

			// expect first workflow to be workflow 2, because it has a bigger total (default sorting)
			expect(byWorkflow.data[0]).toMatchObject({
				workflowId: workflow2.id,
				workflowName: workflow2.name,
				projectId: project.id,
				projectName: project.name,
				total: 8,
				failed: 2,
				runTime: 123,
				succeeded: 6,
				timeSaved: 0,
			});
			expect(byWorkflow.data[0].failureRate).toBeCloseTo(2 / 8);
			expect(byWorkflow.data[0].averageRunTime).toBeCloseTo(123 / 8);

			expect(byWorkflow.data[1]).toMatchObject({
				workflowId: workflow1.id,
				workflowName: workflow1.name,
				projectId: project.id,
				projectName: project.name,
				total: 7,
				failed: 2,
				runTime: 123,
				succeeded: 5,
				timeSaved: 0,
			});
			expect(byWorkflow.data[1].failureRate).toBeCloseTo(2 / 7);
			expect(byWorkflow.data[1].averageRunTime).toBeCloseTo(123 / 7);
		});

		test('compacted data are grouped by workflow correctly with sorting', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'runtime_ms',
					value: workflow === workflow1 ? 2 : 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
				sortBy: 'runTime:desc',
			});

			// ASSERT
			expect(byWorkflow.count).toEqual(2);
			expect(byWorkflow.data).toHaveLength(2);
			expect(byWorkflow.data[0].workflowId).toEqual(workflow1.id);
		});

		test('compacted data are grouped by workflow correctly with pagination', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2, workflow3]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : workflow === workflow2 ? 2 : 3,
					periodUnit: 'day',
					periodStart: now,
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
				sortBy: 'succeeded:desc',
				skip: 1,
				take: 1,
			});

			// ASSERT
			expect(byWorkflow.count).toEqual(3);
			expect(byWorkflow.data).toHaveLength(1);
			expect(byWorkflow.data[0].workflowId).toEqual(workflow2.id);
		});

		test('returns total count when page is past the end', async () => {
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2, workflow3]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now,
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
				skip: 10,
				take: 10,
			});

			expect(byWorkflow.count).toEqual(3);
			expect(byWorkflow.data).toHaveLength(0);
		});

		test('compacted data are grouped by workflow correctly with projectId filter', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2, workflow4]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ day: 2 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'day',
					periodStart: now,
				});
				// last 14 days
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'runtime_ms',
					value: 123,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});

				// Barely in range insight (should be included)
				// 1 hour before 14 days ago
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'hour',
					periodStart: now.minus({ days: 14 }).startOf('day').plus({ hours: 1 }),
				});

				// Out of date range insight (should not be included)
				// 14 days ago
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 15 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
				projectId: project.id,
			});

			// ASSERT
			expect(byWorkflow.count).toEqual(2);
			expect(byWorkflow.data).toHaveLength(2);

			// expect first workflow to be workflow 2, because it has a bigger total (default sorting)
			expect(byWorkflow.data[0]).toMatchObject({
				workflowId: workflow2.id,
				workflowName: workflow2.name,
				projectId: project.id,
				projectName: project.name,
				total: 7,
				failed: 2,
				runTime: 123,
				succeeded: 5,
				timeSaved: 0,
			});
			expect(byWorkflow.data[0].failureRate).toBeCloseTo(2 / 7);
			expect(byWorkflow.data[0].averageRunTime).toBeCloseTo(123 / 7);

			expect(byWorkflow.data[1]).toMatchObject({
				workflowId: workflow1.id,
				workflowName: workflow1.name,
				projectId: project.id,
				projectName: project.name,
				total: 6,
				failed: 2,
				runTime: 123,
				succeeded: 4,
				timeSaved: 0,
			});
			expect(byWorkflow.data[1].failureRate).toBeCloseTo(2 / 6);
			expect(byWorkflow.data[1].averageRunTime).toBeCloseTo(123 / 6);
		});

		test('compacted data are grouped by workflow correctly even with 0 data (check division by 0)', async () => {
			// ARRANGE
			const now = DateTime.utc();
			const startDate = now.minus({ days: 14 }).toJSDate();

			// ACT
			const byWorkflow = await insightsService.getInsightsByWorkflow({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});

			// ASSERT
			expect(byWorkflow.count).toEqual(0);
			expect(byWorkflow.data).toHaveLength(0);
		});

		describe('project scoping', () => {
			let member: User;
			let startDate: Date;
			let endDate: Date;

			beforeEach(async () => {
				member = await createMember();

				const now = DateTime.utc();
				startDate = now.minus({ days: 6 }).toJSDate();
				endDate = now.toJSDate();

				// workflow1 (in `project`) is accessible; workflow4 (in `project2`) is not
				await createCompactedInsightsEvent(workflow1, {
					type: 'success',
					value: 4,
					periodUnit: 'day',
					periodStart: now.minus({ days: 1 }),
				});
				await createCompactedInsightsEvent(workflow4, {
					type: 'success',
					value: 10,
					periodUnit: 'day',
					periodStart: now.minus({ days: 1 }),
				});
			});

			test('should list only workflows in projects the caller can read when no project is requested', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: member,
					startDate,
					endDate,
				});

				expect(byWorkflow.count).toBe(1);
				expect(byWorkflow.data.map((row) => row.workflowId)).toEqual([workflow1.id]);
			});

			test('should list no workflows for a user with no accessible projects', async () => {
				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: member,
					startDate,
					endDate,
				});

				expect(byWorkflow.count).toBe(0);
				expect(byWorkflow.data).toEqual([]);
			});

			test('should list workflows for the requested project when it is accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: member,
					startDate,
					endDate,
					projectId: project.id,
				});

				expect(byWorkflow.count).toBe(1);
				expect(byWorkflow.data.map((row) => row.workflowId)).toEqual([workflow1.id]);
			});

			test('should throw a forbidden error when the requested project is not accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				await expect(
					insightsService.getInsightsByWorkflow({
						user: member,
						startDate,
						endDate,
						projectId: project2.id,
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should throw a forbidden error when the requested project does not exist', async () => {
				await expect(
					insightsService.getInsightsByWorkflow({
						user: member,
						startDate,
						endDate,
						projectId: 'non-existing-project-id',
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should report a count consistent with the returned rows when results are scoped', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				// A second accessible workflow, so pagination has something to page through
				await createCompactedInsightsEvent(workflow2, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: DateTime.utc().minus({ days: 1 }),
				});

				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: member,
					startDate,
					endDate,
					take: 1,
				});

				// The inaccessible workflow4 must not inflate the count
				expect(byWorkflow.count).toBe(2);
				expect(byWorkflow.data).toHaveLength(1);
			});

			test('should retain a row for a deleted workflow when the caller has the global workflow read scope', async () => {
				await Container.get(WorkflowRepository).delete({ id: workflow4.id });

				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: globalWorkflowReadUser,
					startDate,
					endDate,
				});

				expect(byWorkflow.data.find((row) => row.workflowId === null)).toMatchObject({
					total: 10,
					hasReadAccess: false,
				});
			});

			test('should exclude a row for a deleted workflow when the caller is scoped to its project', async () => {
				await linkUserToProject(member, project2, 'project:viewer');
				await Container.get(WorkflowRepository).delete({ id: workflow4.id });

				const byWorkflow = await insightsService.getInsightsByWorkflow({
					user: member,
					startDate,
					endDate,
					projectId: project2.id,
				});

				expect(byWorkflow.data).toHaveLength(0);
			});
		});
	});

	describe('getInsightsByTime', () => {
		let insightsService: InsightsService;
		beforeAll(() => {
			insightsService = Container.get(InsightsService);
		});

		const globalWorkflowReadUser = {
			role: { scopes: [{ slug: 'workflow:read' }] },
		} as unknown as User;

		let project: Project;
		let otherProject: Project;
		let workflow1: IWorkflowDb & WorkflowEntity;
		let workflow2: IWorkflowDb & WorkflowEntity;
		let workflow3: IWorkflowDb & WorkflowEntity;

		beforeEach(async () => {
			project = await createTeamProject();
			workflow1 = await createWorkflow({}, project);
			workflow2 = await createWorkflow({}, project);

			otherProject = await createTeamProject();
			workflow3 = await createWorkflow({}, otherProject);
		});

		test('returns empty array when no insights exist', async () => {
			const now = DateTime.utc();
			const startDate = now.minus({ days: 14 }).toJSDate();
			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});
			expect(byTime).toEqual([]);
		});

		test('does not include billable in by-time values', async () => {
			const now = DateTime.utc();
			await createCompactedInsightsEvent(workflow1, {
				type: 'success',
				value: 3,
				periodUnit: 'day',
				periodStart: now.minus({ days: 1 }),
			});
			await createCompactedInsightsEvent(workflow1, {
				type: 'billable',
				value: 2,
				periodUnit: 'day',
				periodStart: now.minus({ days: 1 }),
			});

			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate: now.minus({ days: 7 }).toJSDate(),
				endDate: now.toJSDate(),
			});

			expect(byTime.length).toBeGreaterThan(0);
			for (const row of byTime) {
				expect(row.values).not.toHaveProperty('billable');
				expect(row.values).not.toHaveProperty('undefined');
			}
		});

		test('returns empty array when no insights in the time range exists', async () => {
			const now = DateTime.utc();
			await createCompactedInsightsEvent(workflow1, {
				type: 'success',
				value: 2,
				periodUnit: 'day',
				periodStart: now.minus({ days: 30 }),
			});
			await createCompactedInsightsEvent(workflow1, {
				type: 'success',
				value: 3,
				periodUnit: 'day',
				periodStart: now.plus({ days: 2 }),
			});

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});
			expect(byTime).toEqual([]);
		});

		test('compacted data are are grouped by time correctly', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				// Check that hourly data is grouped together with the previous daily data
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'hour',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ day: 2 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'runtime_ms',
					value: workflow === workflow1 ? 10 : 20,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});

				// Barely in range insight (should be included)
				await createCompactedInsightsEvent(workflow, {
					type: workflow === workflow1 ? 'success' : 'failure',
					value: 1,
					periodUnit: 'hour',
					periodStart: now.minus({ days: 14 }).startOf('day').plus({ hours: 1 }),
				});

				// Out of date range insight (should not be included)
				// 15 days ago
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 15 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});

			// ASSERT
			expect(byTime).toHaveLength(4);

			// expect date to be sorted by oldest first
			expect(byTime[0].date).toEqual(now.minus({ days: 14 }).startOf('day').toISO());
			expect(byTime[1].date).toEqual(now.minus({ days: 10 }).startOf('day').toISO());
			expect(byTime[2].date).toEqual(now.minus({ days: 2 }).startOf('day').toISO());
			expect(byTime[3].date).toEqual(now.startOf('day').toISO());

			expect(byTime[0].values).toEqual({
				total: 2,
				succeeded: 1,
				failed: 1,
				failureRate: 0.5,
				averageRunTime: 0,
				timeSaved: 0,
			});

			expect(byTime[1].values).toEqual({
				total: 2,
				succeeded: 2,
				failed: 0,
				failureRate: 0,
				averageRunTime: 15,
				timeSaved: 0,
			});

			expect(byTime[2].values).toEqual({
				total: 2,
				succeeded: 2,
				failed: 0,
				failureRate: 0,
				averageRunTime: 0,
				timeSaved: 0,
			});

			expect(byTime[3].values).toEqual({
				total: 7,
				succeeded: 3,
				failed: 4,
				failureRate: 4 / 7,
				averageRunTime: 0,
				timeSaved: 0,
			});
		});

		test('compacted data are grouped by time with failed and time saved', async () => {
			// ARRANGE
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'time_saved_min',
					value: workflow === workflow1 ? 10 : 20,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});

			// ASSERT
			expect(byTime).toHaveLength(2);

			expect(byTime[0].date).toEqual(now.minus({ days: 10 }).startOf('day').toISO());
			expect(byTime[0].values).toEqual({
				total: 0,
				succeeded: 0,
				failed: 0,
				failureRate: 0,
				averageRunTime: 0,
				timeSaved: 30,
			});

			expect(byTime[1].date).toEqual(now.startOf('day').toISO());
			expect(byTime[1].values).toEqual({
				total: 7,
				succeeded: 3,
				failed: 4,
				failureRate: 4 / 7,
				averageRunTime: 0,
				timeSaved: 0,
			});
		});

		test('compacted data are are grouped by time correctly with projectId filter', async () => {
			const now = DateTime.utc();
			// ARRANGE
			for (const workflow of [workflow1, workflow2, workflow3]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				// Check that hourly data is grouped together with the previous daily data
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'hour',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ day: 2 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'runtime_ms',
					value: workflow === workflow1 ? 10 : 20,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});

				// Barely in range insight (should be included)
				await createCompactedInsightsEvent(workflow, {
					type: workflow === workflow1 ? 'success' : 'failure',
					value: 1,
					periodUnit: 'hour',
					periodStart: now.minus({ days: 14 }).startOf('day').plus({ hours: 1 }),
				});

				// Out of date range insight (should not be included)
				// 14 days ago
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: 1,
					periodUnit: 'day',
					periodStart: now.minus({ days: 15 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			// ACT
			const byTime = await insightsService.getInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
				projectId: project.id,
			});

			expect(byTime).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						date: now.minus({ days: 14 }).startOf('day').toISO(),
						values: {
							total: 2,
							succeeded: 1,
							failed: 1,
							failureRate: 0.5,
							averageRunTime: 0,
							timeSaved: 0,
						},
					}),
					expect.objectContaining({
						date: now.minus({ days: 10 }).startOf('day').toISO(),
						values: {
							total: 2,
							succeeded: 2,
							failed: 0,
							failureRate: 0,
							averageRunTime: 15,
							timeSaved: 0,
						},
					}),
					expect.objectContaining({
						date: now.minus({ days: 2 }).startOf('day').toISO(),
						values: {
							total: 2,
							succeeded: 2,
							failed: 0,
							failureRate: 0,
							averageRunTime: 0,
							timeSaved: 0,
						},
					}),
					expect.objectContaining({
						date: now.startOf('day').toISO(),
						values: {
							total: 7,
							succeeded: 3,
							failed: 4,
							failureRate: 4 / 7,
							averageRunTime: 0,
							timeSaved: 0,
						},
					}),
				]),
			);
		});

		describe('project scoping', () => {
			let member: User;
			let startDate: Date;
			let endDate: Date;

			let workflowInsights: InsightsByPeriod;
			let otherWorkflowInsights: InsightsByPeriod;

			beforeEach(async () => {
				member = await createMember();

				const now = DateTime.utc();
				startDate = now.minus({ days: 6 }).toJSDate();
				endDate = now.toJSDate();

				// 4 successes in `project`, 10 in `otherProject`
				[workflowInsights, otherWorkflowInsights] = await Promise.all([
					createCompactedInsightsEvent(workflow1, {
						type: 'success',
						value: 4,
						periodUnit: 'day',
						periodStart: now.minus({ days: 1 }),
					}),
					createCompactedInsightsEvent(workflow3, {
						type: 'success',
						value: 10,
						periodUnit: 'day',
						periodStart: now.minus({ days: 1 }),
					}),
				]);
			});

			test('should aggregate only accessible projects when no project is requested', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const byTime = await insightsService.getInsightsByTime({
					user: member,
					startDate,
					endDate,
				});

				expect(byTime).toHaveLength(1);
				expect(byTime[0].values.succeeded).toBe(workflowInsights.value);
			});

			test('should return no results for a user with no accessible projects', async () => {
				const byTime = await insightsService.getInsightsByTime({
					user: member,
					startDate,
					endDate,
				});

				expect(byTime).toHaveLength(0);
			});

			test('should aggregate the requested project when it is accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				const byTime = await insightsService.getInsightsByTime({
					user: member,
					startDate,
					endDate,
					projectId: project.id,
				});

				expect(byTime).toHaveLength(1);
				expect(byTime[0].values.succeeded).toBe(workflowInsights.value);
			});

			test('should throw a forbidden error when the requested project is not accessible', async () => {
				await linkUserToProject(member, project, 'project:viewer');

				await expect(
					insightsService.getInsightsByTime({
						user: member,
						startDate,
						endDate,
						projectId: otherProject.id,
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should throw a forbidden error when the requested project does not exist', async () => {
				await expect(
					insightsService.getInsightsByTime({
						user: member,
						startDate,
						endDate,
						projectId: 'non-existing-project-id',
					}),
				).rejects.toThrow(ForbiddenError);
			});

			test('should aggregate all projects for users with the global workflow read scope', async () => {
				const byTime = await insightsService.getInsightsByTime({
					user: globalWorkflowReadUser,
					startDate,
					endDate,
				});

				expect(byTime).toHaveLength(1);
				expect(byTime[0].values.succeeded).toBe(
					workflowInsights.value + otherWorkflowInsights.value,
				);
			});

			test('should retain deleted workflow history for users with the global workflow read scope', async () => {
				await Container.get(WorkflowRepository).delete({ id: workflow3.id });

				const byTime = await insightsService.getInsightsByTime({
					user: globalWorkflowReadUser,
					startDate,
					endDate,
				});

				expect(byTime[0].values.succeeded).toBe(
					workflowInsights.value + otherWorkflowInsights.value,
				);
			});

			test('should exclude deleted workflow history when scoped to the requested project', async () => {
				await linkUserToProject(member, otherProject, 'project:viewer');
				await Container.get(WorkflowRepository).delete({ id: workflow3.id });

				const byTime = await insightsService.getInsightsByTime({
					user: member,
					startDate,
					endDate,
					projectId: otherProject.id,
				});

				expect(byTime).toHaveLength(0);
			});
		});
	});

	describe('getTimeSavedInsightsByTime', () => {
		let insightsService: InsightsService;
		beforeAll(() => {
			insightsService = Container.get(InsightsService);
		});

		const globalWorkflowReadUser = {
			role: { scopes: [{ slug: 'workflow:read' }] },
		} as unknown as User;

		let project: Project;
		let workflow1: IWorkflowDb & WorkflowEntity;
		let workflow2: IWorkflowDb & WorkflowEntity;

		beforeEach(async () => {
			project = await createTeamProject();
			workflow1 = await createWorkflow({}, project);
			workflow2 = await createWorkflow({}, project);
		});

		test('returns only time saved', async () => {
			const now = DateTime.utc();
			for (const workflow of [workflow1, workflow2]) {
				await createCompactedInsightsEvent(workflow, {
					type: 'success',
					value: workflow === workflow1 ? 1 : 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'failure',
					value: 2,
					periodUnit: 'day',
					periodStart: now,
				});
				await createCompactedInsightsEvent(workflow, {
					type: 'time_saved_min',
					value: workflow === workflow1 ? 10 : 20,
					periodUnit: 'day',
					periodStart: now.minus({ days: 10 }),
				});
			}

			const startDate = now.minus({ days: 14 }).startOf('day').toJSDate();

			const byTime = await insightsService.getTimeSavedInsightsByTime({
				user: globalWorkflowReadUser,
				startDate,
				endDate: now.toJSDate(),
			});

			expect(byTime).toHaveLength(2);
			expect(byTime[0].values).toEqual({ timeSaved: 30 });
			expect(byTime[1].values).toEqual({ timeSaved: 0 });
		});
	});

	describe('getDailyExecutionTotals', () => {
		test('sums succeeded and failed executions of all workflows for each UTC day', async () => {
			const insightsService = Container.get(InsightsService);
			const workflow1 = await createWorkflow({}, await createTeamProject());
			const workflow2 = await createWorkflow({}, await createTeamProject());
			const at = (iso: string) => DateTime.fromISO(iso, { zone: 'utc' });

			await createCompactedInsightsEvent(workflow1, {
				type: 'success',
				value: 3,
				periodUnit: 'day',
				periodStart: at('2025-06-10'),
			});
			await createCompactedInsightsEvent(workflow2, {
				type: 'failure',
				value: 2,
				periodUnit: 'day',
				periodStart: at('2025-06-10'),
			});
			// Other types on the same day do not count as executions.
			for (const type of ['runtime_ms', 'time_saved_min', 'billable'] as const) {
				await createCompactedInsightsEvent(workflow1, {
					type,
					value: 100,
					periodUnit: 'day',
					periodStart: at('2025-06-10'),
				});
			}
			// Hourly rows on both sides of the UTC day boundary.
			await createCompactedInsightsEvent(workflow1, {
				type: 'success',
				value: 1,
				periodUnit: 'hour',
				periodStart: at('2025-06-10T23:00:00'),
			});
			await createCompactedInsightsEvent(workflow2, {
				type: 'failure',
				value: 4,
				periodUnit: 'hour',
				periodStart: at('2025-06-11T00:00:00'),
			});

			const totals = await insightsService.getDailyExecutionTotals({
				startDate: at('2025-06-10').toJSDate(),
				endDate: at('2025-06-11').toJSDate(),
			});

			expect(totals).toEqual(
				new Map([
					['2025-06-10', 6],
					['2025-06-11', 4],
				]),
			);
		});
	});

	describe('getDailyBillableExecutions', () => {
		test('returns only billable executions for each UTC day that has them', async () => {
			const insightsService = Container.get(InsightsService);
			const workflow = await createWorkflow({}, await createTeamProject());
			const rows: Array<[InsightsByPeriod['type'], number, string]> = [
				['success', 5, '2025-06-10T10:00:00'],
				['success', 7, '2025-06-11T10:00:00'],
				['billable', 4, '2025-06-11T10:00:00'],
				['failure', 2, '2025-06-12T10:00:00'],
				['billable', 1, '2025-06-12T10:00:00'],
			];
			for (const [type, value, periodStart] of rows) {
				await createCompactedInsightsEvent(workflow, {
					type,
					value,
					periodUnit: 'hour',
					periodStart: DateTime.fromISO(periodStart, { zone: 'utc' }),
				});
			}

			const executions = await insightsService.getDailyBillableExecutions({
				startDate: new Date('2025-06-10T00:00:00.000Z'),
				endDate: new Date('2025-06-12T00:00:00.000Z'),
			});

			expect(executions).toEqual(
				new Map([
					['2025-06-11', 4],
					['2025-06-12', 1],
				]),
			);
		});
	});

	describe('validateDateFiltersLicense', () => {
		let licenseStateMock: Mocked<LicenseState>;
		let insightsService: InsightsService;

		beforeEach(() => {
			licenseStateMock = mock<LicenseState>();
			insightsService = new InsightsService(
				mock<InsightsByPeriodRepository>(),
				licenseStateMock,
				mock<InstanceSettings>(),
				mockLogger(),
				mock<WorkflowSharingService>(),
				mock<ProjectScopeService>(),
			);
		});

		test('throws error if granularity is hour and hourly data is not licensed', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(false);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(30);

			const startDate = DateTime.now().minus({ days: 3 }).startOf('day');
			const endDate = startDate.plus({ hours: 10 });

			const execution = () =>
				insightsService.validateDateFiltersLicense({
					startDate: startDate.toJSDate(),
					endDate: endDate.toJSDate(),
				});
			expect(execution).toThrow(UserError);
			expect(execution).toThrow('Hourly data is not available with your current license');
		});

		test('does not throw if granularity is hour and hourly data is licensed', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(true);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(30);

			const startDate = DateTime.now().minus({ days: 3 }).startOf('day');
			const endDate = startDate.endOf('day');

			expect(() =>
				insightsService.validateDateFiltersLicense({
					startDate: startDate.toJSDate(),
					endDate: endDate.toJSDate(),
				}),
			).not.toThrow();
		});

		test('throws error if startDate is outside max history allowed by license', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(true);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(7);

			const today = DateTime.now().startOf('day');
			const startDate = today.minus({ days: 8 }).toJSDate();
			const endDate = today.toJSDate();

			const execution = () => insightsService.validateDateFiltersLicense({ startDate, endDate });
			expect(execution).toThrow(UserError);
			expect(execution).toThrow(
				'The selected date range exceeds the maximum history allowed by your license',
			);
		});

		test('does not throw if startDate is within max history allowed by license', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(true);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(7);

			const today = DateTime.now().startOf('day');
			const startDate = today.minus({ days: 7 }).toJSDate();
			const endDate = today.toJSDate();

			expect(() =>
				insightsService.validateDateFiltersLicense({ startDate, endDate }),
			).not.toThrow();
		});

		test('does not throw if max history is unlimited (-1)', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(true);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(-1);

			const today = DateTime.now().startOf('day');
			const startDate = today.minus({ years: 3 }).toJSDate();
			const endDate = today.toJSDate();

			expect(() =>
				insightsService.validateDateFiltersLicense({ startDate, endDate }),
			).not.toThrow();
		});

		test('does not throw for day granularity when hourly data is not licensed', () => {
			licenseStateMock.isInsightsHourlyDataLicensed.mockReturnValue(false);
			licenseStateMock.getInsightsMaxHistory.mockReturnValue(30);

			const today = DateTime.now().startOf('day');
			const startDate = today.minus({ days: 2 }).toJSDate();
			const endDate = today.toJSDate();

			expect(() =>
				insightsService.validateDateFiltersLicense({ startDate, endDate }),
			).not.toThrow();
		});
	});

	describe('shutdown', () => {
		let insightsService: InsightsService;

		beforeAll(() => {
			insightsService = new InsightsService(
				mock<InsightsByPeriodRepository>(),
				mock<LicenseState>(),
				mock<InstanceSettings>({ instanceType: 'main' }),
				mockLogger(),
				mock<WorkflowSharingService>(),
				mock<ProjectScopeService>(),
			);
		});

		test('shutdown stops the collection service', async () => {
			// ARRANGE
			// Get the real service from the container and spy on it
			const realCollectionService = Container.get(InsightsCollectionService);
			const shutdownSpy = vi.spyOn(realCollectionService, 'shutdown');

			// ACT
			await insightsService.shutdown();

			// ASSERT
			expect(shutdownSpy).toHaveBeenCalled();
		});
	});
});
