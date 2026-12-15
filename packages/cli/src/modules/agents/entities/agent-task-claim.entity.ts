import { AGENT_TASK_ID_MAX_LENGTH } from '@n8n/api-types';
import {
	BaseEntity,
	Column,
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

	@PrimaryColumn({
		type: 'varchar',
		length: 24,
		comment: 'One-time schedule in UTC ISO 8601 format',
	})
	runAt: string;

	@Column({ type: 'varchar', length: 24, comment: 'Dispatch time in UTC ISO 8601 format' })
	lastRunAt: string;
}
