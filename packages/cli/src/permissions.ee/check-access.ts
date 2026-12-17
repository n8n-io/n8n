import { ModuleRegistry } from '@n8n/backend-common';
import type { User, EntityManager } from '@n8n/db';
import {
	CredentialsEntity,
	CredentialsRepository,
	Project,
	ProjectRepository,
	RoleRepository,
	SharedCredentials,
	SharedCredentialsRepository,
	SharedWorkflow,
	SharedWorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { hasGlobalScope, type Principal, type Scope } from '@n8n/permissions';

import { CredentialsFinderService, RoleService } from '@n8n/backend-services';
import { NotFoundError, UnexpectedError } from '@n8n/errors';

import { ServiceAccountProjects } from '@/services/service-account-projects';

const INSTANCE_CREDENTIAL_MANAGEMENT_SCOPES = new Set<Scope>([
	'credential:read',
	'credential:update',
	'credential:delete',
]);

/**
 * Scopes that an agent account gets on the credentials of its home project. The
 * agent is owned by that project but is not a member, so no project role gives
 * them. This is the implicit owner access, made explicit as a list.
 */
export const AGENT_HOME_PROJECT_SCOPES: readonly Scope[] = ['credential:read'];

function isServiceAccount(principal: User | Principal): boolean {
	return ('kind' in principal ? principal.kind : principal.type) === 'service';
}

/** The home project of the agent whose account is `principal`, if it is one. */
async function findAgentHomeProjectId(principal: User | Principal): Promise<string | undefined> {
	if (!isServiceAccount(principal)) return undefined;
	const projects = await Container.get(ServiceAccountProjects).findProjectsOfAccounts([
		principal.id,
	]);
	return projects.get(principal.id)?.id;
}

/**
 * Global credentials bypass per-recipient sharing rows, so they are checked
 * separately: read-only access for any global credential, plus connect
 * access when the credential is an end-user (resolvable) credential.
 */
async function hasGlobalCredentialAccess(
	credentialsFinderService: CredentialsFinderService,
	credentialId: string,
	scopes: Scope[],
): Promise<boolean> {
	const isReadOnlyRequest = credentialsFinderService.hasGlobalReadOnlyAccess(scopes);
	const isConnectRequest = credentialsFinderService.hasGlobalConnectAccess(scopes);
	if (!isReadOnlyRequest && !isConnectRequest) return false;

	const globalCredential = await credentialsFinderService.findGlobalCredentialById(credentialId);
	if (!globalCredential) return false;

	return isReadOnlyRequest || globalCredential.isResolvable;
}

/**
 * Check if a user has the required scopes. The check can be:
 *
 * - only for scopes in the user's global role, or
 * - for scopes in the user's global role, else for scopes in the resource roles
 *   of projects including the user and the resource, else for scopes in the
 *   project roles in those projects.
 */
export async function userHasScopes(
	user: User | Principal,
	scopes: Scope[],
	globalOnly: boolean,
	{
		credentialId,
		workflowId,
		projectId,
		dataTableId,
		agentId,
	}: {
		credentialId?: string;
		workflowId?: string;
		projectId?: string;
		dataTableId?: string;
		agentId?: string;
	} /* only one */,
	entityManager?: EntityManager,
): Promise<boolean> {
	if (hasGlobalScope(user, scopes, { mode: 'allOf' })) return true;

	if (
		credentialId &&
		hasGlobalScope(user, 'credential:manageInstance') &&
		scopes.every((scope) => INSTANCE_CREDENTIAL_MANAGEMENT_SCOPES.has(scope))
	) {
		const credentialsRepository = entityManager
			? entityManager.getRepository(CredentialsEntity)
			: Container.get(CredentialsRepository);
		if (
			await credentialsRepository.existsBy({
				id: credentialId,
				usageScope: 'instance',
			})
		) {
			return true;
		}
	}

	if (globalOnly) return false;

	// Find which projects the user has access to with the required scopes.
	// This is done by finding the projects where the user has a role with at least the required scopes.
	const projectQueryBuilder = entityManager
		? entityManager.createQueryBuilder(Project, 'project')
		: Container.get(ProjectRepository).createQueryBuilder('project');

	const userProjectIds = (
		await projectQueryBuilder
			.innerJoin('project.projectRelations', 'relation')
			.innerJoin('relation.role', 'role')
			.innerJoin('role.scopes', 'scope')
			.where('relation.userId = :userId', { userId: user.id })
			.andWhere('scope.slug IN (:...scopes)', { scopes })
			.groupBy('project.id')
			.having('COUNT(DISTINCT scope.slug) = :scopeCount', { scopeCount: scopes.length })
			.select(['project.id AS id'])
			.getRawMany()
	).map((row: { id: string }) => row.id);

	// Find which resource roles are defined to contain the required scopes.
	// Then find at least one of the above qualifying projects having one of
	// those resource roles over the resource being checked.
	const roleService = Container.get(RoleService);
	const loadRoles = entityManager
		? async () => await Container.get(RoleRepository).findAll(entityManager)
		: undefined;
	const rolesWithScope = async (namespace: 'credential' | 'workflow') =>
		loadRoles
			? await roleService.rolesWithScope(namespace, scopes, loadRoles)
			: await roleService.rolesWithScope(namespace, scopes);

	if (credentialId) {
		const credentialRepo = entityManager
			? entityManager.getRepository(SharedCredentials)
			: Container.get(SharedCredentialsRepository);

		const credentials = await credentialRepo.findBy({ credentialsId: credentialId });
		if (!credentials.length) {
			throw new NotFoundError(`Credential with ID "${credentialId}" not found.`);
		}

		const validRoles = await rolesWithScope('credential');

		const hasValidRoles = credentials.some(
			(c) => userProjectIds.includes(c.projectId) && validRoles.includes(c.role),
		);

		if (hasValidRoles) {
			return true;
		}

		// Owner route: an agent account uses the credentials of its home project.
		if (scopes.every((scope) => AGENT_HOME_PROJECT_SCOPES.includes(scope))) {
			const homeProjectId = await findAgentHomeProjectId(user);
			if (
				homeProjectId &&
				credentials.some((c) => c.projectId === homeProjectId && validRoles.includes(c.role))
			) {
				return true;
			}
		}

		const credentialsFinderService = Container.get(CredentialsFinderService);
		return await hasGlobalCredentialAccess(credentialsFinderService, credentialId, scopes);
	}

	if (workflowId) {
		const workflowRepo = entityManager
			? entityManager.getRepository(SharedWorkflow)
			: Container.get(SharedWorkflowRepository);

		const workflows = await workflowRepo.findBy({ workflowId });

		if (!workflows.length) {
			throw new NotFoundError(`Workflow with ID "${workflowId}" not found.`);
		}

		const validRoles = await rolesWithScope('workflow');

		return workflows.some(
			(w) => userProjectIds.includes(w.projectId) && validRoles.includes(w.role),
		);
	}

	if (dataTableId) {
		const moduleRegistry = Container.get(ModuleRegistry);
		if (!moduleRegistry.isActive('data-table')) {
			throw new NotFoundError(`Data table with ID "${dataTableId}" not found.`);
		}

		const { DataTableRepository } = await import('@n8n/backend-module-data-table');
		const dataTable = await Container.get(DataTableRepository).findOne({
			where: { id: dataTableId },
			relations: ['project'],
		});

		if (!dataTable) {
			throw new NotFoundError(`Data table with ID "${dataTableId}" not found.`);
		}

		// Data tables don't have resource-level roles, only project-level access
		return userProjectIds.includes(dataTable.project.id);
	}

	if (agentId) {
		const moduleRegistry = Container.get(ModuleRegistry);
		if (!moduleRegistry.isActive('agents')) {
			throw new NotFoundError(`Agent with ID "${agentId}" not found.`);
		}

		const { AgentRepository } = await import('@/modules/agents/repositories/agent.repository.js');
		// Project-scoped lookup: an instance agent resolves to no agent, same
		// as a missing one, so both read as not found.
		const agent = await Container.get(AgentRepository).findById(agentId);

		if (!agent) {
			throw new NotFoundError(`Agent with ID "${agentId}" not found.`);
		}

		// Agents don't have resource-level roles, only project-level access
		return userProjectIds.includes(agent.projectId);
	}

	if (projectId) return userProjectIds.includes(projectId);

	throw new UnexpectedError(
		"`@ProjectScope` decorator was used but does not have a `credentialId`, `workflowId`, `dataTableId`, `agentId`, or `projectId` in its URL parameters. This is likely an implementation error. If you're a developer, please check your URL is correct or that this should be using `@GlobalScope`.",
	);
}

/**
 * Whether an account (a person or an agent) can use a credential at run time.
 * A missing credential is a "no", not an error.
 */
export async function canAccountUse(
	account: User | Principal,
	resource: { credentialId: string },
): Promise<boolean> {
	try {
		return await userHasScopes(account, ['credential:read'], false, resource);
	} catch (error) {
		if (error instanceof NotFoundError) return false;
		throw error;
	}
}
