import type { CredentialSharingRole } from '@n8n/permissions';
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from '@n8n/typeorm';

import type { DeletedCredential } from './deleted-credential';
import type { Project } from './project';

/** A copy of a `shared_credentials` row of a deleted credential. */
@Entity({ name: 'deleted_credential_sharing' })
export class DeletedCredentialSharing {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	credentialId: string;

	@Index()
	@PrimaryColumn({ type: 'varchar', length: 36 })
	projectId: string;

	@Column({ type: 'varchar', length: 128 })
	role: CredentialSharingRole;

	@ManyToOne('DeletedCredential', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'credentialId', referencedColumnName: 'credentialId' })
	deletedCredential?: DeletedCredential;

	@ManyToOne('Project', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'projectId' })
	project?: Project;
}
