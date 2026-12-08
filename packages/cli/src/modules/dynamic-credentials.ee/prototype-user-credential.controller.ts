import { CredentialsRepository, PersonRepository, type AuthenticatedRequest } from '@n8n/db';
import { GlobalScope, Param, Post, RestController } from '@n8n/decorators';
import { BadRequestError, NotFoundError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type { Response } from 'express';
import { Cipher } from 'n8n-core';

import { SYSTEM_RESOLVER_ID } from './constants';
import { DynamicCredentialUserEntryStorage } from './credential-resolvers/storage/dynamic-credential-user-entry-storage';

/**
 * Prototype only, behind `N8N_ENV_FEAT_SSO_TRUSTED_SOURCE`: stores a user's own value of an
 * end-user credential through the system resolver, so a script can set up a resolvable
 * credential without an OAuth callback. `userEmail` targets another user; the default is the
 * caller.
 */
@RestController('/prototype/dynamic-credentials')
export class PrototypeUserCredentialController {
	constructor(
		private readonly credentials: CredentialsRepository,
		private readonly people: PersonRepository,
		private readonly storage: DynamicCredentialUserEntryStorage,
		private readonly cipher: Cipher,
	) {}

	@Post('/:credentialId')
	@GlobalScope('credential:update')
	async store(
		req: AuthenticatedRequest,
		_res: Response,
		@Param('credentialId') credentialId: string,
	) {
		const body: unknown = req.body;
		if (!isRecord(body) || !isRecord(body.data)) {
			throw new BadRequestError('Expected a body of the form { data: {...}, userEmail?: string }');
		}
		const credential = await this.credentials.findOneBy({ id: credentialId });
		if (!credential?.isResolvable) throw new NotFoundError('Resolvable credential not found');

		let userId = req.user.id;
		if (typeof body.userEmail === 'string') {
			const person = await this.people.findByEmail(body.userEmail.toLowerCase());
			if (!person) throw new NotFoundError(`No user with email ${body.userEmail}`);
			userId = person.id;
		}

		// Same shape and key as `N8NCredentialResolver.setSecret`: the n8n user id is the key.
		await this.storage.setCredentialData(
			credential.id,
			userId,
			SYSTEM_RESOLVER_ID,
			await this.cipher.encryptV2(body.data),
			{},
		);
		return { credentialId: credential.id, userId, resolverId: SYSTEM_RESOLVER_ID };
	}
}
