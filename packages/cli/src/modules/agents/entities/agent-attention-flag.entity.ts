import type { AgentAttentionFlagType } from '@n8n/api-types';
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

import { AgentExecutionThread } from './agent-execution-thread.entity';

import { AGENT_THREAD_ID_MAX_LENGTH } from '../integrations/types';

@Entity({ name: 'agent_attention_flags' })
@Index(['sessionId', 'type'], { unique: true })
export class AgentAttentionFlagEntity extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Column({ type: 'varchar', length: 32, comment: 'Attention reason: session-error' })
	type: AgentAttentionFlagType;

	@Column({
		type: 'varchar',
		length: AGENT_THREAD_ID_MAX_LENGTH,
		comment: 'Session that needs administrator attention',
	})
	sessionId: string;

	@ManyToOne(() => AgentExecutionThread, { onDelete: 'CASCADE', nullable: false })
	@JoinColumn({ name: 'sessionId' })
	session: Relation<AgentExecutionThread>;
}
