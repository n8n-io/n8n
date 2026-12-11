import { createUnsealedEntityWriteRule } from './unsealed-entity-write.factory.js';

export const NoUnsealedExecutionEntityWriteRule = createUnsealedEntityWriteRule({
	entityName: 'ExecutionEntity',
	tableName: 'execution_entity',
	repositoryName: 'ExecutionRepository',
	// A sibling like `executionDataRepository` stays out because the match is anchored.
	repositoryReceiver: /^executionRepo(?:sitory)?$/i,
	// The sealed writer is ExecutionPersistence, not the repository.
	repositoryFile: /[\\/]executions[\\/]execution-persistence\.ts$/,
	// In this file `this` is the repository, so `this.save()` is a direct write.
	ownRepositoryFile: /[\\/]repositories[\\/]execution\.repository\.ts$/,
	description: 'Create execution rows through the admission-sealed persistence methods.',
	message:
		'Create ExecutionEntity rows through ExecutionPersistence.createForAdmittedRun or createRecordWithoutRun.',
});
