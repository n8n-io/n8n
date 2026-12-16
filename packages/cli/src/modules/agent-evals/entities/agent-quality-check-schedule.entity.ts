import type { ModelRef, QualityCheckCadence, QualityCheckOutcome } from '@n8n/api-types';
import { DateTimeColumn, JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, PrimaryColumn } from '@n8n/typeorm';

/** When the quality checks of an agent run, on which models, and the cap of one check. */
@Entity({ name: 'agent_quality_check_schedule' })
export class AgentQualityCheckSchedule extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	@Column({ type: 'varchar', length: 16 })
	cadence: QualityCheckCadence;

	@Column({ type: 'double precision' })
	spendCapUsd: number;

	@Column({ type: 'uuid', nullable: true, comment: 'Checks run as this user' })
	runAsUserId: string | null;

	@JsonColumn({ comment: 'Model and credential of the agent at the save' })
	baseline: ModelRef;

	@JsonColumn({ comment: 'The candidate models, copied at the save' })
	models: ModelRef[];

	@Column({ type: 'int' })
	repeats: number;

	@Column({ type: 'uuid', nullable: true })
	lastComparisonId: string | null;

	@DateTimeColumn({ nullable: true })
	lastRunAt: Date | null;

	@Column({ type: 'varchar', length: 32, nullable: true })
	lastOutcome: QualityCheckOutcome | null;

	@Column({ type: 'text', nullable: true })
	lastError: string | null;
}
