import { CredentialsFinderService } from '@n8n/backend-services';
import {
	CredentialsRepository,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	WorkflowRepository,
	type Project,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';

import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import type { PackageManifest } from '@/modules/n8n-packages/spec/manifest.schema';
import { ProjectService } from '@/services/project.service.ee';
import { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import type { BranchPlacements } from './branch-index';
import {
	checkPromoteDependencies,
	outsideWorkflowProjects,
	ownPersonalWorkflowIds,
	type DependencyOwner,
	type PromoteDependencyCheck,
	type PromoteDependencyFacts,
} from './promote-dependency-check';

type CheckInput = {
	user: User;
	/** The export of the promoted projects. */
	manifest: PackageManifest;
	projectIds: readonly string[];
	/** `null` when the branch holds no package, or when the Promote replaces the whole package. */
	branchManifest: BranchPlacements | null;
	/** `branchManifest` is the head of a review. */
	branchIsReviewHead?: boolean;
};

/** Reads what the Promote dependency check needs to know about this instance, then runs it. */
@Service()
export class PromoteDependencyCheckService {
	constructor(
		private readonly credentialsRepository: CredentialsRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly credentialsFinder: CredentialsFinderService,
		private readonly workflowFinder: WorkflowFinderService,
		private readonly projectService: ProjectService,
		private readonly variablesService: VariablesService,
	) {}

	async check(input: CheckInput): Promise<PromoteDependencyCheck> {
		return checkPromoteDependencies(await this.readFacts(input));
	}

	/**
	 * The check, and the team project of each workflow outside the Promote that the user can read.
	 * The preview names that project, also for a workflow that the branch already holds. It also
	 * gives the workflows that the personal project of the user owns.
	 */
	async checkWithWorkflowProjects(input: CheckInput): Promise<
		PromoteDependencyCheck & {
			workflowProjects: Map<string, { id: string; name: string }>;
			ownPersonalWorkflowIds: Set<string>;
		}
	> {
		const [facts, personalProject] = await Promise.all([
			this.readFacts(input),
			this.projectService.getPersonalProject(input.user),
		]);
		const withUser = { ...facts, userPersonalProjectId: personalProject?.id };
		return {
			...checkPromoteDependencies(withUser),
			workflowProjects: outsideWorkflowProjects(withUser),
			ownPersonalWorkflowIds: ownPersonalWorkflowIds(withUser),
		};
	}

	private async readFacts({
		user,
		manifest,
		projectIds,
		branchManifest,
		branchIsReviewHead = false,
	}: CheckInput): Promise<PromoteDependencyFacts> {
		const { requirements } = manifest;
		const credentialIds = (requirements?.credentials ?? []).map(({ id }) => id);
		// A workflow of the export belongs to a promoted project, so it needs no lookup.
		const exportedWorkflowIds = new Set((manifest.workflows ?? []).map(({ id }) => id));
		const workflowIds = (requirements?.workflows ?? [])
			.map(({ id }) => id)
			.filter((id) => !exportedWorkflowIds.has(id));

		const [credentialNames, credentialOwners, workflowOwners, variables, workflowNames] =
			await Promise.all([
				// A credential that has no row is missing on this instance.
				this.credentialsRepository.findNamesByIds(credentialIds),
				this.sharedCredentialsRepository.findOwnerProjectsByCredentialIds(credentialIds),
				this.sharedWorkflowRepository.findOwnerProjectsByWorkflowIds(workflowIds),
				// The unfiltered list, because a workflow resolves a variable that the user cannot see.
				requirements?.variables?.length ? this.variablesService.getAllCached() : [],
				this.workflowRepository.findByIds(workflowIds, { fields: ['name'] }),
			]);
		const promotedProjectIds = new Set(projectIds);

		return {
			manifest,
			promotedProjectIds,
			branchManifest,
			branchIsReviewHead,
			existingCredentialIds: new Set(credentialNames.map(({ id }) => id)),
			credentialOwners: toOwners(credentialOwners),
			workflowOwners: toOwners(workflowOwners),
			...(await this.readAccess(user, promotedProjectIds, credentialOwners, workflowOwners)),
			variables: variables.map(({ key, project }) => ({
				name: key,
				projectId: project?.id ?? null,
			})),
			credentialNames: new Map(credentialNames.map(({ id, name }) => [id, name])),
			workflowNames: new Map(workflowNames.map(({ id, name }) => [id, name])),
		};
	}

	/**
	 * What the user can read of the dependencies outside the promoted projects: the team projects
	 * that own one, and the credentials and workflows that they own.
	 */
	private async readAccess(
		user: User,
		promotedProjectIds: ReadonlySet<string>,
		credentialOwners: ReadonlyMap<string, Project>,
		workflowOwners: ReadonlyMap<string, Project>,
	) {
		const outside = (owners: ReadonlyMap<string, Project>) =>
			[...owners].filter(([, owner]) => !promotedProjectIds.has(owner.id));
		const outsideCredentials = outside(credentialOwners);
		const outsideWorkflows = outside(workflowOwners);
		const teamOwnerIds = [
			...new Set(
				[...outsideCredentials, ...outsideWorkflows].flatMap(([, owner]) =>
					owner.type === 'team' ? owner.id : [],
				),
			),
		];
		const [readableProjectIds, readableCredentialIds, readableWorkflowIds] = await Promise.all([
			teamOwnerIds.length > 0
				? this.projectService.getProjectIdsWithScope(user, ['project:read'], teamOwnerIds)
				: [],
			this.credentialsFinder.findCredentialIdsWithScopeForUser(
				outsideCredentials.map(([id]) => id),
				user,
				['credential:read'],
			),
			this.workflowFinder.findWorkflowIdsWithScopeForUser(
				outsideWorkflows.map(([id]) => id),
				user,
				['workflow:read'],
			),
		]);
		return {
			readableProjectIds: new Set(readableProjectIds),
			readableCredentialIds,
			readableWorkflowIds,
		};
	}
}

/** Keeps the name of a team project only. The name of a personal project holds an email. */
function toOwners(projects: ReadonlyMap<string, Project>): Map<string, DependencyOwner> {
	return new Map(
		[...projects].map(([id, { id: projectId, type, name }]) => [
			id,
			type === 'team' ? { id: projectId, type, name } : { id: projectId, type },
		]),
	);
}
