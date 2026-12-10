import { JsonColumn, WithCreatedAt } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

import type { RecordedOverlay } from '@/modules/mcp-guard/replay-store';

/** The reads that the baseline run of one gold case recorded. Replays seed their tenant from it. */
@Entity({ name: 'agent_model_comparison_recording' })
export class AgentModelComparisonRecording extends WithCreatedAt {
	@PrimaryColumn({ type: 'uuid' })
	comparisonId: string;

	@Index()
	@PrimaryColumn({ type: 'uuid' })
	goldCaseId: string;

	@JsonColumn({ comment: 'The reads that the baseline run recorded' })
	entries: RecordedOverlay[];

	@Column({ type: 'int', default: 0 })
	readCount: number;
}
