import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from '@n8n/typeorm';

import { AppIdentityProvider } from './identity-providers/app-identity-provider.entity';

/** The access policy of an app that signs visitors in with an identity provider. */
export type AppAccessPolicy = {
	allowedEmailDomains: string[];
	/** Previews sign the editor in with n8n instead of the provider. */
	previewWithN8n: boolean;
};

@Entity({ name: 'app' })
@Index(['namespace'], { unique: true })
export class App extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Column({ type: 'varchar', length: 128 })
	name: string;

	@Column({ type: 'varchar', length: 128 })
	namespace: string;

	/** NULL means visitors sign in with n8n. */
	@Index()
	@Column({ type: 'uuid', nullable: true })
	identityProviderId: string | null;

	/** Loaded with every app, because sign-in needs it on each request. */
	@ManyToOne(() => AppIdentityProvider, { eager: true, onDelete: 'RESTRICT' })
	@JoinColumn({ name: 'identityProviderId' })
	identityProvider: AppIdentityProvider | null;

	/** Set when the app uses an identity provider. */
	@JsonColumn({ nullable: true })
	auth: AppAccessPolicy | null;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	draftVersionId: string | null;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	publishedVersionId: string | null;
}
