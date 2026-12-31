import type { User } from '@n8n/db';
import { Service } from '@n8n/di';

import { CredentialsHelper } from '@/credentials-helper';
import { CredentialsService } from '@/credentials/credentials.service';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';
import { SharedPersonalCredentialsFlagGate } from '@/services/shared-personal-credentials-flag-gate';

import { decryptAgentCredential } from '../utils/decrypt-agent-credential';

/**
 * Resolves a credential through the agent's project rather than a signed-in
 * user, because the routes that need it run without one.
 *
 * Shared so that a setup step and the check that gates it cannot disagree about
 * which credentials a project may read. They did: a globally shared credential
 * that setup accepted was reported as missing by the check.
 *
 * `ChatIntegrationService.decryptCredentialForProject` still resolves the same
 * way for the running channel and has not been moved here, so this is not yet
 * the only copy. Both decrypt through `decryptAgentCredential`, so they agree on
 * the values too.
 */
@Service()
export class AgentCredentialLookupService {
	constructor(
		private readonly credentialsService: CredentialsService,
		private readonly credentialsHelper: CredentialsHelper,
		private readonly sharedPersonalCredentialsFlagGate: SharedPersonalCredentialsFlagGate,
	) {}

	/**
	 * Returns the decrypted credential, or null when the user may not use it in
	 * this project, or it is not of the expected type.
	 *
	 * The filter is the one connecting a channel uses, so a route that reads a
	 * credential and the route that connects it agree on who may name it.
	 */
	async decryptForUser(user: User, projectId: string, credentialId: string, expectedType: string) {
		const usable = await this.credentialsService.getCredentialsAUserCanUseInAWorkflow(user, {
			projectId,
			excludeResolvable: true,
			// The personal route stays closed while the feature flag is off.
			...((await this.sharedPersonalCredentialsFlagGate.isEnabled())
				? {}
				: { excludePersonalRoute: true }),
		});
		const credential = usable.find((item) => item.id === credentialId);
		if (!credential || credential.type !== expectedType) return null;
		// Resolved as a workflow node's credential is, so a field holding an
		// expression (e.g. an external secret) reaches the provider as its value.
		return await decryptAgentCredential(
			this.credentialsHelper,
			credential,
			{ projectId, userId: user.id },
			{ kind: 'user', user },
		);
	}

	/**
	 * Returns the decrypted credential, or null when it is not visible to the
	 * project or is not of the expected type.
	 *
	 * No user is consulted, so this is only for a route that has none and is
	 * authorised another way. Anything reached by a signed-in caller should use
	 * `decryptForUser`. When `actingUserId` is set (for example, the publisher),
	 * their personal route is checked only after project and global credentials miss.
	 */
	async decryptForProject(
		projectId: string,
		credentialId: string,
		expectedType: string,
		actor: PolicyActor = { kind: 'system', reason: 'integration' },
		actingUserId?: string,
	) {
		const projectCredentials =
			await this.credentialsService.findAllCredentialIdsForProject(projectId);
		// Global credentials are only consulted on a miss: the query reads every
		// global credential, data column included.
		const carried =
			projectCredentials.find((item) => item.id === credentialId) ??
			(await this.credentialsService.findAllGlobalCredentialIds(true)).find(
				(item) => item.id === credentialId,
			);
		const credential =
			carried ??
			(actingUserId
				? (
						await this.credentialsService.findPersonalRouteCredentials(actingUserId, projectId, [
							credentialId,
						])
					)[0]
				: undefined);

		if (!credential || credential.type !== expectedType) return null;
		// Resolved as a workflow node's credential is, so a field holding an
		// expression (e.g. an external secret) reaches the provider as its value.
		return await decryptAgentCredential(
			this.credentialsHelper,
			credential,
			{ projectId, userId: actor.kind === 'user' ? actor.user.id : undefined },
			actor,
		);
	}
}
