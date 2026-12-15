import { AGENT_TASK_ID_MAX_LENGTH } from '@n8n/api-types';
import { DateTimeColumn } from '@n8n/db';
import {
	BaseEntity,
	Entity,
	JoinColumn,
	ManyToOne,
	PrimaryColumn,
	type Relation,
} from '@n8n/typeorm';

import { Agent } from './agent.entity';

/** A one-time dispatch survives edits and new publications of the same task. */
@Entity({ name: 'agent_task_claim' })
export class AgentTaskClaim extends BaseEntity {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	agentId: string;

	@ManyToOne(() => Agent, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'agentId' })
	agent: Relation<Agent>;

	@PrimaryColumn({ type: 'varchar', length: AGENT_TASK_ID_MAX_LENGTH })
	taskId: string;

	@DateTimeColumn({
		primary: true,
		precision: 3,
		comment: 'One-time schedule instant in UTC',
	})
	runAt: Date;

	@DateTimeColumn({ precision: 3, comment: 'Dispatch time in UTC' })
	lastRunAt: Date;
}
