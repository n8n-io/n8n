import type { DataSource } from '@n8n/typeorm';

import { WorkflowExecution, WorkflowExecutionMetadata, WorkflowStepExecution } from './entities';
import { TypeOrmExecutionMetadataStore } from './typeorm-execution-metadata-store';
import { TypeOrmExecutionStore } from './typeorm-execution-store';
import { TypeOrmExecutionViewStore } from './typeorm-execution-view-store';
import { TypeOrmStepStore } from './typeorm-step-store';
import type { ExecutionMetadataStore } from '../execution/execution-metadata-store';
import type { ExecutionStore } from '../execution/execution-store';
import type { ExecutionViewStore } from '../execution/execution-view-store';
import type { StalenessThresholds } from '../execution/staleness';
import type { StepStore } from '../execution/step-store';

/** The engine's own persistence, for hosts that must read the data it writes. */
export interface EngineStores {
	executionStore: ExecutionStore;
	stepStore: StepStore;
	/** A readonly store, for callers that only observe execution outcomes */
	executionViewStore: ExecutionViewStore;
}

export function createStores(
	dataSource: DataSource,
	staleness?: StalenessThresholds,
): EngineStores {
	const executions = dataSource.getRepository(WorkflowExecution);
	const steps = dataSource.getRepository(WorkflowStepExecution);
	return {
		executionStore: new TypeOrmExecutionStore(executions, staleness),
		stepStore: new TypeOrmStepStore(steps, staleness),
		executionViewStore: new TypeOrmExecutionViewStore(executions, steps),
	};
}

/** The metadata of executions. Only the API reads and writes it. */
export function createMetadataStore(dataSource: DataSource): ExecutionMetadataStore {
	return new TypeOrmExecutionMetadataStore(dataSource.getRepository(WorkflowExecutionMetadata));
}
