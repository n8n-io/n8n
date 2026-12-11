import { Column, Entity, PrimaryColumn } from '@n8n/typeorm';

import { WithTimestamps } from './abstract-entity';

/** The only type for now. A key-based type fits later without a schema change. */
export type ServiceAccountClientCredentialType = 'client_secret';

/**
 * The client credentials that n8n itself presents as a service account when it
 * logs in at a trusted source, for example for an agent. A service account has
 * at most one entry at each trusted source.
 *
 * This is the client side. The clients that the OAuth server of n8n verifies
 * are in `oauth_clients`.
 */
@Entity({ name: 'service_account_client_credential' })
export class ServiceAccountClientCredential extends WithTimestamps {
	@PrimaryColumn('uuid')
	serviceAccountId: string;

	/** The trusted source at which n8n logs in. No relation: the entity belongs to a module. */
	@PrimaryColumn({ type: 'varchar', length: 36 })
	trustedSourceId: string;

	/** The client ID that n8n presents at the trusted source. */
	@Column({ type: 'varchar' })
	clientId: string;

	@Column({ type: 'varchar', length: 32 })
	type: ServiceAccountClientCredentialType;

	/** Cipher.encryptV2() of the secret. n8n must present it, so it is not hashed. */
	@Column({ type: 'text' })
	secret: string;
}
