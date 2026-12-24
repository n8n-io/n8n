import {
	Column,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	OneToOne,
	PrimaryColumn,
	Relation,
} from '@n8n/typeorm';

import { WithTimestamps } from './abstract-entity';
import type { ServiceAccount } from './service-account';
import type { User } from './user';

/** Data of a service account that does not belong on the `user` table. */
@Entity({ name: 'service_account_details' })
export class ServiceAccountDetails extends WithTimestamps {
	@PrimaryColumn('uuid')
	userId: string;

	@OneToOne('ServiceAccount', 'details', { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'userId' })
	serviceAccount: Relation<ServiceAccount>;

	/** The name that the UI shows for the service account. */
	@Column({ type: 'varchar', length: 128 })
	name: string;

	/** What the account is for. Null for the accounts of agents. */
	@Column({ type: 'text', nullable: true })
	description: string | null;

	/** The user who created the account. Null when n8n created it, or the user was deleted. */
	@Index()
	@Column({ type: 'uuid', nullable: true })
	createdById: string | null;

	@ManyToOne('User', { onDelete: 'SET NULL' })
	@JoinColumn({ name: 'createdById' })
	createdBy?: Relation<User> | null;
}
