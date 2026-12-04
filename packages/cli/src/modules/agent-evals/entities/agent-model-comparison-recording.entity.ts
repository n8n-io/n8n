import { JsonColumn, WithCreatedAt } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import type { RecordedOverlay } from '@/modules/mcp-guard/replay-store';

/** The reads that the baseline run of one gold case recorded. Replays seed their tenant from it. */
@Entity({ name: 'agent_model_comparison_recording' })
export class AgentModelComparisonRecording extends WithCreatedAt {
	@PrimaryColumn({ type: 'varchar', length: 128, comment: 'comparisonId:goldCaseId' })
	id: string;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	comparisonId: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	goldCaseId: string | null;

	@JsonColumn()
	entries: RecordedOverlay[];

	@Column({ type: 'int', default: 0 })
	readCount: number;
}
