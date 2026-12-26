import { Logger, ModuleRegistry } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule, OnShutdown } from '@n8n/decorators';
import { Container } from '@n8n/di';

import type { InsightsService } from './insights.service';

@BackendModule({ name: 'insights', instanceTypes: ['main', 'webhook'] })
export class InsightsModule implements ModuleInterface {
	private useLedger?: boolean;
	private rawCollection?: InsightsService;

	// Registration precedes module init. Webhooks never register steps, and replay only registers them.
	private async usesExecutionLedger() {
		if (this.useLedger !== undefined) return this.useLedger;

		const { InsightsConfig } = await import('./insights.config.js');
		const { useExecutionLedger } = Container.get(InsightsConfig);
		this.useLedger =
			useExecutionLedger &&
			Container.get(ModuleRegistry).eligibleModules.includes('execution-ledger');
		if (useExecutionLedger && !this.useLedger) {
			Container.get(Logger).warn(
				'The execution ledger is disabled. Insights will use raw collection.',
			);
		}
		return this.useLedger;
	}

	async registerFoldSteps() {
		if (!(await this.usesExecutionLedger())) return;

		const { FoldStepRegistry } = await import('@n8n/db');
		const { InsightsFoldStep } = await import('./insights.fold-step.js');
		Container.get(FoldStepRegistry).register(Container.get(InsightsFoldStep));
	}

	async init() {
		await import('./insights.controller.js');
		await import('./sources/insights-sources.controller.js');
		const { InsightsSourceRegistry } = await import('@n8n/backend-services');
		const { WorkflowInsightsSource } = await import('./sources/workflow-insights.source.js');
		Container.get(InsightsSourceRegistry).register(Container.get(WorkflowInsightsSource));
		if (await this.usesExecutionLedger()) return;

		const { InsightsService } = await import('./insights.service.js');
		this.rawCollection = Container.get(InsightsService);
		await this.rawCollection.init();
	}

	async systemTasks() {
		const { InsightsCompactionTask } = await import('./insights-compaction.task.js');
		const { InsightsPruningTask } = await import('./insights-pruning.task.js');
		return [InsightsCompactionTask, InsightsPruningTask];
	}

	async entities() {
		const { InsightsByPeriod } = await import('./insights-by-period.entity.js');
		const { InsightsMetadata } = await import('./insights-metadata.entity.js');
		const { InsightsRaw } = await import('./insights-raw.entity.js');

		return [InsightsByPeriod, InsightsMetadata, InsightsRaw];
	}

	async settings() {
		const { InsightsSettings } = await import('./insights.settings.js');

		return await Container.get(InsightsSettings).settings();
	}

	@OnShutdown()
	async shutdown() {
		await this.rawCollection?.shutdown();
	}
}
