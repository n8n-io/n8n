import type { ExecutionRunBy } from '@n8n/api-types';
import type { ExecutionSummaries, User } from '@n8n/db';
import { PersonRepository, ServiceAccountRepository } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { Scope } from '@n8n/permissions';
import type { ExecutionSummary } from 'n8n-workflow';

import { AgentRunAttributionService } from '@/modules/agents/agent-run-attribution.service';

import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { RoleService, WorkflowSharingService } from '@n8n/backend-services';

import { hasPosition, type ExecutionCursor } from './execution-cursor';
import {
	COMPLETED_STATUSES,
	ExecutionListV1Service,
	type ListExecutionsResponse,
} from './execution-list-v1.service';
import type { ExecutionListV2Service } from './execution-list-v2.service';

function emptyPage(): ListExecutionsResponse {
	return { results: [], nextCursor: null, count: 0, estimated: false };
}

/**
 * Entry point for execution list requests. Routes to the v1 provider, or to
 * the v1+v2 provider that combines both.
 *
 * Engine v1 executions live in the CP, engine v2 executions live in the DP.
 */
@Service()
export class ExecutionListService {
	constructor(
		private readonly v1Service: ExecutionListV1Service,
		private readonly dataPlane: EngineDataPlaneProxyService,
		private readonly workflowSharingService: WorkflowSharingService,
		private readonly roleService: RoleService,
		private readonly agentRunAttribution: AgentRunAttributionService,
		private readonly personRepository: PersonRepository,
		private readonly serviceAccountRepository: ServiceAccountRepository,
	) {}

	/** Lists executions for the executions page. */
	async listExecutionsForUI(
		query: ExecutionSummaries.RangeQuery,
		cursor?: ExecutionCursor,
	): Promise<ListExecutionsResponse> {
		// Without a status filter the list combines two blocks: current on top, then
		// a completed-only page. Every page keeps that completed filter, so "load
		// more" never repeats the current rows and the count stays completed-only.
		// Only the first page prepends the current block.
		const combinesCurrentAndCompleted = !query.status?.length;
		const hasPositionInCursor = hasPosition(cursor);

		// The `startedAt` order is what both stores page against, so the merge and
		// the cursor agree on what "next" means.
		const pageQuery: ExecutionSummaries.RangeQuery = {
			...query,
			order: { startedAt: 'DESC' },
			...(combinesCurrentAndCompleted ? { status: COMPLETED_STATUSES } : {}),
		};

		if (this.excludesEveryExecution(query)) return emptyPage();

		const provider = await this.provider();

		return combinesCurrentAndCompleted && !hasPositionInCursor
			? await provider.findCurrentAndCompleted(pageQuery)
			: await provider.findPageWithCount(pageQuery, cursor);
	}

	/**
	 * Lists a single "page" of executions and full count. A page is `limit`
	 * executions starting from `cursor` position.
	 */
	async findPageWithCount(
		query: ExecutionSummaries.RangeQuery,
		cursor?: ExecutionCursor,
	): Promise<ListExecutionsResponse> {
		if (this.excludesEveryExecution(query)) return emptyPage();

		const provider = await this.provider();

		return await provider.findPageWithCount(query, cursor);
	}

	/** Assigns the caller's scopes for each listed execution's workflow, in place. */
	async addScopes(user: User, summaries: ExecutionSummaries.ExecutionSummaryWithScopes[]) {
		const workflowIds = [...new Set(summaries.map((s) => s.workflowId))];

		const scopes = Object.fromEntries(
			await this.workflowSharingService.getSharedWorkflowScopes(workflowIds, user),
		);

		for (const s of summaries) {
			s.scopes = scopes[s.workflowId] ?? [];
		}
	}

	/**
	 * Assigns who started each execution, in place, and removes the raw ID. Keeps a
	 * `runBy` that is already set. Resolves each page with one query for each kind of account.
	 */
	async addRunBy(
		user: User,
		summaries: Array<Pick<ExecutionSummary, 'startedById'> & { runBy?: ExecutionRunBy | null }>,
	) {
		const accountIds = [
			...new Set(summaries.flatMap((s) => (s.startedById && !s.runBy ? [s.startedById] : []))),
		];

		const [agents, people, serviceAccounts] = await Promise.all([
			this.agentRunAttribution.resolveAccounts(user, accountIds),
			this.personRepository.getNamesByIds(accountIds),
			this.serviceAccountRepository.findNamesByIds(accountIds),
		]);
		const peopleById = new Map(people.map((person) => [person.id, person]));
		const serviceAccountsById = new Map(serviceAccounts.map((account) => [account.id, account]));

		for (const s of summaries) {
			const accountId = s.startedById;
			delete s.startedById;
			if (!accountId || s.runBy) continue;

			const agent = agents.get(accountId);
			const person = peopleById.get(accountId);
			// With the agents module off, the account of an agent shows its own name.
			const serviceAccount = serviceAccountsById.get(accountId);
			if (agent) {
				s.runBy = { kind: 'agent', agent };
			} else if (person) {
				s.runBy = {
					kind: 'user',
					firstName: person.firstName ?? null,
					lastName: person.lastName ?? null,
				};
			} else if (serviceAccount) {
				s.runBy = { kind: 'user', firstName: serviceAccount.name, lastName: null };
			} else {
				s.runBy = { kind: 'deleted' };
			}
		}
	}

	/**
	 * Build sharing options for execution queries. Visibility is resolved from
	 * the user's role scopes — same as the workflow list — and is deliberately
	 * not gated on the sharing license, which only gates sharing actions.
	 */
	async buildSharingOptions(
		scope: Scope,
	): Promise<ExecutionSummaries.RangeQuery['sharingOptions']> {
		const projectRoles = await this.roleService.rolesWithScope('project', [scope]);
		const workflowRoles = await this.roleService.rolesWithScope('workflow', [scope]);
		return { scopes: [scope], projectRoles, workflowRoles };
	}

	/**
	 * Engine v2 executions live in the data plane. Without it, an engine v2
	 * filter matches nothing, and must not fall back to the v1 executions.
	 */
	private excludesEveryExecution(query: ExecutionSummaries.RangeQuery) {
		return query.engine === 'v2' && !this.dataPlane.isAvailable();
	}

	/** The provider for this request: v1 alone, or v1 merged with v2. */
	private async provider(): Promise<ExecutionListV1Service | ExecutionListV2Service> {
		if (!this.dataPlane.isAvailable()) return this.v1Service;

		const { ExecutionListV2Service } = await import('./execution-list-v2.service.js');

		return Container.get(ExecutionListV2Service);
	}
}
