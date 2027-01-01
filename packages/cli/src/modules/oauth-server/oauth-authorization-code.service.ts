import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { Time } from '@n8n/constants';
import type { OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';
import { randomBytes } from 'node:crypto';

import type { AuthorizationCode } from './database/entities/oauth-authorization-code.entity';
import { AuthorizationCodeRepository } from './database/repositories/oauth-authorization-code.repository';
import type { ResourceFilter } from './database/resource-filter';
import { oauthFlowContext } from './oauth-flow-context';

/**
 * Handles the OAuth 2.1 authorization code lifecycle for the shared OAuth server.
 * Generates, validates, and consumes authorization codes with PKCE support
 */
@Service()
export class OAuthAuthorizationCodeService {
	private readonly AUTHORIZATION_CODE_EXPIRY_MS = 10 * Time.minutes.toMilliseconds;

	constructor(private readonly authorizationCodeRepository: AuthorizationCodeRepository) {}

	/**
	 * Generate and save authorization code
	 * Returns the generated code string
	 */
	async createAuthorizationCode(
		clientId: string,
		userId: string,
		redirectUri: string,
		codeChallenge: string,
		state: string | null,
		resource?: string,
		scopes: string[] = [],
		ctx: OperationContext = {},
	): Promise<string> {
		const code = randomBytes(32).toString('hex');

		await this.authorizationCodeRepository.insertCode(
			{
				code,
				clientId,
				userId,
				redirectUri,
				codeChallenge,
				codeChallengeMethod: 'S256',
				state,
				resource: resource ?? null,
				scope: scopes,
				expiresAt: Date.now() + this.AUTHORIZATION_CODE_EXPIRY_MS,
				used: false,
			},
			ctx,
		);

		return code;
	}

	/**
	 * Find and validate authorization code (without consuming)
	 * Returns the auth record if valid, throws if invalid/expired
	 */
	async findAndValidateAuthorizationCode(
		authorizationCode: string,
		clientId: string,
	): Promise<AuthorizationCode> {
		const authRecord = await this.authorizationCodeRepository.findByCodeAndClient(
			authorizationCode,
			clientId,
			{},
		);

		if (!authRecord) {
			throw new InvalidGrantError('Invalid authorization code');
		}

		if (authRecord.expiresAt < Date.now()) {
			await this.authorizationCodeRepository.removeCode(authRecord, {});
			throw new InvalidGrantError('Authorization code expired');
		}

		return authRecord;
	}

	/**
	 * Finds a non-expired, unused authorization code for validation.
	 *
	 * @see markAuthorizationCodeAsUsed For consuming the code atomically once validated.
	 */
	async findAuthorizationCode(
		code: string,
		clientId: string,
		redirectUri?: string,
	): Promise<AuthorizationCode | null> {
		const authCode = await this.authorizationCodeRepository.findUnusedByCodeAndClient(
			code,
			clientId,
			{},
		);

		if (!authCode) return null;
		const context = oauthFlowContext.getStore();
		if (context) context.approvedResource = authCode.resource;
		if (authCode.expiresAt < Date.now()) {
			await this.authorizationCodeRepository.removeCode(authCode, {});
			return null;
		}
		if (redirectUri && authCode.redirectUri !== redirectUri) return null;

		return authCode;
	}

	/**
	 * Validate and consume authorization code
	 * Returns the auth record if valid, throws if invalid/expired/used
	 * @deprecated Use findAuthorizationCode + markAuthorizationCodeAsUsed instead
	 */
	async validateAndConsumeAuthorizationCode(
		authorizationCode: string,
		clientId: string,
		redirectUri?: string,
	): Promise<AuthorizationCode> {
		const authRecord = await this.findAndValidateAuthorizationCode(authorizationCode, clientId);

		if (redirectUri && authRecord.redirectUri !== redirectUri) {
			throw new Error('Redirect URI mismatch');
		}

		if (!(await this.authorizationCodeRepository.markAsUsed(authorizationCode, {}))) {
			throw new InvalidGrantError('Authorization code already used');
		}

		authRecord.used = true;
		return authRecord;
	}

	// Single `UPDATE ... WHERE used = false` (no read-then-write) so that concurrent token
	// exchanges with the same code can't both succeed — one wins, the other gets invalid_grant.
	async markAuthorizationCodeAsUsed(
		authorizationCode: string,
		ctx: OperationContext = {},
	): Promise<void> {
		if (!(await this.authorizationCodeRepository.consumeCode(authorizationCode, ctx))) {
			throw new InvalidGrantError('Authorization code already used');
		}
	}

	/** Deletes the authorization codes a user holds for a client, for all resources or those in `filter`. */
	async deleteForGrant(clientId: string, userId: string, filter?: ResourceFilter): Promise<void> {
		await this.authorizationCodeRepository.deleteByClientAndUser(clientId, userId, {}, filter);
	}

	// Routed through findAuthorizationCode (filters `used: false`) so a consumed code's PKCE
	// challenge is never returned — preventing replay-probe oracles against used codes.
	async getCodeChallenge(authorizationCode: string, clientId: string): Promise<string> {
		const authRecord = await this.findAuthorizationCode(authorizationCode, clientId);
		if (!authRecord) {
			throw new InvalidGrantError('Invalid authorization code');
		}
		return authRecord.codeChallenge;
	}
}
