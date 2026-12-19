import { DEFAULT_AGENT_PERSONALISATION, type ExecutionRunBy } from '@n8n/api-types';
import type { ExecutionSummaries, PersonRepository, ServiceAccountRepository, User } from '@n8n/db';
import { Container } from '@n8n/di';
import type { ExecutionSummary } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { AgentRunAttributionService } from '@/modules/agents/agent-run-attribution.service';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import type { RoleService, WorkflowSharingService } from '@n8n/backend-services';

import type { ExecutionCursor } from '../execution-cursor';
import { COMPLETED_STATUSES, type ExecutionListV1Service } from '../execution-list-v1.service';
import { ExecutionListService } from '../execution-list.service';
import { ExecutionListV2Service } from '../execution-list-v2.service';

describe('ExecutionListService', () => {
	const v1Service = mock<ExecutionListV1Service>();
	const v2Service = mock<ExecutionListV2Service>();
	const dataPlane = mock<EngineDataPlaneProxyService>();
	const workflowSharingService = mock<WorkflowSharingService>();
	const roleService = mock<RoleService>();
	const agentRunAttribution = mock<AgentRunAttributionService>();
	const personRepository = mock<PersonRepository>();
	const serviceAccountRepository = mock<ServiceAccountRepository>();
	const service = new ExecutionListService(
		v1Service,
		dataPlane,
		workflowSharingService,
		roleService,
		agentRunAttribution,
		personRepository,
		serviceAccountRepository,
	);

	const query = (
		overrides: Partial<ExecutionSummaries.RangeQuery> = {},
	): ExecutionSummaries.RangeQuery => ({
		kind: 'range',
		range: { limit: 20 },
		...overrides,
	});

	/** The `query` above, as `listExecutionsForUI` narrows it when the two blocks combine. */
	const completedPageQuery = (overrides: Partial<ExecutionSummaries.RangeQuery> = {}) => ({
		...query(overrides),
		order: { startedAt: 'DESC' },
		status: COMPLETED_STATUSES,
	});

	const cursor: ExecutionCursor = {
		version: 1,
		v1: { id: '10', timestamp: '2026-09-07T12:00:00.000Z' },
		v2: {
			id: '01992380-0000-7000-8000-000000000001',
			timestamp: '2026-09-07T12:00:00.000Z',
		},
	};
	const page = { results: [], nextCursor: null, count: 0, estimated: false };

	beforeEach(() => {
		vi.resetAllMocks();
		Container.set(ExecutionListV2Service, v2Service);
		dataPlane.isAvailable.mockReturnValue(true);
		v1Service.findCurrentAndCompleted.mockResolvedValue(page);
		v1Service.findPageWithCount.mockResolvedValue(page);
		v2Service.findCurrentAndCompleted.mockResolvedValue(page);
		v2Service.findPageWithCount.mockResolvedValue(page);
	});

	describe('provider routing', () => {
		it('routes to v1 alone while the data plane is down', async () => {
			dataPlane.isAvailable.mockReturnValue(false);

			await service.findPageWithCount(query(), cursor);

			expect(v1Service.findPageWithCount).toHaveBeenCalledWith(query(), cursor);
			expect(v2Service.findPageWithCount).not.toHaveBeenCalled();
		});

		it('routes to the merged provider while the data plane is up', async () => {
			await service.findPageWithCount(query(), cursor);

			expect(v2Service.findPageWithCount).toHaveBeenCalledWith(query(), cursor);
			expect(v1Service.findPageWithCount).not.toHaveBeenCalled();
		});

		it('reads availability per request, so a late data plane is picked up', async () => {
			dataPlane.isAvailable.mockReturnValueOnce(false).mockReturnValueOnce(true);

			await service.findPageWithCount(query());
			await service.findPageWithCount(query());

			expect(v1Service.findPageWithCount).toHaveBeenCalledTimes(1);
			expect(v2Service.findPageWithCount).toHaveBeenCalledTimes(1);
		});
	});

	it('lists the engine v2 filter from the merged provider while the data plane is up', async () => {
		await service.listExecutionsForUI(query({ engine: 'v2' }));
		await service.findPageWithCount(query({ engine: 'v2' }), cursor);

		expect(v2Service.findCurrentAndCompleted).toHaveBeenCalledWith(
			completedPageQuery({ engine: 'v2' }),
		);
		expect(v2Service.findPageWithCount).toHaveBeenCalledWith(query({ engine: 'v2' }), cursor);
	});

	describe('engine filter while the data plane is down', () => {
		const emptyPage = { results: [], nextCursor: null, count: 0, estimated: false };

		beforeEach(() => {
			dataPlane.isAvailable.mockReturnValue(false);
		});

		// Engine v2 executions live in the data plane, so none can match.
		it('lists no executions for the engine v2 filter, instead of the v1 executions', async () => {
			expect(await service.listExecutionsForUI(query({ engine: 'v2' }))).toEqual(emptyPage);
			expect(await service.findPageWithCount(query({ engine: 'v2' }), cursor)).toEqual(emptyPage);

			expect(v1Service.findCurrentAndCompleted).not.toHaveBeenCalled();
			expect(v1Service.findPageWithCount).not.toHaveBeenCalled();
			expect(v2Service.findCurrentAndCompleted).not.toHaveBeenCalled();
			expect(v2Service.findPageWithCount).not.toHaveBeenCalled();
		});

		it('lists the v1 executions for the engine v1 filter', async () => {
			const v1Result = { results: [], nextCursor: null, count: 7, estimated: false };
			v1Service.findCurrentAndCompleted.mockResolvedValue(v1Result);

			const result = await service.listExecutionsForUI(query({ engine: 'v1' }));

			expect(result).toBe(v1Result);
			expect(v1Service.findCurrentAndCompleted).toHaveBeenCalledWith(
				completedPageQuery({ engine: 'v1' }),
			);
		});
	});

	describe('listExecutionsForUI', () => {
		it('prepends the current block on the first page of a status-less list', async () => {
			await service.listExecutionsForUI(query());

			expect(v2Service.findCurrentAndCompleted).toHaveBeenCalledWith(completedPageQuery());
			expect(v2Service.findPageWithCount).not.toHaveBeenCalled();
		});

		it('keeps the completed filter on later pages, so "load more" never repeats current', async () => {
			await service.listExecutionsForUI(query(), cursor);

			expect(v2Service.findPageWithCount).toHaveBeenCalledWith(completedPageQuery(), cursor);
			expect(v2Service.findCurrentAndCompleted).not.toHaveBeenCalled();
		});

		it('treats a cursor holding no position as a first page', async () => {
			await service.listExecutionsForUI(query(), { version: 1 });

			expect(v2Service.findCurrentAndCompleted).toHaveBeenCalledWith(completedPageQuery());
		});

		it('honours an explicit status filter instead of combining current and completed', async () => {
			await service.listExecutionsForUI(query({ status: ['error'] }));

			expect(v2Service.findPageWithCount).toHaveBeenCalledWith(
				{ ...query({ status: ['error'] }), order: { startedAt: 'DESC' } },
				undefined,
			);
			expect(v2Service.findCurrentAndCompleted).not.toHaveBeenCalled();
		});

		it('orders every page by startedAt, so the merge and the cursor agree', async () => {
			await service.listExecutionsForUI(query({ status: ['error'] }), cursor);

			expect(v2Service.findPageWithCount.mock.calls[0][0].order).toEqual({ startedAt: 'DESC' });
		});
	});

	describe('findPageWithCount', () => {
		it('never combines nor reorders, so the caller query passes through', async () => {
			await service.findPageWithCount(query());

			expect(v2Service.findPageWithCount).toHaveBeenCalledWith(query(), undefined);
			expect(v2Service.findCurrentAndCompleted).not.toHaveBeenCalled();
		});
	});

	describe('buildSharingOptions', () => {
		it('resolves visibility from the role scopes, not from the sharing license', async () => {
			roleService.rolesWithScope.mockResolvedValueOnce(['project:viewer']);
			roleService.rolesWithScope.mockResolvedValueOnce(['workflow:editor']);

			expect(await service.buildSharingOptions('workflow:read')).toEqual({
				scopes: ['workflow:read'],
				projectRoles: ['project:viewer'],
				workflowRoles: ['workflow:editor'],
			});
			expect(roleService.rolesWithScope).toHaveBeenCalledWith('project', ['workflow:read']);
			expect(roleService.rolesWithScope).toHaveBeenCalledWith('workflow', ['workflow:read']);
		});
	});

	describe('addScopes', () => {
		it('assigns the workflow scopes onto each summary, deduplicating the lookup', async () => {
			workflowSharingService.getSharedWorkflowScopes.mockResolvedValue([
				['wf-a', ['workflow:read', 'workflow:execute']],
			]);
			const summaries = [
				{ id: '1', workflowId: 'wf-a' },
				{ id: '2', workflowId: 'wf-a' },
				{ id: '3', workflowId: 'wf-b' },
			] as ExecutionSummaries.ExecutionSummaryWithScopes[];
			const user = mock<User>({ id: 'user-1' });

			await service.addScopes(user, summaries);

			expect(workflowSharingService.getSharedWorkflowScopes).toHaveBeenCalledWith(
				['wf-a', 'wf-b'],
				user,
			);
			// A workflow the lookup did not report reads as no scopes, never undefined.
			expect(summaries.map((s) => s.scopes)).toEqual([
				['workflow:read', 'workflow:execute'],
				['workflow:read', 'workflow:execute'],
				[],
			]);
		});
	});

	describe('addRunBy', () => {
		const user = mock<User>({ id: 'viewer' });
		const summary = (
			startedById: string | null,
		): ExecutionSummary & { runBy?: ExecutionRunBy } => ({
			id: '1',
			mode: 'manual',
			createdAt: new Date(),
			startedAt: null,
			workflowId: 'wf-1',
			status: 'success',
			startedById,
		});
		const supportAgent = {
			status: 'found' as const,
			agentId: 'agent-1',
			projectId: 'project-1',
			name: 'Support Agent',
			canOpen: true,
			personalisation: DEFAULT_AGENT_PERSONALISATION,
		};

		it('names an agent, a person, a service account and a deleted account, with one lookup each', async () => {
			agentRunAttribution.resolveAccounts.mockResolvedValue(
				new Map([['agent-account', supportAgent]]),
			);
			personRepository.getNamesByIds.mockResolvedValue([
				{ id: 'person-1', firstName: 'Ada', lastName: 'Lovelace' },
			]);
			// The account of an agent is a service account too: the agent wins.
			serviceAccountRepository.findNamesByIds.mockResolvedValue([
				{ id: 'agent-account', name: 'Support Agent account' },
				{ id: 'api-account', name: 'Billing sync' },
			]);
			const byAgent = summary('agent-account');
			const byPerson = summary('person-1');
			const byPersonAgain = summary('person-1');
			const byServiceAccount = summary('api-account');
			const byDeleted = summary('gone');
			const byNoOne = summary(null);

			await service.addRunBy(user, [
				byAgent,
				byPerson,
				byPersonAgain,
				byServiceAccount,
				byDeleted,
				byNoOne,
			]);

			const ids = ['agent-account', 'person-1', 'api-account', 'gone'];
			expect(agentRunAttribution.resolveAccounts).toHaveBeenCalledWith(user, ids);
			expect(personRepository.getNamesByIds).toHaveBeenCalledWith(ids);
			expect(serviceAccountRepository.findNamesByIds).toHaveBeenCalledWith(ids);
			expect(byAgent.runBy).toEqual({ kind: 'agent', agent: supportAgent });
			expect(byPerson.runBy).toEqual({ kind: 'user', firstName: 'Ada', lastName: 'Lovelace' });
			expect(byPersonAgain.runBy).toEqual(byPerson.runBy);
			expect(byServiceAccount.runBy).toEqual({
				kind: 'user',
				firstName: 'Billing sync',
				lastName: null,
			});
			expect(byDeleted.runBy).toEqual({ kind: 'deleted' });
			expect(byNoOne.runBy).toBeUndefined();
			for (const s of [byAgent, byPerson, byServiceAccount, byDeleted, byNoOne]) {
				expect(s).not.toHaveProperty('startedById');
			}
		});

		it('names a person without a name with empty names, not as deleted', async () => {
			agentRunAttribution.resolveAccounts.mockResolvedValue(new Map());
			personRepository.getNamesByIds.mockResolvedValue([
				{ id: 'person-1', firstName: undefined, lastName: undefined } as never,
			]);
			serviceAccountRepository.findNamesByIds.mockResolvedValue([]);
			const byPerson = summary('person-1');

			await service.addRunBy(user, [byPerson]);

			expect(byPerson.runBy).toEqual({ kind: 'user', firstName: null, lastName: null });
		});

		it('keeps a runBy that is already set and does not look up its account', async () => {
			agentRunAttribution.resolveAccounts.mockResolvedValue(new Map());
			personRepository.getNamesByIds.mockResolvedValue([]);
			serviceAccountRepository.findNamesByIds.mockResolvedValue([]);
			const fromRunData: ExecutionRunBy = { kind: 'agent', agent: supportAgent };
			const execution = { ...summary('agent-account'), runBy: fromRunData };

			await service.addRunBy(user, [execution]);

			expect(execution.runBy).toBe(fromRunData);
			expect(execution).not.toHaveProperty('startedById');
			expect(agentRunAttribution.resolveAccounts).toHaveBeenCalledWith(user, []);
		});
	});
});
