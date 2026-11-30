import type { AppVisibility } from '@n8n/api-types';
import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** The OIDC sign-in setting as stored. The client secret is encrypted. */
export type StoredAppOidcAuth = {
	provider: 'oidc';
	issuer: string;
	clientId: string;
	clientSecretEncrypted?: string;
	displayName?: string;
	allowedEmailDomains: string[];
	/** Absent in rows saved before the option existed, which means `true`. */
	previewWithN8n?: boolean;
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

	@Column({ type: 'varchar', length: 16, default: 'project' })
	visibility: AppVisibility;

	/** NULL means visitors sign in with n8n. */
	@JsonColumn({ nullable: true })
	auth: StoredAppOidcAuth | null;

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
