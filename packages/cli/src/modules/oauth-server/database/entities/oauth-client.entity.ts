import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, OneToMany } from '@n8n/typeorm';

import type { AccessToken } from './oauth-access-token.entity';
import type { AuthorizationCode } from './oauth-authorization-code.entity';
import type { OAuthClientCredential } from './oauth-client-credential.entity';
import type { RefreshToken } from './oauth-refresh-token.entity';
import type { UserConsent } from './oauth-user-consent.entity';

@Entity('oauth_clients')
@Index('IDX_oauth_clients_service_account', ['serviceAccountId'], {
	unique: true,
	where: '"serviceAccountId" IS NOT NULL',
})
export class OAuthClient extends WithTimestamps {
	@Column({ type: 'varchar', primary: true })
	id: string;

	@Column({ type: String })
	name: string;

	@Column({ type: String, length: 255, nullable: true })
	displayName: string | null;

	/** Admin-supplied note shown in the connected client details. */
	@Column({ type: 'text', nullable: true })
	description: string | null;

	@JsonColumn()
	redirectUris: string[];

	@JsonColumn()
	grantTypes: string[];

	@Column({ type: String, default: 'none' })
	tokenEndpointAuthMethod: string;

	@Column({ type: Boolean, default: false })
	isFirstParty: boolean;

	@OneToMany('AuthorizationCode', 'client')
	authorizationCodes: AuthorizationCode[];

	@OneToMany('AccessToken', 'client')
	accessTokens: AccessToken[];

	@OneToMany('RefreshToken', 'client')
	refreshTokens: RefreshToken[];

	@OneToMany('UserConsent', 'client')
	userConsents: UserConsent[];

	@Column({ type: String, nullable: true })
	clientSecret: string | null;

	@Column({ type: 'int', nullable: true })
	clientSecretExpiresAt: number | null;

	/**
	 * The service account that owns the client. Null for a client that is not of
	 * a service account. A service account has at most one client at this server.
	 * An owned client has no `clientSecret`: the hashes of its credentials are in
	 * `credentials`.
	 */
	@Column({ type: 'uuid', nullable: true })
	serviceAccountId: string | null;

	@OneToMany('OAuthClientCredential', 'client')
	credentials: OAuthClientCredential[];
}
