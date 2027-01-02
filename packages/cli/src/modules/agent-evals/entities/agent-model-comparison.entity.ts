import type {
	ModelComparisonStatus,
	ModelComparisonTrigger,
	ModelRef,
	SkippedCase,
} from '@n8n/api-types';
import { DateTimeColumn, JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** One request to replay gold cases on other models. Its runs hold the results. */
@Entity({ name: 'agent_model_comparison' })
export class AgentModelComparison extends WithTimestamps {
	@PrimaryColumn({ type: 'uuid', comment: 'UUIDv7, made by the application' })
	id: string;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'uuid', nullable: true })
	createdBy: string | null;

	@Column({ type: 'varchar', length: 16 })
	status: ModelComparisonStatus;

	@Column({ type: 'varchar', length: 16, default: 'manual' })
	trigger: ModelComparisonTrigger;

	@Column({ type: 'double precision', nullable: true, comment: 'The cap of a scheduled check' })
	spendCapUsd: number | null;

	@JsonColumn({ comment: 'Model and credential of the agent at the start' })
	baseline: ModelRef;

	@JsonColumn({ comment: 'The candidate models' })
	models: ModelRef[];

	@JsonColumn({ nullable: true, comment: 'The gold cases left out, with the reason' })
	skipped: SkippedCase[] | null;

	@Column({ type: 'int' })
	repeats: number;

	@Column({ type: 'text', nullable: true })
	error: string | null;

	@DateTimeColumn({ nullable: true })
	startedAt: Date | null;

	@DateTimeColumn({ nullable: true })
	finishedAt: Date | null;

	@DateTimeColumn({ nullable: true, comment: 'When a user last replayed the comparison' })
	replayedAt: Date | null;

	/**
	 * For each candidate model key, the ISO time that its first run started. A replay replaces the runs,
	 * but does not change this value. `null` until the first run of a candidate starts.
	 */
	@JsonColumn({
		nullable: true,
		comment:
			'For each candidate model key, the ISO time that its first run started. A replay does not change it',
	})
	candidateStartedAt: Record<string, string> | null;
}
