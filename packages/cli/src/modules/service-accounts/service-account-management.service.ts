import type {
	CreateServiceAccountDto,
	ServiceAccountCreator,
	ServiceAccountListResponse,
	ServiceAccountResponse,
} from '@n8n/api-types';
import { EventService, loginIdOf, RoleService } from '@n8n/backend-services';
import {
	GLOBAL_MEMBER_ROLE,
	type OperationContext,
	Person,
	type Role,
	RoleRepository,
	type ServiceAccount,
	ServiceAccountRepository,
	TransactionRunner,
	type User,
} from '@n8n/db';
import { Service } from '@n8n/di';
import { BadRequestError, ForbiddenError, NotFoundError } from '@n8n/errors';
import { isBuiltInRole, SERVICE_ACCOUNT_ALLOWED_SCOPES } from '@n8n/permissions';
import { randomUUID } from 'node:crypto';
import { validate as isUuid } from 'uuid';

import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';

const allowedScopes: ReadonlySet<string> = new Set(SERVICE_ACCOUNT_ALLOWED_SCOPES);

/**
 * Creates and reads the service accounts that admins manage. The accounts of
 * agents are not managed here: every read leaves them out.
 */
@Service()
export class ServiceAccountManagementService {
	constructor(
		private readonly serviceAccountRepository: ServiceAccountRepository,
		private readonly roleRepository: RoleRepository,
		private readonly roleService: RoleService,
		private readonly oauthClientRepository: OAuthClientRepository,
		private readonly transactionRunner: TransactionRunner,
		private readonly eventService: EventService,
	) {}

	/**
	 * Creates the account, its personal project and its client at the OAuth
	 * server of n8n in one transaction. The client ID is generated and is not
	 * the account ID. The audit event is sent after the transaction commits.
	 */
	async create(
		actor: User,
		{ name, description, role: roleSlug }: CreateServiceAccountDto,
		ctx: OperationContext,
	): Promise<ServiceAccountResponse> {
		const role = await this.resolveRole(roleSlug);
		const clientId = randomUUID();

		const serviceAccountId = await this.transactionRunner.run(ctx, async (txCtx) => {
			const { serviceAccount } = await this.serviceAccountRepository.createWithPersonalProject(
				{ name, role, description: description || null, createdById: actor.id },
				txCtx,
			);
			await this.oauthClientRepository.registerServiceAccountClient(
				{ id: clientId, name, serviceAccountId: serviceAccount.id },
				txCtx,
			);
			return serviceAccount.id;
		});

		this.eventService.emit('service-account-created', {
			user: actor,
			serviceAccountId,
			serviceAccountName: name,
			role: role.slug,
			clientId,
			loginId: loginIdOf(ctx),
		});

		return await this.get(serviceAccountId);
	}

	async list({ skip, take }: { skip: number; take: number }): Promise<ServiceAccountListResponse> {
		const [accounts, count] = await this.serviceAccountRepository.findStandaloneAccountsAndCount({
			skip,
			take,
		});
		const clientIds = await this.oauthClientRepository.findServiceAccountClientIds(
			accounts.map(({ id }) => id),
			{},
		);
		return {
			items: accounts.map((account) => toResponse(account, clientIds.get(account.id) ?? null)),
			count,
		};
	}

	/** Throws `NotFoundError` for an unknown ID and for the account of an agent. */
	async get(id: string): Promise<ServiceAccountResponse> {
		// Account IDs are UUIDs. Postgres rejects another value in the query, so answer it here.
		const account = isUuid(id)
			? await this.serviceAccountRepository.findStandaloneAccountById(id)
			: null;
		if (!account) throw new NotFoundError('Service account not found');

		const clientIds = await this.oauthClientRepository.findServiceAccountClientIds([id], {});
		return toResponse(account, clientIds.get(id) ?? null);
	}

	/**
	 * A service account holds the member role or a custom global role. Never
	 * owner, admin or the role of agents. A custom role may hold only the scopes
	 * in `SERVICE_ACCOUNT_ALLOWED_SCOPES`.
	 */
	private async resolveRole(slug: string): Promise<Role> {
		if (isBuiltInRole(slug)) {
			if (slug !== GLOBAL_MEMBER_ROLE.slug) {
				throw new BadRequestError(`A service account cannot have the role "${slug}"`);
			}
			return GLOBAL_MEMBER_ROLE;
		}

		const role = await this.roleRepository.findBySlug(slug);
		if (role?.roleType !== 'global') {
			throw new BadRequestError(`Role ${slug} does not exist`);
		}
		if (!this.roleService.isRoleLicensed(slug)) {
			throw new ForbiddenError(`The role "${slug}" is not available in your current license.`);
		}

		const notAllowed = role.scopes
			.map((scope) => scope.slug)
			.filter((scope) => !allowedScopes.has(scope));
		if (notAllowed.length > 0) {
			throw new BadRequestError(
				`A service account cannot have the role "${slug}", because the role holds scopes that a service account cannot have: ${notAllowed.join(', ')}. Remove them from the role, or use another role.`,
			);
		}
		return role;
	}
}

function toResponse(account: ServiceAccount, clientId: string | null): ServiceAccountResponse {
	const { createdBy } = account.details;
	return {
		id: account.id,
		name: account.details.name,
		description: account.details.description,
		role: account.role.slug,
		clientId,
		createdAt: account.createdAt.toISOString(),
		createdBy: createdBy ? toCreator(createdBy) : null,
	};
}

/** People create these accounts. Any other kind of account shows by its ID only. */
function toCreator(user: User): ServiceAccountCreator {
	if (!(user instanceof Person)) {
		return { id: user.id, firstName: null, lastName: null, email: null };
	}
	return {
		id: user.id,
		firstName: user.firstName ?? null,
		lastName: user.lastName ?? null,
		email: user.email ?? null,
	};
}
