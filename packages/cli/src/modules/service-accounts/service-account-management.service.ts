import type {
	CreateServiceAccountDto,
	ServiceAccountCreator,
	ServiceAccountListResponse,
	ServiceAccountResponse,
	UpdateServiceAccountDto,
} from '@n8n/api-types';
import { EventService, loginOf, RoleService } from '@n8n/backend-services';
import {
	GLOBAL_MEMBER_ROLE,
	type OperationContext,
	Person,
	ProjectRelationRepository,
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

import { OAuthClientCredentialRepository } from '@/modules/oauth-server/database/repositories/oauth-client-credential.repository';
import { OAuthClientRepository } from '@/modules/oauth-server/database/repositories/oauth-client.repository';
import { OwnershipService } from '@/services/ownership.service';
import { ServiceAccountService } from '@/services/service-account.service';

const allowedScopes: ReadonlySet<string> = new Set(SERVICE_ACCOUNT_ALLOWED_SCOPES);

/**
 * Manages the standalone service accounts: create, read, update, disable,
 * enable and delete. The accounts of agents are not managed here: each action
 * answers 404 for them.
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
		private readonly serviceAccountService: ServiceAccountService,
		private readonly ownershipService: OwnershipService,
		private readonly credentialRepository: OAuthClientCredentialRepository,
		private readonly projectRelationRepository: ProjectRelationRepository,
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
			...loginOf(ctx),
		});

		return await this.get(serviceAccountId);
	}

	async list({
		skip,
		take,
		search,
	}: {
		skip: number;
		take: number;
		search?: string;
	}): Promise<ServiceAccountListResponse> {
		const [accounts, count] = await this.serviceAccountRepository.findStandaloneAccountsAndCount({
			skip,
			take,
			search: search || undefined,
		});
		const clientIds = await this.oauthClientRepository.findServiceAccountClientIds(
			accounts.map(({ id }) => id),
			{},
		);
		const [lastUsedAt, projects] = await Promise.all([
			this.credentialRepository.findLastUsedAtByClientIds([...clientIds.values()], {}),
			this.projectRelationRepository.findTeamProjectsByUserIds(accounts.map(({ id }) => id)),
		]);
		return {
			items: accounts.map((account) => {
				const clientId = clientIds.get(account.id) ?? null;
				return toResponse(
					account,
					clientId,
					clientId ? lastUsedAt.get(clientId) : undefined,
					projects.get(account.id) ?? [],
				);
			}),
			count,
		};
	}

	/** Throws `NotFoundError` for an unknown ID and for the account of an agent. */
	async get(id: string): Promise<ServiceAccountResponse> {
		const account = await this.findStandaloneOrFail(id);
		const clientIds = await this.oauthClientRepository.findServiceAccountClientIds([id], {});
		const clientId = clientIds.get(id) ?? null;
		const [lastUsedAt, projects] = await Promise.all([
			clientId
				? this.credentialRepository.findLastUsedAtByClientIds([clientId], {})
				: new Map<string, Date>(),
			this.projectRelationRepository.findTeamProjectsByUserIds([id]),
		]);
		return toResponse(
			account,
			clientId,
			clientId ? lastUsedAt.get(clientId) : undefined,
			projects.get(id) ?? [],
		);
	}

	/**
	 * Changes the name, the description or the role. Only the fields that differ
	 * are saved, and the audit event names them. A role change follows the same
	 * rules as the creation. An empty description removes it.
	 */
	async update(
		actor: User,
		id: string,
		{ name, description, role: roleSlug }: UpdateServiceAccountDto,
		ctx: OperationContext,
	): Promise<ServiceAccountResponse> {
		if (name === undefined && description === undefined && roleSlug === undefined) {
			throw new BadRequestError('Give a name, a description or a role to change');
		}

		const found = await this.findStandaloneOrFail(id);
		// Check a new role before the transaction, because the check reads other tables.
		const requestedRole =
			roleSlug !== undefined && roleSlug !== found.role.slug
				? await this.resolveRole(roleSlug)
				: undefined;

		// Read the account again with a lock, so that two updates at the same time run one
		// after the other, and each event names the values that its own write replaced.
		const result = await this.transactionRunner.run(ctx, async (txCtx) => {
			const account = await this.serviceAccountRepository.findStandaloneAccountByIdForUpdate(
				id,
				txCtx,
			);
			// Another request deleted the account after the first lookup.
			if (!account) return null;

			const changes: { name?: string; description?: string | null; role?: Role } = {};
			if (name !== undefined && name !== account.details.name) changes.name = name;
			if (description !== undefined && (description || null) !== account.details.description) {
				changes.description = description || null;
			}
			if (roleSlug !== undefined && roleSlug !== account.role.slug) {
				changes.role = requestedRole ?? (await this.resolveRole(roleSlug));
			}

			const changedFields = (['name', 'description', 'role'] as const).filter(
				(field) => changes[field] !== undefined,
			);
			if (changedFields.length > 0) {
				await this.serviceAccountRepository.update(id, changes, txCtx);
				if (changes.name !== undefined) {
					await this.oauthClientRepository.renameServiceAccountClient(id, changes.name, txCtx);
				}
			}
			return { previous: account, changes, changedFields };
		});
		if (!result) throw new NotFoundError('Service account not found');

		const { previous, changes, changedFields } = result;
		// The execution checks read the role and the name of a project owner from this cache.
		if (changes.role || changes.name !== undefined) {
			await this.ownershipService.invalidateProjectOwnerCacheByUserId(id);
		}
		if (changedFields.length > 0) {
			this.eventService.emit('service-account-updated', {
				user: actor,
				serviceAccountId: id,
				serviceAccountName: changes.name ?? previous.details.name,
				changedFields,
				...(changes.name !== undefined && { previousName: previous.details.name }),
				...(changes.role && { previousRole: previous.role.slug, role: changes.role.slug }),
				...loginOf(ctx),
			});
		}

		return await this.get(id);
	}

	/** Stops the account at once. Its tokens stop in IAM-1614. */
	async disable(actor: User, id: string, ctx: OperationContext): Promise<ServiceAccountResponse> {
		return await this.setDisabled(actor, id, true, ctx);
	}

	async enable(actor: User, id: string, ctx: OperationContext): Promise<ServiceAccountResponse> {
		return await this.setDisabled(actor, id, false, ctx);
	}

	/**
	 * Deletes the account with everything that belongs to it: its personal
	 * project and the work in it, its project memberships, its client and its
	 * credentials. The audit event is sent after the account is gone.
	 */
	async delete(actor: User, id: string, ctx: OperationContext): Promise<void> {
		const account = await this.findStandaloneOrFail(id);

		// A standalone account has nothing that acts as it, so there is nothing else to remove.
		const deleted = await this.serviceAccountService.remove(id, actor, undefined, ctx, {
			cleanUp: async () => {},
			deleteInTransaction: async () => {},
		});
		// Another request deleted it first. That request sends the audit event.
		if (!deleted) throw new NotFoundError('Service account not found');

		this.eventService.emit('service-account-deleted', {
			user: actor,
			serviceAccountId: id,
			serviceAccountName: account.details.name,
			...loginOf(ctx),
		});
	}

	/**
	 * Disabling a disabled account, or enabling an enabled one, changes nothing
	 * and sends no event. Only the request whose write changes the state sends
	 * it, so two requests at once send one event. A deleted account gives 404.
	 */
	private async setDisabled(
		actor: User,
		id: string,
		disabled: boolean,
		ctx: OperationContext,
	): Promise<ServiceAccountResponse> {
		const account = await this.findStandaloneOrFail(id);

		if (
			account.disabled !== disabled &&
			(await this.serviceAccountRepository.setDisabled(id, disabled, ctx))
		) {
			this.eventService.emit(disabled ? 'service-account-disabled' : 'service-account-enabled', {
				user: actor,
				serviceAccountId: id,
				serviceAccountName: account.details.name,
				...loginOf(ctx),
			});
		}

		return await this.get(id);
	}

	/** Throws `NotFoundError` for an unknown ID and for the account of an agent. */
	async findStandaloneOrFail(id: string): Promise<ServiceAccount> {
		// Account IDs are UUIDs. Postgres rejects another value in the query, so answer it here.
		const account = isUuid(id)
			? await this.serviceAccountRepository.findStandaloneAccountById(id)
			: null;
		if (!account) throw new NotFoundError('Service account not found');
		return account;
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

function toResponse(
	account: ServiceAccount,
	clientId: string | null,
	lastUsedAt: Date | undefined,
	projects: { id: string; name: string }[],
): ServiceAccountResponse {
	const { createdBy } = account.details;
	return {
		id: account.id,
		name: account.details.name,
		description: account.details.description,
		role: account.role.slug,
		clientId,
		disabled: account.disabled,
		lastUsedAt: lastUsedAt?.toISOString() ?? null,
		projects,
		createdAt: account.createdAt.toISOString(),
		createdBy: createdBy ? toCreator(createdBy) : null,
	};
}

/** People create these accounts. Any other kind of account shows by its ID only. */
export function toCreator(user: User): ServiceAccountCreator {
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
