import { Logger } from '@n8n/backend-common';
import {
	AuthIdentity,
	AuthIdentityRepository,
	GLOBAL_MEMBER_ROLE,
	isPerson,
	isValidEmail,
	type Person,
	PersonRepository,
	UserRepository,
} from '@n8n/db';
import { Service } from '@n8n/di';
import type { Result, SsoLoginSettings } from '@n8n/inbound-auth';
import { GLOBAL_OWNER_ROLE_SLUG } from '@n8n/permissions';

import { buildOidcClaimsContext } from '@/modules/provisioning.ee/claims-context.builder';
import { SsoAccessDeniedError } from '@/modules/provisioning.ee/errors/sso-access-denied.error';
import { ProvisioningService } from '@/modules/provisioning.ee/provisioning.service.ee';
import { isOidcCurrentAuthenticationMethod } from '@/sso.ee/sso-helpers';

import type {
	SsoLoginCaller,
	SsoLoginIdentityProvider,
	SsoLoginMatch,
} from './sso-login-identity.proxy';

/**
 * The OIDC login rules, applied to a caller who presents an access token instead of signing in.
 * Mirrors `OidcService.loginUser`: the `oidc` auth identity for `sub`, then the email, else a new
 * member, with the SSO role provisioning applied. Only the SSO OIDC module loads this file, so the
 * identity layer never imports the provisioning module.
 */
@Service()
export class OidcLoginIdentityProvider implements SsoLoginIdentityProvider {
	constructor(
		private readonly logger: Logger,
		private readonly authIdentityRepository: AuthIdentityRepository,
		private readonly personRepository: PersonRepository,
		private readonly userRepository: UserRepository,
		private readonly provisioningService: ProvisioningService,
	) {}

	async resolveUser(
		caller: SsoLoginCaller,
		login: SsoLoginSettings,
	): Promise<Result<SsoLoginMatch>> {
		// A switched-off SSO login does not create or link users through a token either.
		if (!login.enabled || !isOidcCurrentAuthenticationMethod()) {
			return { ok: false, reason: 'provision-refused', detail: 'the SSO login is disabled' };
		}

		const claims = { ...caller.claims };
		try {
			const provisioningConfig = await this.provisioningService.getConfig();
			await this.provisioningService.assertSsoLoginAllowed(
				buildOidcClaimsContext(claims, {}),
				claims[provisioningConfig.scopesInstanceRoleClaimName],
			);
		} catch (error) {
			if (error instanceof SsoAccessDeniedError) return { ok: false, reason: 'no-role' };
			throw error;
		}

		const identity = await this.authIdentityRepository.findByProviderIdWithUser(
			caller.subject,
			'oidc',
		);
		if (identity) {
			if (!isPerson(identity.user)) return { ok: false, reason: 'link-refused' };
			await this.applyProvisioning(identity.user, claims);
			return { ok: true, value: { user: identity.user, outcome: 'existing' } };
		}

		const email = caller.email;
		if (email === undefined || !isValidEmail(email)) {
			return { ok: false, reason: 'provision-refused', detail: 'no usable email claim' };
		}

		const person = await this.personRepository.findByEmailWithAuthIdentities(email);
		if (person) {
			// Same rule as the login: an explicit `false` always refuses, an absent claim refuses
			// only when the SSO settings require a verified email.
			if (
				caller.emailVerified === false ||
				(login.emailVerifiedRequired && caller.emailVerified !== true)
			) {
				return { ok: false, reason: 'link-refused', detail: 'email not verified' };
			}
			// A token must not take over the owner account by email; the browser login can.
			if (person.role.slug === GLOBAL_OWNER_ROLE_SLUG) {
				return { ok: false, reason: 'link-refused' };
			}
			await this.authIdentityRepository.save(
				this.authIdentityRepository.create({
					providerId: caller.subject,
					providerType: 'oidc',
					userId: person.id,
				}),
			);
			await this.applyProvisioning(person, claims);
			return { ok: true, value: { user: person, outcome: 'linked' } };
		}

		const givenName = claims.given_name;
		const familyName = claims.family_name;
		const user = await this.userRepository.manager.transaction(async (trx) => {
			const { user: created } = await this.personRepository.createPersonWithProject(
				{
					firstName: typeof givenName === 'string' ? givenName : undefined,
					lastName: typeof familyName === 'string' ? familyName : undefined,
					email,
					authIdentities: [],
					role: GLOBAL_MEMBER_ROLE,
					password: 'no password set',
				},
				trx,
			);
			await trx.save(
				trx.create(AuthIdentity, {
					providerId: caller.subject,
					providerType: 'oidc',
					userId: created.id,
				}),
			);
			return created;
		});
		this.logger.debug('Created a user for an SSO caller with an access token', {
			userId: user.id,
		});
		await this.applyProvisioning(user, claims);
		const reloaded = await this.userRepository.findByIdWithRole(user.id);
		return { ok: true, value: { user: reloaded ?? user, outcome: 'provisioned' } };
	}

	/** The same role provisioning as `OidcService.applySsoProvisioning`, with no userinfo call. */
	private async applyProvisioning(person: Person, claims: Record<string, unknown>) {
		if (await this.provisioningService.isExpressionMappingEnabled()) {
			await this.provisioningService.provisionExpressionMappedRolesForUser(
				person,
				buildOidcClaimsContext(claims, {}),
			);
			return;
		}
		const config = await this.provisioningService.getConfig();
		await this.provisioningService.provisionInstanceRoleForUser(
			person,
			claims[config.scopesInstanceRoleClaimName],
		);
		const projectRoleMapping = claims[config.scopesProjectsRolesClaimName];
		if (projectRoleMapping) {
			await this.provisioningService.provisionProjectRolesForUser(person.id, projectRoleMapping);
		}
	}
}
