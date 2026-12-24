import type { ModelComparisonRunStatus, ModelComparisonRunVerdict } from '@n8n/api-types';
import { DateTimeColumn, JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** One replay of one gold case on one model. */
@Entity({ name: 'agent_model_comparison_run' })
export class AgentModelComparisonRun extends WithTimestamps {
	@PrimaryColumn({ type: 'uuid', comment: 'UUIDv7, made by the application' })
	id: string;

	@Index()
	@Column({ type: 'uuid' })
	comparisonId: string;

	@Index()
	@Column({ type: 'uuid', nullable: true, comment: 'NULL after the user removes the gold case' })
	goldCaseId: string | null;

	@Column({ type: 'varchar', length: 128, comment: 'The session of the gold case' })
	originalThreadId: string;

	@Column({ type: 'text', comment: 'The first user message, kept for the report' })
	caseTitle: string;

	@Column({
		type: 'text',
		nullable: true,
		comment: 'The goal the run was judged against, saved when the comparison started',
	})
	goal: string | null;

	@JsonColumn({
		nullable: true,
		comment: 'The user messages the run was given, saved when the comparison started',
	})
	userMessages: string[] | null;

	@Column({ type: 'varchar', length: 512, comment: 'model@credentialId' })
	modelKey: string;

	@Column({ type: 'varchar', length: 255 })
	model: string;

	@Column({ type: 'boolean', default: false })
	isBaseline: boolean;

	@Column({ type: 'int' })
	repeatIndex: number;

	@Column({ type: 'varchar', length: 16 })
	status: ModelComparisonRunStatus;

	@Column({ type: 'varchar', length: 32, nullable: true })
	stopReason: string | null;

	@Column({ type: 'varchar', length: 128, nullable: true, comment: 'The replayed session' })
	sessionId: string | null;

	@Column({ type: 'varchar', length: 16, nullable: true })
	verdict: ModelComparisonRunVerdict | null;

	@Column({ type: 'text', nullable: true })
	verdictReason: string | null;

	@Column({
		type: 'double precision',
		nullable: true,
		comment: 'NULL when a usage row has no price',
	})
	costUsd: number | null;

	@Column({ type: 'int', nullable: true })
	promptTokens: number | null;

	@Column({ type: 'int', nullable: true })
	completionTokens: number | null;

	@Column({ type: 'int', nullable: true })
	totalTokens: number | null;

	@Column({ type: 'int', nullable: true })
	latencyMs: number | null;

	@Column({ type: 'int', default: 0 })
	turns: number;

	@Column({ type: 'int', default: 0 })
	readsRecorded: number;

	@Column({ type: 'int', default: 0 })
	readsServed: number;

	@Column({ type: 'int', default: 0 })
	deviations: number;

	@Column({
		type: 'double precision',
		nullable: true,
		comment: 'Cost of the goal check and the simulated user',
	})
	judgeCostUsd: number | null;

	@Column({ type: 'text', nullable: true })
	error: string | null;

	@DateTimeColumn({ nullable: true })
	startedAt: Date | null;

	@DateTimeColumn({ nullable: true })
	finishedAt: Date | null;
}
