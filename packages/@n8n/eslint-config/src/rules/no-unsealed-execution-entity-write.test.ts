import { RuleTester } from '@typescript-eslint/rule-tester';

import { NoUnsealedExecutionEntityWriteRule } from './no-unsealed-execution-entity-write.js';

const ruleTester = new RuleTester();
const errors = [{ messageId: 'unsealedWrite' as const }];

ruleTester.run('no-unsealed-execution-entity-write', NoUnsealedExecutionEntityWriteRule, {
	valid: [
		// Only the insert is sealed, so status and outcome updates stay clean.
		"executionRepository.update(id, { status: 'success' });",
		"manager.update(ExecutionEntity, { id }, { status: 'canceled' });",
		"manager.createQueryBuilder().update(ExecutionEntity).set({ status: 'crashed' });",
		"manager.query('UPDATE execution_entity SET status = ? WHERE id = ?');",
		"manager.query('DELETE FROM execution_entity WHERE id = ?');",
		// The sanctioned write methods.
		'executionPersistence.createForAdmittedRun(payload, ctx);',
		'executionPersistence.createRecordWithoutRun(payload);',
		// Anchored, so a sibling repository stays out.
		'executionDataRepository.save(executionData);',
		'executionMetadataRepository.upsert(metadata, ["id"]);',
		{ code: 'executionRepository.save(execution);', filename: '/src/example.test.ts' },
		// `this` is the repository only in the repository file.
		{ code: 'this.save(execution);', filename: '/packages/cli/src/some.service.ts' },
		{
			code: "this.update(id, { status: 'success' });",
			filename: '/packages/@n8n/db/src/repositories/execution.repository.ts',
		},
		{
			code: 'tx.insert(ExecutionEntity, execution);',
			filename: '/packages/cli/src/executions/execution-persistence.ts',
		},
		{
			code: "manager.query('INSERT INTO execution_entity (id) VALUES (?)');",
			filename: '/packages/@n8n/db/src/migrations/common/1700000000000-Foo.ts',
		},
	],
	invalid: [
		{ code: 'executionRepository.save(execution);', errors },
		{
			code: 'this.insert(ExecutionEntity, execution);',
			filename: '/packages/@n8n/db/src/repositories/execution.repository.ts',
			errors,
		},
		...['this.insert(execution);', 'this.save(execution);', "this.upsert(execution, ['id']);"].map(
			(code) => ({
				code,
				filename: '/packages/@n8n/db/src/repositories/execution.repository.ts',
				errors,
			}),
		),
		{ code: 'this.executionRepository.insert(execution);', errors },
		{ code: 'Container.get(ExecutionRepository).save(execution);', errors },
		{ code: 'manager.getRepository(ExecutionEntity).insert(execution);', errors },
		{ code: 'tx.insert(ExecutionEntity, execution);', errors },
		{ code: "manager.upsert(ExecutionEntity, execution, ['id']);", errors },
		{ code: 'queryBuilder.insert().into(ExecutionEntity);', errors },
		{ code: "manager.query('INSERT INTO execution_entity (id) VALUES (?)');", errors },
		{ code: 'manager.query(`INSERT INTO "execution_entity" (id) VALUES ($1)`);', errors },
	],
});
