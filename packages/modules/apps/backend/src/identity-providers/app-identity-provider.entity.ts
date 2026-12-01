import type { AppIdentityProviderType } from '@n8n/api-types';
import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** The OIDC connection as stored. The client secret is encrypted. */
export type AppOidcConfig = {
	issuer: string;
	clientId: string;
	clientSecretEncrypted?: string;
};

/** An identity provider that an admin sets up once. Apps reuse it for sign-in. */
@Entity({ name: 'app_identity_provider' })
@Index(['name'], { unique: true })
export class AppIdentityProvider extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Column({ type: 'varchar', length: 64 })
	name: string;

	@Column({ type: 'varchar', length: 32 })
	type: AppIdentityProviderType;

	@JsonColumn()
	config: AppOidcConfig;
}
