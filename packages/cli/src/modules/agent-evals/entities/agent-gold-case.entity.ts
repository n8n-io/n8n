import type { GoldCaseSource, GoldCaseState } from '@n8n/api-types';
import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** A session that a user marked as a good example. No row means Empty. */
@Entity({ name: 'agent_gold_case' })
@Index(['agentId', 'threadId'], { unique: true })
export class AgentGoldCase extends WithTimestamps {
	@PrimaryColumn({ type: 'uuid', comment: 'UUIDv7, made by the application' })
	id: string;

	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'varchar', length: 128, comment: 'The original session' })
	threadId: string;

	@Column({ type: 'varchar', length: 16, comment: 'gold, or rejected when the user removed it' })
	state: GoldCaseState;

	@JsonColumn({ comment: 'The user messages of the session, in order' })
	userMessages: string[];

	@Column({
		type: 'text',
		nullable: true,
		comment: 'What the user wanted. Found at the first comparison',
	})
	goal: string | null;

	@Column({
		type: 'varchar',
		length: 16,
		default: 'manual',
		comment: 'manual: a user marked the session. automatic: n8n picked it',
	})
	source: GoldCaseSource;

	@Column({ type: 'uuid', nullable: true })
	createdBy: string | null;
}
