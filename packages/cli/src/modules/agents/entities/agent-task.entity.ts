import { AGENT_TASK_CRON_EXPRESSION_MAX_LENGTH, AGENT_TASK_ID_MAX_LENGTH } from '@n8n/api-types';
import { WithTimestamps } from '@n8n/db';
import {
	Column,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	PrimaryColumn,
	type Relation,
} from '@n8n/typeorm';

import { Agent } from './agent.entity';

/** An objective that an agent runs on a schedule. */
@Entity({ name: 'agent_task_definition' })
export class AgentTask extends WithTimestamps {
	@PrimaryColumn({
		type: 'varchar',
		length: AGENT_TASK_ID_MAX_LENGTH,
		comment: 'Application-generated task ID referenced from agent JSON config',
	})
	id: string;

	@Index()
	@Column({
		type: 'varchar',
		length: 36,
		comment: 'Owning agent; task bodies are deleted when the agent is deleted',
	})
	agentId: string;

	@ManyToOne(() => Agent, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'agentId' })
	agent: Relation<Agent>;

	@Column({ type: 'varchar', length: 128 })
	name: string;

	@Column({
		type: 'text',
		comment: 'User-authored instruction sent to the agent when this task runs',
	})
	objective: string;

	@Column({
		type: 'varchar',
		length: AGENT_TASK_CRON_EXPRESSION_MAX_LENGTH,
		nullable: true,
		comment: 'Cron schedule evaluated in the timezone of this task',
	})
	cronExpression: string | null;

	@Column({
		type: 'varchar',
		length: 24,
		nullable: true,
		comment: 'One-time schedule in UTC ISO 8601 format',
	})
	runAt: string | null;

	// Same shape as `scheduled_job.timezone`.
	@Column({
		type: 'varchar',
		length: 64,
		nullable: true,
		comment: 'IANA timezone the cron is evaluated in; null falls back to the instance timezone',
	})
	timezone: string | null;
}
