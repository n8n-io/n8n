import {
	GLOBAL_AGENT_ROLE,
	type OperationContext,
	ServiceAccountRepository,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import {
	GLOBAL_AGENT_ROLE_SLUG,
	PROJECT_AGENT_OWNER_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
} from '@n8n/permissions';

import {
	type ServiceAccountOwnerRemoval,
	type SystemDeletionActor,
	UserService,
} from '@/services/user.service';

/**
 * Creates and removes service accounts. A service account always has a
 * personal project, because users share resources with an account through it.
 * Internal only: no endpoint calls this yet.
 */
@Service()
export class ServiceAccountService {
	constructor(
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly userService: UserService,
	) {}

	/** Creates an agent service account with the `global:agent` role and its personal project. */
	async create(name: string, ctx: OperationContext = {}) {
		return await this.serviceAccountRepository.createWithPersonalProject(
			{ name, role: GLOBAL_AGENT_ROLE },
			ctx,
		);
	}

	/**
	 * Removes the account through the same path as a person, so every module
	 * cleanup runs for it too. `actor` is the person who caused the removal, for
	 * the audit event. With `transferId`, the work of the personal project moves
	 * to that project. Without it, the work is deleted with the account.
	 *
	 * `owner` removes what acts as the account, such as an agent, in the same
	 * deletion. See {@link ServiceAccountOwnerRemoval}. It also runs when no
	 * service account has this id.
	 *
	 * Returns `false` when no service account has this id.
	 */
	async remove(
		serviceAccountId: string,
		actor: User | SystemDeletionActor,
		transferId: string | undefined,
		ctx: OperationContext,
		owner: ServiceAccountOwnerRemoval,
	): Promise<boolean> {
		const serviceAccount = await this.serviceAccountRepository.findById(serviceAccountId);
		if (!serviceAccount) {
			await owner.cleanUp();
			await owner.deleteInTransaction(ctx);
			return false;
		}

		// The deletion removes the work of the personal project as the account
		// itself, so the account needs the write scopes of the owner role. If the
		// deletion fails, the account gets its read-only role back.
		const wasReadOnly =
			(await this.serviceAccountRepository.findPersonalProjectRoleSlug(serviceAccountId, ctx)) ===
			PROJECT_AGENT_OWNER_ROLE_SLUG;
		if (wasReadOnly) {
			await this.serviceAccountRepository.setPersonalProjectRole(
				serviceAccountId,
				PROJECT_OWNER_ROLE_SLUG,
				ctx,
			);
		}

		try {
			await this.userService.deleteServiceAccount(actor, serviceAccountId, transferId, ctx, owner);
		} catch (error) {
			if (wasReadOnly) {
				await this.serviceAccountRepository.setPersonalProjectRole(
					serviceAccountId,
					PROJECT_AGENT_OWNER_ROLE_SLUG,
					ctx,
				);
			}
			throw error;
		}
		return true;
	}

	/**
	 * Gives an agent account full ownership of its personal project, or takes it
	 * away. Without it, the account can only read and list there.
	 * Only for agent accounts, because other accounts always own their project.
	 */
	async setPersonalProjectFullAccess(
		accountId: string,
		fullAccess: boolean,
		ctx: OperationContext = {},
	): Promise<void> {
		await this.assertAgentAccount(accountId, ctx);

		const updated = await this.serviceAccountRepository.setPersonalProjectRole(
			accountId,
			fullAccess ? PROJECT_OWNER_ROLE_SLUG : PROJECT_AGENT_OWNER_ROLE_SLUG,
			ctx,
		);
		if (!updated) {
			throw new UserError('The agent account has no personal project');
		}
	}

	/** True when the agent account owns its personal project fully. */
	async hasPersonalProjectFullAccess(
		accountId: string,
		ctx: OperationContext = {},
	): Promise<boolean> {
		const roleSlug = await this.serviceAccountRepository.findPersonalProjectRoleSlug(
			accountId,
			ctx,
		);
		return roleSlug === PROJECT_OWNER_ROLE_SLUG;
	}

	private async assertAgentAccount(accountId: string, ctx: OperationContext) {
		const account = await this.serviceAccountRepository.findWithRoleById(accountId, ctx);
		if (account?.role.slug !== GLOBAL_AGENT_ROLE_SLUG) {
			throw new UserError('Only an agent account can change its personal project access');
		}
	}
}
