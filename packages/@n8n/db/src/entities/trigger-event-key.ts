import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';
import type { ExecutionStatus } from 'n8n-workflow';

import { DateTimeColumn } from './abstract-entity';

@Entity({ name: 'trigger_event_key' })
@Index(['executionId'])
@Index(['expiresAt'])
export class TriggerEventKey {
	@PrimaryColumn({ type: 'varchar', length: 255 })
	key: string;

	@Column({ type: 'varchar', length: 36 })
	workflowId: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	executionId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	claimId: string | null;

	@Column({ type: 'varchar', length: 16, nullable: true })
	status: ExecutionStatus | null;

	@Column({ type: 'int' })
	windowSeconds: number;

	@DateTimeColumn()
	expiresAt: Date;
}

export interface TriggerEventKeyClaim {
	key: string;
	workflowId: string;
	windowSeconds: number;
	acceptedStatuses?: readonly ExecutionStatus[];
	/** `false` when the source states that the event is new, so the key is taken over; omitted when the source cannot tell. */
	redelivered?: boolean;
}
