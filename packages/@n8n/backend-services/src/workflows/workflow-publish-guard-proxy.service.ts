import type { Project } from '@n8n/db';
import { Service } from '@n8n/di';

/**
 * Lets a module veto publishing a workflow without core depending on the module:
 * it registers an implementation on {@link WorkflowPublishGuardProxy} and throws
 * to block. With no provider registered, publishing is allowed and a move unpublishes nothing.
 */
export interface WorkflowPublishGuard {
	assertCanPublish(workflowId: string, target: WorkflowPublishTarget): Promise<void>;

	/**
	 * The workflows that must stay unpublished after a move into `project`, because their
	 * published version needs an approved review there.
	 */
	findWorkflowsRequiringReviewAfterMove(
		versions: Array<{ workflowId: string; versionId: string }>,
		project: Pick<Project, 'id' | 'type'>,
	): Promise<Set<string>>;
}

export interface WorkflowPublishTarget {
	versionId: string;
	/** The publish comes from a source control pull. A provider can relax its checks for it. */
	fromSourceControlPull?: boolean;
}

@Service()
export class WorkflowPublishGuardProxy implements WorkflowPublishGuard {
	private provider: WorkflowPublishGuard | null = null;

	registerProvider(provider: WorkflowPublishGuard): void {
		this.provider = provider;
	}

	async assertCanPublish(workflowId: string, target: WorkflowPublishTarget): Promise<void> {
		await this.provider?.assertCanPublish(workflowId, target);
	}

	async findWorkflowsRequiringReviewAfterMove(
		versions: Array<{ workflowId: string; versionId: string }>,
		project: Pick<Project, 'id' | 'type'>,
	): Promise<Set<string>> {
		return (
			(await this.provider?.findWorkflowsRequiringReviewAfterMove(versions, project)) ?? new Set()
		);
	}
}
