import { Column, Entity, PrimaryColumn } from '@n8n/typeorm';

import { DateTimeColumn } from './abstract-entity';

/**
 * A credential that was deleted, kept so that execution redaction can still tell who
 * could use it. The sharing rows are in {@link DeletedCredentialSharing}.
 */
@Entity({ name: 'deleted_credential' })
export class DeletedCredential {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	credentialId: string;

	@Column({ type: 'boolean', default: false })
	isGlobal: boolean;

	@DateTimeColumn()
	deletedAt: Date;
}
