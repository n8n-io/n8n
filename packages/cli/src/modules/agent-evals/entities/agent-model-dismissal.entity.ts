import { WithTimestamps } from '@n8n/db';
import { Column, Entity, PrimaryColumn } from '@n8n/typeorm';

/** A model that a user dismissed for one baseline of an agent. The time of the dismissal is `updatedAt`. */
@Entity({ name: 'agent_model_dismissal' })
export class AgentModelDismissal extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	agentId: string;

	@PrimaryColumn({ type: 'varchar', length: 512, comment: 'model@credentialId of the baseline' })
	baselineKey: string;

	@PrimaryColumn({
		type: 'varchar',
		length: 512,
		comment: 'model@credentialId of the dismissed model',
	})
	modelKey: string;

	@Column({
		type: 'uuid',
		comment: 'No foreign key: the dismissal stays when the comparison is removed',
	})
	comparisonId: string;

	@Column({ type: 'uuid', nullable: true })
	userId: string | null;
}
