import { Logger } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import type { Project } from '@n8n/db';
import { accountFullName } from '@n8n/db';
import { Service } from '@n8n/di';
import { type INode, type IWorkflowBase, type WorkflowSettings } from 'n8n-workflow';

import { SubworkflowPolicyDenialError } from '@/errors/subworkflow-policy-denial.error';
import { AccessService } from '@/services/access.service';
import { OwnershipService } from '@/services/ownership.service';
import { UrlService } from '@n8n/backend-services';

type Policy = WorkflowSettings.CallerPolicy;
type WorkflowWithCallerPolicy = Pick<IWorkflowBase, 'id' | 'settings'>;

const VALID_POLICIES: readonly Policy[] = ['none', 'workflowsFromAList', 'workflowsFromSameOwner'];

/** Stored policy value that no longer exists, e.g. the removed `any`. Denies every caller. */
const REMOVED_POLICY = 'removed' as const;

type ResolvedPolicy = Policy | typeof REMOVED_POLICY;

function isValidPolicy(policy: string): policy is Policy {
	return VALID_POLICIES.some((validPolicy) => validPolicy === policy);
}

@Service()
export class SubworkflowPolicyChecker {
	constructor(
		private readonly logger: Logger,
		private readonly ownershipService: OwnershipService,
		private readonly globalConfig: GlobalConfig,
		private readonly accessService: AccessService,
		private readonly urlService: UrlService,
	) {}

	/**
	 * Check whether the parent workflow is allowed to call the subworkflow.
	 */
	async check(
		subworkflow: WorkflowWithCallerPolicy,
		parentWorkflowId: string,
		node?: INode,
		userId?: string,
	) {
		const { id: subworkflowId } = subworkflow;

		if (!subworkflowId) return; // e.g. when running a subworkflow loaded from a file

		const denial = await this.findDenial(subworkflow, parentWorkflowId);

		if (policy === 'workflowsFromAList' && this.isListed(subworkflow, parentWorkflowId)) return;

		const { parentWorkflowProject, subworkflowProject } = await this.findProjects({
			parentWorkflowId,
			subworkflowId,
		});

		const areOwnedBySameProject = parentWorkflowProject.id === subworkflowProject.id;

		if (policy === 'workflowsFromSameOwner' && areOwnedBySameProject) return;

		this.logDenial({ parentWorkflowId, subworkflowId, policy });

		const errorDetails = await this.errorDetails(subworkflowProject, subworkflowId, userId);

		throw new SubworkflowPolicyDenialError({
			subworkflowId,
			subworkflowProject,
			node,
			instanceUrl: this.urlService.getInstanceBaseUrl(),
			...errorDetails,
		});
	}

	/**
	 * Same decision as `check`, but returned instead of thrown and not logged, for advisory
	 * callers that only preview a call.
	 */
	async isCallAllowed(subworkflow: WorkflowWithCallerPolicy, parentWorkflowId: string) {
		if (!subworkflow.id) return true;

		return (await this.findDenial(subworkflow, parentWorkflowId)) === null;
	}

	private async findDenial(
		subworkflow: WorkflowWithCallerPolicy,
		parentWorkflowId: string,
	): Promise<{ policy: DenialPolicy; subworkflowProject: Project } | null> {
		const policy = this.findPolicy(subworkflow);

		if (policy === 'any') return null;

		if (policy === 'workflowsFromAList' && this.isListed(subworkflow, parentWorkflowId))
			return null;

		const { parentWorkflowProject, subworkflowProject } = await this.findProjects({
			parentWorkflowId,
			subworkflowId: subworkflow.id,
		});

		const areOwnedBySameProject = parentWorkflowProject.id === subworkflowProject.id;

		if (policy === 'workflowsFromSameOwner' && areOwnedBySameProject) return null;

		return { policy, subworkflowProject };
	}

	/** Check whether a project-scoped caller, such as an Agent, may call the subworkflow. */
	async checkForProject(
		subworkflow: WorkflowWithCallerPolicy,
		parentProjectId: string,
		userId?: string,
	) {
		const denial = await this.findProjectDenial(subworkflow, parentProjectId);

		if (!denial) return;

		const { policy, subworkflowProject } = denial;
		const { id: subworkflowId } = subworkflow;

		if (!subworkflowId) return;

		const policy = this.findPolicy(subworkflow);

		const subworkflowProject = await this.ownershipService.getWorkflowProjectCached(subworkflowId);

		if (policy === 'workflowsFromSameOwner' && parentProjectId === subworkflowProject.id) return;

		this.logDenial({ parentProjectId, subworkflowId, policy });

		const errorDetails = await this.errorDetails(subworkflowProject, subworkflowId, userId);
		throw new SubworkflowPolicyDenialError({
			subworkflowId,
			subworkflowProject,
			callerType: 'agent',
			instanceUrl: this.urlService.getInstanceBaseUrl(),
			...errorDetails,
		});
	}

	/**
	 * Same decision as `checkForProject`, but returned instead of thrown and not logged, for
	 * callers that only preview a call, such as a list of the workflows that can be a tool.
	 */
	async isCallableByProject(subworkflow: WorkflowWithCallerPolicy, parentProjectId: string) {
		return (await this.findProjectDenial(subworkflow, parentProjectId)) === null;
	}

	private async findProjectDenial(
		subworkflow: WorkflowWithCallerPolicy,
		parentProjectId: string,
	): Promise<{ policy: DenialPolicy; subworkflowProject: Project } | null> {
		if (!subworkflow.id) return null;

		const policy = this.findPolicy(subworkflow);

		if (policy === 'any') return null;

		const subworkflowProject = await this.ownershipService.getWorkflowProjectCached(subworkflow.id);

		if (policy === 'workflowsFromSameOwner' && parentProjectId === subworkflowProject.id)
			return null;

		return { policy, subworkflowProject };
	}

	private async errorDetails(subworkflowProject: Project, subworkflowId: string, userId?: string) {
		const hasReadAccess = userId
			? await this.accessService.hasReadAccess(userId, subworkflowId)
			: false; /* no user ID in policy check for error workflow, so `false` to keep error message generic */

		if (subworkflowProject.type === 'team') return { hasReadAccess };

		const owner = await this.ownershipService.getPersonalProjectOwnerCached(subworkflowProject.id);

		return {
			hasReadAccess,
			ownerName: owner ? accountFullName(owner) : 'No owner (team project)',
		};
	}

	/**
	 * Find the subworkflow's caller policy. An unset policy resolves to the
	 * instance default. A stored value outside the supported policies, e.g. the
	 * removed `any`, denies every caller until the owner picks a new policy.
	 */
	private findPolicy(subworkflow: WorkflowWithCallerPolicy): ResolvedPolicy {
		const storedPolicy: string | undefined = subworkflow.settings?.callerPolicy;

		if (storedPolicy === undefined) return this.globalConfig.workflows.callerPolicyDefaultOption;

		return isValidPolicy(storedPolicy) ? storedPolicy : REMOVED_POLICY;
	}

	/**
	 * Find the projects that own the parent workflow and the subworkflow.
	 */
	private async findProjects({
		parentWorkflowId,
		subworkflowId,
	}: {
		parentWorkflowId: string;
		subworkflowId: string;
	}) {
		const [parentWorkflowProject, subworkflowProject] = await Promise.all([
			this.ownershipService.getWorkflowProjectCached(parentWorkflowId),
			this.ownershipService.getWorkflowProjectCached(subworkflowId),
		]);

		return { parentWorkflowProject, subworkflowProject };
	}

	/**
	 * Whether the subworkflow has the parent workflow listed as a caller.
	 */
	private isListed(subworkflow: WorkflowWithCallerPolicy, parentWorkflowId: string) {
		const callerIds =
			subworkflow.settings?.callerIds
				?.split(',')
				.map((id) => id.trim())
				.filter((id) => id !== '') ?? [];

		return callerIds.includes(parentWorkflowId);
	}

	private readonly denialReasons: Record<ResolvedPolicy, string> = {
		none: 'Subworkflow may not be called by any workflow',
		workflowsFromAList: 'Subworkflow may be called only by workflows from an allowlist',
		workflowsFromSameOwner: 'Subworkflow may be called only by workflows owned by the same project',
		removed:
			'Subworkflow stores a caller policy that no longer exists. Pick a new policy in the subworkflow settings',
	};

	private logDenial(
		details: {
			subworkflowId: string;
			policy: ResolvedPolicy;
		} & ({ parentWorkflowId: string } | { parentProjectId: string }),
	) {
		const { policy, ...context } = details;
		this.logger.warn('[SubworkflowPolicyChecker] Subworkflow execution denied', {
			reason: this.denialReasons[policy],
			...context,
		});
	}
}
