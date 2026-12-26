import { bigintStringToNumber, User } from '@n8n/db';
import { Column, Entity, Index, JoinColumn, ManyToOne } from '@n8n/typeorm';

import { OAuthClient } from './oauth-client.entity';
import { OAuthClientCredential } from './oauth-client-credential.entity';

@Entity('oauth_access_tokens')
@Index('IDX_oauth_access_tokens_resource', ['resource'], {
	where: '"resource" IS NOT NULL',
})
@Index('IDX_oauth_access_tokens_credentialId', ['credentialId'], {
	where: '"credentialId" IS NOT NULL',
})
export class AccessToken {
	@Column({ type: 'varchar', primary: true })
	token: string;

	@ManyToOne(
		() => OAuthClient,
		(client) => client.accessTokens,
		{ onDelete: 'CASCADE' },
	)
	client: OAuthClient;

	@Index()
	@Column({ type: String })
	clientId: string;

	@ManyToOne(() => User, { onDelete: 'CASCADE' })
	user: User;

	@Index()
	@Column({ type: String })
	userId: string;

	/**
	 * RFC 8707 resource indicator the token was minted for. Null on rows created before this
	 * column existed.
	 */
	@Column({ type: 'varchar', nullable: true })
	resource: string | null;

	@ManyToOne(() => OAuthClientCredential, { onDelete: 'CASCADE', nullable: true })
	@JoinColumn({ name: 'credentialId' })
	credential: OAuthClientCredential | null;

	@Column({ type: 'uuid', nullable: true })
	credentialId: string | null;

	/** When the token expires, in milliseconds. `null` on a row that an older version wrote. */
	@Index()
	@Column({ type: 'bigint', nullable: true, transformer: bigintStringToNumber })
	expiresAt: number | null;
}
