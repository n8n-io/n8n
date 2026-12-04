import type { ModelComparisonStatus, ModelRef, SkippedCase } from '@n8n/api-types';
import { DateTimeColumn, JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** One request to replay gold cases on other models. Its runs hold the results. */
@Entity({ name: 'agent_model_comparison' })
export class AgentModelComparison extends WithTimestamps {
	@PrimaryColumn({ type: 'varchar', length: 36 })
	id: string;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	@Column({ type: 'varchar', length: 36 })
	projectId: string;

	@Column({ type: 'uuid', nullable: true })
	createdBy: string | null;

	@Column({ type: 'varchar', length: 16 })
	status: ModelComparisonStatus;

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
}
