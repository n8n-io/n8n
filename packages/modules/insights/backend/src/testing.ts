import type { OperationContext } from '@n8n/db';
import { Container } from '@n8n/di';

import { InsightsByPeriodRepository } from './insights-by-period.repository';
import { InsightsCollectionService } from './insights-collection.service';
import { InsightsCompactionService } from './insights-compaction.service';
import { InsightsMetadataRepository } from './insights-metadata.repository';

export {
	createCompactedInsightsEvent,
	createMetadata,
	createRawInsightsEvent,
	createRawInsightsEvents,
} from './testing/db-utils';

export function initializeInsightsCollection() {
	const collector = Container.get(InsightsCollectionService);
	collector.init();
	return collector;
}

export async function compactInsights(signal: AbortSignal) {
	return await Container.get(InsightsCompactionService).compactInsights(signal);
}

export async function getInsightsMetadataByWorkflow(workflowId: string) {
	return await Container.get(InsightsMetadataRepository).findByWorkflowId(workflowId, {});
}

export async function getCompactedInsightsByWorkflow(
	workflowId: string,
	ctx: OperationContext = {},
) {
	return await Container.get(InsightsByPeriodRepository).findFixtureByWorkflowIdWithMetadata(
		workflowId,
		ctx,
	);
}
