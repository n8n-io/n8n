import { Logger } from '@n8n/backend-common';
import type { OperationContext } from '@n8n/db';
import {
	OwnershipTransferHandlerRegistry,
	type AfterCommitCallback,
	type UserDeletionContext,
} from '@n8n/backend-services';
import {
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	UserRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { CredentialsService } from '@/credentials/credentials.service';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { FolderService } from '@/services/folder.service';
import { OwnershipService } from '@/services/ownership.service';
import { WorkflowService } from '@/workflows/workflow.service';

/**
 * The single place where a project's resources change owner (user deletion
 * with transfer, LDAP reset). Every project-owned resource type must be
 * handled here — either directly or through a registered
 * {@link ProjectOwnershipTransferHandler} — and listed in
 * `ownership-transfer.manifest.ts`, enforced by the manifest guard test and
 * the `project-owned-entity-transfer` lint rule.
 */
@Service()
export class OwnershipTransferService {
	constructor(
		private readonly userRepository: UserRepository,
		private readonly workflowService: WorkflowService,
		private readonly credentialsService: CredentialsService,
		private readonly folderService: FolderService,
		private readonly ownershipService: OwnershipService,
		private readonly transferHandlers: OwnershipTransferHandlerRegistry<
			Parameters<WorkflowService['transferAll']>[2]
		>,
		private readonly sharedWorkflowRepository: SharedWorkflowRepository,
		private readonly workflowRepository: WorkflowRepository,
		private readonly sharedCredentialsRepository: SharedCredentialsRepository,
		private readonly policyEnforcementService: PolicyEnforcementService,
		private readonly logger: Logger,
	) {}

	async enforceTransferPolicy(
		fromProjectId: string,
		toProjectId: string,
		actor: PolicyActor,
	): Promise<void> {
		if (this.policyEnforcementService.hasChecksFor('workflowTransfer')) {
			const ownedWorkflows = await this.sharedWorkflowRepository.find({
				select: { workflowId: true },
				where: { projectId: fromProjectId, role: 'workflow:owner' },
			});
			const workflows = await this.workflowRepository.findByIds(
				ownedWorkflows.map(({ workflowId }) => workflowId),
				{ fields: ['name', 'nodes'] },
			);
			for (const workflow of workflows) {
				await this.policyEnforcementService.enforceWorkflowTransfer(
					{ workflow, targetProjectId: toProjectId },
					actor,
				);
			}
		}

		if (this.policyEnforcementService.hasChecksFor('credentialTransfer')) {
			const credentials = await this.sharedCredentialsRepository.findOwnedCredentialsByProjects([
				fromProjectId,
			]);
			for (const { id, type } of credentials) {
				await this.policyEnforcementService.enforceCredentialTransfer(
					{ credential: { id, type }, targetProjectId: toProjectId },
					actor,
				);
			}
		}
	}

	/**
	 * Transfer all resources owned by the given projects to the destination
	 * project. Workflows, credentials, folders and handler-registered module
	 * resources move in a single transaction; post-commit side effects
	 * (cache invalidation, module callbacks) follow after the transaction commits.
	 */
	async transferAllResources(fromProjectIds: string[], toProjectId: string): Promise<void> {
		const transferredWorkflowIds: string[] = [];
		const afterCommitCallbacks: AfterCommitCallback[] = [];

		await this.userRepository.runInTransaction({}, async (trx, ctx) => {
			for (const fromProjectId of fromProjectIds) {
				transferredWorkflowIds.push(
					...(await this.workflowService.transferAll(fromProjectId, toProjectId, trx)),
				);
				await this.credentialsService.transferAll(fromProjectId, toProjectId, trx);
				await this.folderService.transferAllFoldersToProject(fromProjectId, toProjectId, trx);

				for (const handler of this.transferHandlers.getAll()) {
					const afterCommit = await handler.transferAll(fromProjectId, toProjectId, trx, ctx);
					if (afterCommit) {
						afterCommitCallbacks.push(afterCommit);
					}
				}
			}
		});

		// The transfer re-homed these workflows, so their cached owner project is
		// stale; invalidate after commit so ownership lookups re-read the DB.
		try {
			await this.ownershipService.invalidateWorkflowProjectCacheByIds(transferredWorkflowIds);
		} catch (error) {
			this.logger.warn(
				'Failed to invalidate the workflow project cache after an ownership transfer',
				{
					toProjectId,
					error: ensureError(error),
				},
			);
		}

		// The transfer is already saved. If this work fails, we only log the error.
		for (const afterCommitCallback of afterCommitCallbacks) {
			try {
				await afterCommitCallback();
			} catch (error) {
				this.logger.error('Module work after an ownership transfer failed', {
					toProjectId,
					error: ensureError(error),
				});
			}
		}
	}

	/**
	 * Remove all handler-registered module resources owned by the given projects.
	 * Called before a project is deleted without a transferee, so module-owned
	 * data (e.g. data tables with their physical user tables) is cleaned up
	 * instead of being orphaned by the FK cascade.
	 */
	async deleteModuleOwnedResources(projectIds: string[]): Promise<void> {
		for (const projectId of projectIds) {
			for (const handler of this.transferHandlers.getAll()) {
				await handler.deleteAll(projectId);
			}
		}
	}

	/**
	 * Clean up user-owned module data before account deletion, with or without
	 * a transferee. Each module decides which data it must keep for audit history.
	 */
	async deleteUserOwnedModuleResources(
		userIds: string[],
		deletion: UserDeletionContext,
	): Promise<void> {
		for (const userId of userIds) {
			for (const handler of this.transferHandlers.getAll()) {
				await handler.deleteAllForUser?.(userId, deletion);
			}
		}
	}

	/**
	 * Runs the module changes in the transaction that deletes the account. Returns a
	 * callback for the module work that must wait for the commit.
	 */
	async finalizeUserDeletion(
		userId: string,
		personalProjectId: string,
		ctx: OperationContext,
	): Promise<AfterCommitCallback> {
		const afterCommits: AfterCommitCallback[] = [];
		for (const handler of this.transferHandlers.getAll()) {
			const afterCommit = await handler.finalizeUserDeletion?.(userId, personalProjectId, ctx);
			if (afterCommit) {
				afterCommits.push(afterCommit);
			}
		}

		// The account is already deleted here, so a failure must not fail the delete.
		return async () => {
			for (const afterCommit of afterCommits) {
				try {
					await afterCommit();
				} catch (error) {
					this.logger.error('Module work after a user delete failed', {
						userId,
						error: ensureError(error),
					});
				}
			}
		};
	}
}
