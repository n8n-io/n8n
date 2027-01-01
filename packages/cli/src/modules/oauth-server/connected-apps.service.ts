import type {
	ConnectedApp,
	ListConnectedAppsQueryDto,
	ListConnectedAppsResponseDto,
} from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { ProtectedResourceRegistry } from '@n8n/backend-services/auth';
import { PUBLIC_API_RESOURCE_ID } from '@n8n/constants';
import { accountSummary, isPerson, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';
import { hasGlobalScope } from '@n8n/permissions';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { UserManagementMailer } from '@/user-management/email';

import type { UserConsent } from './database/entities/oauth-user-consent.entity';
import { RefreshTokenRepository } from './database/repositories/oauth-refresh-token.repository';
import { UserConsentRepository } from './database/repositories/oauth-user-consent.repository';
import { OAuthServerService } from './oauth-server.service';

const sessionKey = ({ clientId, userId }: { clientId: string; userId: string }) =>
	`${userId}:${clientId}`;

/**
 * The apps that users connected to the public API through OAuth, for example the n8n CLI.
 * An app gets the same kind of access as an API key, so `apiKey:manage` covers the apps of
 * other users. MCP clients have their own list, see `OAuthServerService.getAllClients`.
 */
@Service()
export class ConnectedAppsService {
	constructor(
		private readonly userConsentRepository: UserConsentRepository,
		private readonly refreshTokenRepository: RefreshTokenRepository,
		private readonly resourceRegistry: ProtectedResourceRegistry,
		private readonly oauthServerService: OAuthServerService,
		private readonly mailer: UserManagementMailer,
		private readonly logger: Logger,
	) {}

	async list(
		user: User,
		{ ownership = 'mine', name, skip, take }: ListConnectedAppsQueryDto,
	): Promise<ListConnectedAppsResponseDto> {
		const canSeeAll = hasGlobalScope(user, 'apiKey:manage');
		const listAll = ownership === 'all';
		if (listAll && !canSeeAll) {
			throw new ForbiddenError('You are not allowed to list the connected apps of other users');
		}

		const [{ rows, total }, mine, all] = await Promise.all([
			this.userConsentRepository.findConnectedClients({
				isPublicApi: true,
				userId: listAll ? undefined : user.id,
				withOwner: listAll,
				name,
				now: Date.now(),
				skip,
				take,
			}),
			this.userConsentRepository.countConnectedConsents({ isPublicApi: true, userId: user.id }),
			canSeeAll
				? this.userConsentRepository.countConnectedConsents({ isPublicApi: true })
				: undefined,
		]);
		const sessions = await this.findSessions(rows);

		return {
			items: rows.map(
				(consent): ConnectedApp => ({
					clientId: consent.clientId,
					name: consent.client.name,
					// bigint columns come back as strings on Postgres
					grantedAt: Number(consent.grantedAt),
					lastUsedAt: consent.lastUsedAt?.toISOString() ?? null,
					scopes: consent.scope,
					status: sessions.has(sessionKey(consent)) ? 'active' : 'signed-out',
					...(listAll && { owner: this.ownerOf(consent.user) }),
				}),
			),
			count: total,
			totals: { mine, ...(all !== undefined && { all }) },
		};
	}

	/** Ends the access of one app to the public API. Its MCP connection, if it has one, stays. */
	async revoke(caller: User, clientId: string, userId = caller.id): Promise<void> {
		if (userId !== caller.id && !hasGlobalScope(caller, 'apiKey:manage')) {
			throw new ForbiddenError('You are not allowed to revoke the connected apps of other users');
		}

		const grant = { clientId, userId, isPublicApi: true };
		if (!(await this.userConsentRepository.findGrant(grant, {}))) {
			throw new NotFoundError('Connected app not found');
		}
		const { clientName, owner } = await this.oauthServerService.revokeGrant(grant);

		// Only a person has an email to send to.
		if (userId === caller.id || !isPerson(owner)) return;
		this.mailer
			.notifyConnectedAppRevoked({ appName: clientName, owner, revoker: caller })
			.catch((error: unknown) => {
				this.logger.error('Failed to send connected app revocation email', {
					clientId,
					ownerId: userId,
					error: ensureError(error).message,
				});
			});
	}

	/** An app keeps its session while it holds a refresh token that it can still use. */
	private async findSessions(consents: UserConsent[]): Promise<Set<string>> {
		const resource = this.resourceRegistry.getById(PUBLIC_API_RESOURCE_ID)?.getResourceUrl();
		if (!resource) return new Set();
		const tokens = await this.refreshTokenRepository.findCurrentForResource(
			consents.map(({ clientId }) => clientId),
			resource,
			Date.now(),
			{},
		);
		return new Set(tokens.map(sessionKey));
	}

	private ownerOf(user: User): NonNullable<ConnectedApp['owner']> {
		const { id, email, firstName, lastName } = accountSummary(user);
		return { id, firstName, lastName, email: email ?? '' };
	}
}
