import { Table, TableCheck, TableColumn, TableForeignKey, TableIndex } from '@n8n/typeorm';
import type { MigrationInterface, QueryRunner } from '@n8n/typeorm';

const STEPS = 'workflow_step_execution';
const ROUNDS = 'workflow_step_round';

const ROUND_EXECUTION_FK = 'fk_workflow_step_round_execution';
const ROUND_STEP_FK = 'fk_workflow_step_round_step';
const KIND_CHECK = 'chk_workflow_step_execution_kind';
const DECLARING_STEP_FK = 'fk_workflow_step_execution_declaring_step';
const EXECUTION_ID_INDEX = 'idx_workflow_step_execution_execution_id';
const DECLARING_STEP_INDEX = 'idx_workflow_step_execution_declaring_step_id';
const SPAWNED_KEY_INDEX = 'uniq_workflow_step_execution_spawned_key';
const GRAPH_KEY_INDEX = 'uniq_workflow_step_execution_execution_id_node_id_iteration';
const FAILED_INDEX = 'idx_workflow_step_execution_failed';

const IS_GRAPH = "kind = 'graph'";
const IS_SPAWNED = "kind = 'spawned'";

/**
 * A graph step has no declaring step, round or position. A spawned step has
 * all three, because the three are its key.
 */
const KIND_EXPRESSION = `(${IS_GRAPH} AND declaring_step_id IS NULL AND round IS NULL AND position IS NULL)
	OR (${IS_SPAWNED} AND declaring_step_id IS NOT NULL AND round IS NOT NULL AND position IS NOT NULL)`;

/**
 * Removes an index, then creates it again with a new predicate. Both
 * statements run in the transaction of the migration, which already holds the
 * lock on the table, so no query sees the table without the index.
 */
async function replaceIndex(
	queryRunner: QueryRunner,
	name: string,
	options: { columnNames: string[]; isUnique?: boolean; where?: string },
): Promise<void> {
	await queryRunner.dropIndex(STEPS, name);
	await queryRunner.createIndex(STEPS, new TableIndex({ name, ...options }));
}

async function replaceGraphKeyIndex(queryRunner: QueryRunner, where?: string): Promise<void> {
	await replaceIndex(queryRunner, GRAPH_KEY_INDEX, {
		columnNames: ['execution_id', 'node_id', 'iteration'],
		isUnique: true,
		where,
	});
}

async function replaceFailedIndex(queryRunner: QueryRunner, where: string): Promise<void> {
	await replaceIndex(queryRunner, FAILED_INDEX, { columnNames: ['execution_id'], where });
}

/**
 * Prepares the schema for nodes that run in rounds, such as the AI Agent.
 * Until now, each row of the step table was one run of a graph node. An agent
 * step can run more than once: in each round it can declare actions (for
 * example, tool calls) for the engine to run, and it continues with their
 * results in the next round.
 *
 * So a step now has a kind:
 * - `graph`: a run of a graph node, as before.
 * - `spawned`: an action that a step declared in a round. The engine runs it
 *   as a step.
 *
 * Spawned steps share the step table with graph steps, so the
 * claim, status changes, waits, cancellation, reads, live events and deletion
 * of steps stay on one table. The cost is that a query that must see graph
 * steps only has to filter on `kind`. Each such query is a named store method.
 *
 * A new table, `workflow_step_round`, holds each round that ends with
 * actions. The engine never updates a round row. A round also holds data that
 * belongs to no action, such as the text of the assistant, and the existing
 * columns of the step row cannot hold it: `outputs` means that the step
 * settled, and the engine overwrites the wait columns in each round.
 *
 * Runs of sub-nodes that a step calls itself, such as a chat model, are not
 * steps. A separate journal will store them.
 *
 * Every row that exists before the migration is a graph step, and no code
 * writes spawned steps or rounds yet, so no behaviour changes.
 *
 * The decision records are under review in n8n-io/n8n#43254:
 * ADR-20261207-store-rounds-in-their-own-table-and-spawned-steps-with-the-graph-steps
 * and ADR-20261207-store-extra-step-data-in-an-append-only-journal.
 */
export class AddStepKindsAndWorkflowStepRound1796083200000 implements MigrationInterface {
	async up(queryRunner: QueryRunner): Promise<void> {
		// The locks are taken in the order of the cascade from a deleted execution:
		// `workflow_execution` first, then the step table. Otherwise the migration
		// can deadlock with the retention delete. `refreshLiveStatus` locks the two
		// tables in the same order. The foreign key of the round table to the
		// execution table takes the first lock.
		//
		// The first statement on the step table takes its strongest lock. A weaker
		// lock taken first would have to be upgraded, and the upgrade can deadlock
		// with a concurrent claim or insert. So the foreign key of the round table
		// to the step table comes last.
		await queryRunner.createTable(
			new Table({
				name: ROUNDS,
				columns: [
					{ name: 'step_id', type: 'uuid', isPrimary: true },
					{
						name: 'round',
						type: 'int',
						isPrimary: true,
						comment: 'The round of the step that this row records.',
					},
					{ name: 'execution_id', type: 'uuid' },
					{
						name: 'actions',
						type: 'jsonb',
						comment:
							'The actions that the step declared in this round, in declared order. The index of an action is its position.',
					},
					{
						name: 'payload',
						type: 'jsonb',
						comment: 'What the node needs in later rounds. The engine does not read it.',
					},
					{
						name: 'created_at',
						type: 'timestamptz',
						precision: 3,
						default: 'CURRENT_TIMESTAMP(3)',
					},
				],
				indices: [{ name: 'idx_workflow_step_round_execution_id', columnNames: ['execution_id'] }],
				foreignKeys: [
					{
						name: ROUND_EXECUTION_FK,
						columnNames: ['execution_id'],
						referencedTableName: 'workflow_execution',
						referencedColumnNames: ['id'],
						onDelete: 'CASCADE',
					},
				],
			}),
		);

		// The new columns have no default, or a constant default, so PostgreSQL
		// adds them without a rewrite of the table.
		await queryRunner.addColumns(STEPS, [
			new TableColumn({
				name: 'kind',
				type: 'varchar',
				length: '16',
				default: "'graph'",
				comment:
					'Why the row exists. graph: a node of the graph. spawned: an action that the declaring step declared in a round.',
			}),
			new TableColumn({
				name: 'declaring_step_id',
				type: 'uuid',
				isNullable: true,
				comment: 'The step that declared the action. NULL for a graph step.',
			}),
			new TableColumn({
				name: 'round',
				type: 'int',
				isNullable: true,
				comment:
					'The round of the declaring step in which the step was declared. NULL for a graph step.',
			}),
			new TableColumn({
				name: 'position',
				type: 'int',
				isNullable: true,
				comment: 'Where the step is among the actions of its round. NULL for a graph step.',
			}),
		]);

		await queryRunner.createCheckConstraint(
			STEPS,
			new TableCheck({ name: KIND_CHECK, expression: KIND_EXPRESSION }),
		);

		await queryRunner.createForeignKey(
			STEPS,
			new TableForeignKey({
				name: DECLARING_STEP_FK,
				columnNames: ['declaring_step_id'],
				referencedTableName: STEPS,
				referencedColumnNames: ['id'],
				onDelete: 'CASCADE',
			}),
		);

		// The node and iteration key and the failed-step index apply to graph steps
		// only. Spawned steps are keyed by their declaring step, round and position.
		await replaceGraphKeyIndex(queryRunner, IS_GRAPH);
		await replaceFailedIndex(queryRunner, `status = 'failed' AND ${IS_GRAPH}`);

		await queryRunner.createIndices(STEPS, [
			// The key of a spawned step has no `attempt`. The sweeper raises the
			// attempt of a requeued spawned step, and the key must not change then,
			// or the same action could be inserted again.
			new TableIndex({
				name: SPAWNED_KEY_INDEX,
				columnNames: ['declaring_step_id', 'round', 'position'],
				isUnique: true,
				where: IS_SPAWNED,
			}),
			// For the cascade from a deleted declaring step. Graph steps are not in it.
			new TableIndex({
				name: DECLARING_STEP_INDEX,
				columnNames: ['declaring_step_id'],
				where: 'declaring_step_id IS NOT NULL',
			}),
			// No index that leads with `execution_id` covers every row now, so this
			// one keeps the deletes of an execution and the read of its steps fast.
			new TableIndex({ name: EXECUTION_ID_INDEX, columnNames: ['execution_id'] }),
		]);

		await queryRunner.createForeignKey(
			ROUNDS,
			new TableForeignKey({
				name: ROUND_STEP_FK,
				columnNames: ['step_id'],
				referencedTableName: STEPS,
				referencedColumnNames: ['id'],
				onDelete: 'CASCADE',
			}),
		);
	}

	async down(queryRunner: QueryRunner): Promise<void> {
		// As in `up`, `workflow_execution` is locked first, in the mode that the
		// drop of the round table needs on it. Any statement on the round table
		// would lock that table first, and the cascade from a deleted execution
		// locks it after the execution table. Dropping the round table then takes
		// the strongest lock on the step table.
		await queryRunner.query('LOCK TABLE workflow_execution IN ACCESS EXCLUSIVE MODE');
		await queryRunner.dropTable(ROUNDS);
		await queryRunner.dropIndex(STEPS, SPAWNED_KEY_INDEX);

		// The old schema has no place for spawned steps, and the
		// node and iteration key cannot cover all rows while they exist.
		await queryRunner.query(`DELETE FROM ${STEPS} WHERE NOT (${IS_GRAPH})`);

		await queryRunner.dropIndex(STEPS, DECLARING_STEP_INDEX);
		await queryRunner.dropIndex(STEPS, EXECUTION_ID_INDEX);

		await replaceFailedIndex(queryRunner, "status = 'failed'");
		await replaceGraphKeyIndex(queryRunner);

		await queryRunner.dropForeignKey(STEPS, DECLARING_STEP_FK);
		await queryRunner.dropCheckConstraint(STEPS, KIND_CHECK);
		await queryRunner.dropColumns(STEPS, ['position', 'round', 'declaring_step_id', 'kind']);
	}
}
