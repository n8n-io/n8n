import {
	type SerializedCredential,
	type SerializedCredentialData,
	serializedCredentialSchema,
} from '@n8n/api-types';
import type { CredentialsEntity } from '@n8n/db';
import { Service } from '@n8n/di';

import { definePackageSerializationPayload } from '../package-serialization.types';

type CredentialPackageKeyHandling = {
	id: 'copy';
	createdAt: 'exclude';
	updatedAt: 'exclude';
	name: 'copy';
	description: 'copy';
	data: 'transform';
	type: 'copy';
	shared: 'exclude';
	isManaged: 'exclude';
	isGlobal: 'exclude';
	isResolvable: 'exclude';
	resolvableAllowFallback: 'exclude';
	resolverId: 'exclude';
	usageScope: 'exclude';
	pendingAuthorizationExpiresAt: 'exclude';
};

const serializePayload = definePackageSerializationPayload<
	CredentialsEntity,
	SerializedCredential,
	CredentialPackageKeyHandling
>();

@Service()
export class CredentialSerializer {
	serialize(
		credential: CredentialsEntity,
		{
			data,
			omittedFields,
			dataIsComplete,
		}: {
			data?: SerializedCredentialData;
			/** Names of the fields that stay on the source. The data is complete when it is empty. */
			omittedFields?: string[];
			/** Only for `expression-values-only`, which writes no `omittedFields`. */
			dataIsComplete?: boolean;
		} = {},
	): SerializedCredential {
		return serializedCredentialSchema.parse(
			serializePayload({
				id: credential.id,
				name: credential.name,
				type: credential.type,
				// An empty description exports as `null`.
				description: credential.description ?? null,
				...(data !== undefined ? { data } : {}),
				...(omittedFields?.length ? { omittedFields } : {}),
				...(data !== undefined && omittedFields !== undefined
					? { dataIsComplete: omittedFields.length === 0 }
					: dataIsComplete !== undefined
						? { dataIsComplete }
						: {}),
			}),
		);
	}
}
