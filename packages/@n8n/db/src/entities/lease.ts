import { Column, Entity, Index, PrimaryGeneratedColumn } from '@n8n/typeorm';

import { DateTimeColumn, JsonColumn, WithTimestamps } from './abstract-entity';
import { bigintStringToNumber } from '../utils/transformers';

/** One lease that should exist in a kind, and its current holder, if any. */
@Entity({ name: 'lease' })
@Index(['leaseKind', 'leaseSessionId'])
@Index(['leaseKind', 'workflowId', 'nodeId'])
export class Lease extends WithTimestamps {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'varchar', length: 24 })
	leaseKind: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	workflowId: string | null;

	@Column({ type: 'varchar', length: 64, nullable: true })
	nodeId: string | null;

	@JsonColumn()
	data: Record<string, unknown>;

	@Column({ type: 'varchar', length: 64 })
	dataHash: string;

	@Column({ type: 'uuid', nullable: true })
	leaseSessionId: string | null;

	@Column({ type: 'bigint', default: 0, transformer: bigintStringToNumber })
	fencingToken: number;

	@DateTimeColumn({ nullable: true })
	claimedAt: Date | null;

	@DateTimeColumn({ nullable: true })
	readyAt: Date | null;

	@DateTimeColumn({ nullable: true })
	revokedAt: Date | null;

	@DateTimeColumn({ nullable: true })
	removedAt: Date | null;

	@Column({ type: 'int', default: 0 })
	failedStartAttempts: number;

	@DateTimeColumn({ nullable: true })
	nextStartAttemptAt: Date | null;

	@Column({ type: 'varchar', length: 2048, nullable: true })
	lastError: string | null;

	@DateTimeColumn({ nullable: true })
	lastErrorAt: Date | null;
}
