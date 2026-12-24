import { DateTimeColumn, User, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from '@n8n/typeorm';

import { OAuthClient } from './oauth-client.entity';

/** The only type for now. A key-based type fits later without a schema change. */
export type OAuthClientCredentialType = 'client_secret';

/**
 * A credential with which a client proves its identity at the token endpoint.
 * A client can have several active credentials.
 */
@Entity('oauth_client_credential')
export class OAuthClientCredential extends WithTimestamps {
	/** UUIDv7. */
	@PrimaryColumn({ type: 'uuid' })
	id: string;

	@ManyToOne(
		() => OAuthClient,
		(client) => client.credentials,
		{ onDelete: 'CASCADE' },
	)
	@JoinColumn({ name: 'clientId' })
	client: OAuthClient;

	@Index()
	@Column({ type: 'varchar' })
	clientId: string;

	@Column({ type: 'varchar', length: 128 })
	name: string;

	@Column({ type: 'varchar', length: 32 })
	type: OAuthClientCredentialType;

	/**
	 * What the server checks a presented credential against. For `client_secret`,
	 * the hex SHA-256 hash of the secret. The server never needs the secret
	 * itself, so it does not store it.
	 */
	@Column({ type: 'text' })
	verifier: string;

	/** Null when the credential does not expire. */
	@DateTimeColumn({ nullable: true })
	expiresAt: Date | null;

	/** Null when n8n created the credential, or when the user was deleted. */
	@ManyToOne(() => User, { onDelete: 'SET NULL' })
	@JoinColumn({ name: 'createdById' })
	createdBy: User | null;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;

	@DateTimeColumn({ nullable: true })
	lastUsedAt: Date | null;

	/**
	 * When an admin revoked the credential. Null means it is not revoked. A
	 * revoked credential cannot log in, but stays for audit. Revocation is final.
	 */
	@DateTimeColumn({ nullable: true })
	revokedAt: Date | null;

	/** Null when the credential is not revoked, when n8n revoked it, or when the user was deleted. */
	@ManyToOne(() => User, { onDelete: 'SET NULL' })
	@JoinColumn({ name: 'revokedById' })
	revokedBy: User | null;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	revokedById: string | null;
}
