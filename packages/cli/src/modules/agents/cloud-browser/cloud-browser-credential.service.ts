import { Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { UserRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import type { CreateCredentialPayload } from '@n8n/mcp-browser';

import { CredentialTypes } from '@/credential-types';
import { getCredentialEventFlags } from '@/credentials/credential-event-flags';
import { CredentialsService } from '@/credentials/credentials.service';
import { CredentialsOverwrites } from '@/credentials-overwrites';

import { safeErrorDetails } from './cloud-browser-session-manager';

/** Saves the credentials that the cloud browser assembles from secrets it captured on pages. */
@Service()
export class CloudBrowserCredentialService {
	constructor(
		private readonly userRepository: UserRepository,
		private readonly credentialsService: CredentialsService,
		private readonly credentialsOverwrites: CredentialsOverwrites,
		private readonly credentialTypes: CredentialTypes,
		private readonly eventService: EventService,
		private readonly logger: Logger,
	) {}

	/**
	 * Saves the credential as the user, in the project. The user must be allowed to create
	 * credentials there. Emits `credentials-created`, as the credentials controller does, so the
	 * audit log records it.
	 */
	async create(
		userId: string,
		projectId: string,
		{ name, type, data: assembled }: Pick<CreateCredentialPayload, 'name' | 'type' | 'data'>,
	): Promise<{ credentialId: string }> {
		const user = await this.userRepository.findByIdWithRole(userId);
		if (!user) throw new UnexpectedError('The user of the cloud browser session was not found');
		const data = this.withJsonFieldsAsText(type, assembled);

		const credential = await this.credentialsService.createUnmanagedCredential(
			{ name, type, data, projectId },
			user,
		);
		// The credential is saved, so a failed lookup must not fail the tool: a retry would save it again.
		const project = await this.credentialsService
			.findCredentialOwningProject(credential.id)
			.catch((error: unknown) => {
				this.logger.warn('Failed to read the project of a cloud browser credential', {
					credentialId: credential.id,
					...safeErrorDetails(error),
				});
				return undefined;
			});
		this.eventService.emit('credentials-created', {
			user,
			credentialType: credential.type,
			credentialId: credential.id,
			credentialName: credential.name,
			credentialDescriptionLength: credential.description?.length ?? 0,
			publicApi: false,
			projectId: project?.id,
			projectType: project?.type,
			isDynamic: credential.isResolvable ?? false,
			...getCredentialEventFlags(this.credentialsOverwrites, credential.type, data),
		});
		return { credentialId: credential.id };
	}

	/**
	 * A field of type `json` keeps its value as JSON text. The browser agent can put a captured
	 * secret only into an object, so the object of such a field becomes JSON text here.
	 */
	private withJsonFieldsAsText(
		type: string,
		data: Record<string, unknown>,
	): Record<string, unknown> {
		const jsonFields = new Set(
			this.credentialTypes
				.getProperties(type)
				.filter((property) => property.type === 'json')
				.map((property) => property.name),
		);
		return Object.fromEntries(
			Object.entries(data).map(([field, value]) => [
				field,
				jsonFields.has(field) && typeof value === 'object' && value !== null
					? JSON.stringify(value)
					: value,
			]),
		);
	}
}
