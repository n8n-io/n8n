import { DateTimeColumn, JsonColumn } from '@n8n/db';
import { BaseEntity, Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/** The values that the CHECK constraints of the migration allow. */
export type ModelUsageCallerType = 'node' | 'agent' | 'instance-ai' | 'unknown';
export type ModelUsageCapturedBy = 'langchain' | 'ai-sdk' | 'http';
export type ModelUsageManagedBy = 'aiGateway' | 'assistant';

/** One call that the instance made to an AI model. The migration documents each column. */
@Entity({ name: 'model_usage' })
@Index(['finishedAt'])
@Index('IDX_model_usage_unpriced', ['callId'], { where: '"estimatedCostUsd" IS NULL' })
export class ModelUsageEntity extends BaseEntity {
	@PrimaryColumn({ type: 'varchar', length: 64 })
	callId: string;

	@DateTimeColumn({ precision: 3, nullable: true })
	startedAt: Date | null;

	@DateTimeColumn({ precision: 3 })
	finishedAt: Date;

	@Column({ type: 'int', nullable: true })
	durationMs: number | null;

	@Column({ type: 'varchar', length: 32 })
	callerType: ModelUsageCallerType;

	@Column({ type: 'varchar', length: 32, nullable: true })
	capturedBy: ModelUsageCapturedBy | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	workflowId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	executionId: string | null;

	@Column({ type: 'varchar', length: 32, nullable: true })
	executionMode: string | null;

	@Column({ type: 'text', nullable: true })
	nodeName: string | null;

	@Column({ type: 'text', nullable: true })
	nodeType: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	agentId: string | null;

	/** An agent thread id, as wide as the agent thread id columns: long Teams ids must fit. */
	@Column({ type: 'varchar', length: 1024, nullable: true })
	threadId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	projectId: string | null;

	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	@Column({ type: 'uuid', nullable: true })
	accountableUserId: string | null;

	@Column({ type: 'varchar', length: 36, nullable: true })
	credentialId: string | null;

	@Column({ type: 'varchar', length: 32, nullable: true })
	managedBy: ModelUsageManagedBy | null;

	@Column({ type: 'varchar', length: 64 })
	provider: string;

	@Column({ type: 'varchar', length: 255 })
	model: string;

	@Column({ type: 'varchar', length: 255, nullable: true })
	providerResponseId: string | null;

	@Column({ type: 'int', default: 0 })
	inputTokens: number;

	@Column({ type: 'int', default: 0 })
	outputTokens: number;

	@Column({ type: 'int', default: 0 })
	reasoningTokens: number;

	@Column({ type: 'int', default: 0 })
	cacheReadTokens: number;

	@Column({ type: 'int', default: 0 })
	cacheWriteTokens: number;

	@Column({ type: 'int', default: 0 })
	cacheWriteLongTtlTokens: number;

	@Column({ type: 'boolean', default: false })
	usageEstimated: boolean;

	@JsonColumn({ nullable: true })
	units: Record<string, number> | null;

	@Column({ type: 'double precision', nullable: true })
	estimatedCostUsd: number | null;
}
