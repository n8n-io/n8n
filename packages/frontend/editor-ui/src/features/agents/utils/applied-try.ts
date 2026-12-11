import type { HistoryResult } from '@/features/agents/utils/comparison-format';

/** A model change that the builder applies to the agent from a comparison. */
export interface AppliedTry {
	type: 'model';
	/** `provider/model@credentialId`. */
	modelKey: string;
	/** The name of the model that the builder reads. */
	model: string;
	/** The comparison that the change came from. */
	sourceReportId: string;
	result: HistoryResult;
}
