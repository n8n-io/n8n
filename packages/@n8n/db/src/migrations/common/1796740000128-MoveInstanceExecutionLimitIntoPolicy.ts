import { UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { v7 as uuidv7 } from 'uuid';

import type { MigrationContext, ReversibleMigration } from '../migration-types';

const policyTable = 'execution_limit_policy';
const scopeAssignmentTable = 'execution_limit_policy_scope_assignment';
// The derived name `IDX_<prefix>execution_limit_policy_scope_assignment_scope` is too long for Postgres.
const scopeIndexSuffix = 'execution_limit_scope';

const periodUnits = ['day', 'week', 'month'];

type InstanceLimits = { periodUnit: string; maxExecutions: number | null };

type StoredSettings = Record<string, unknown>;

/**
 * Moves the instance execution limit from the `features.executionLimits` settings row into a
 * policy with no name that is assigned to the `instance` scope, and allows one policy for each
 * scope. The settings row keeps its other keys. An instance with no settings row gets no
 * instance policy.
 */
export class MoveInstanceExecutionLimitIntoPolicy1796740000128 implements ReversibleMigration {
	async up(context: MigrationContext) {
		const {
			schemaBuilder: { createIndex },
			tablePrefix,
		} = context;

		await this.keepOnePolicyForEachScope(context);
		await createIndex(scopeAssignmentTable, ['scope'], true, this.scopeIndexName(tablePrefix));
		await this.moveSettingsIntoInstancePolicy(context);
	}

	async down(context: MigrationContext) {
		const {
			schemaBuilder: { dropIndex },
			tablePrefix,
		} = context;

		await this.moveInstancePolicyIntoSettings(context);
		await dropIndex(scopeAssignmentTable, ['scope'], {
			customIndexName: this.scopeIndexName(tablePrefix),
		});
	}

	private scopeIndexName(tablePrefix: string) {
		return `IDX_${tablePrefix}${scopeIndexSuffix}`;
	}

	/**
	 * Every write replaces the policy of a scope, so a scope has one policy. If a scope has
	 * several, the lowest policy id applies today, so the other assignments are deleted.
	 * This loses those assignments: `down()` does not restore them.
	 */
	private async keepOnePolicyForEachScope({
		escape,
		runQuery,
		logger,
		migrationName,
	}: MigrationContext) {
		const table = escape.tableName(scopeAssignmentTable);
		const scope = escape.columnName('scope');
		const policyId = escape.columnName('policyId');
		const extraAssignments = `FROM ${table} WHERE EXISTS (SELECT 1 FROM ${table} other WHERE other.${scope} = ${table}.${scope} AND other.${policyId} < ${table}.${policyId})`;

		const [{ count }] = await runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS count ${extraAssignments}`,
		);
		if (Number(count) === 0) return;

		logger.warn(
			`[${migrationName}] Deleting ${count} extra policy assignment(s) of a scope. The lowest policy id of each scope stays`,
		);
		await runQuery(`DELETE ${extraAssignments}`);
	}

	private async moveSettingsIntoInstancePolicy(context: MigrationContext) {
		const settings = await this.readSettings(context);
		if (!settings) return;

		const { periodUnit, instanceMaxExecutions, ...otherSettings } = settings;
		const limits = this.toInstanceLimits(periodUnit, instanceMaxExecutions);
		await this.insertInstancePolicy(context, limits);
		await this.writeSettings(context, otherSettings);
	}

	private async moveInstancePolicyIntoSettings(context: MigrationContext) {
		const policy = await this.readInstancePolicy(context);
		const settings = await this.readSettings(context);

		if (policy || settings) {
			// An instance with a settings row and no instance policy had no instance limit.
			await this.writeSettings(context, {
				...settings,
				periodUnit: policy?.periodUnit ?? 'month',
				instanceMaxExecutions: policy?.maxExecutions ?? null,
			});
		}
		if (policy) await this.deleteInstancePolicy(context, policy.id);
	}

	/** Throws on a row that the application could not read, so no limit is lost in silence. */
	private toInstanceLimits(periodUnit: unknown, maxExecutions: unknown): InstanceLimits {
		const validPeriod = typeof periodUnit === 'string' && periodUnits.includes(periodUnit);
		// `null` is no maximum. The application never stored a number above the `int` range.
		const validMax =
			maxExecutions === null ||
			(typeof maxExecutions === 'number' && Number.isInteger(maxExecutions) && maxExecutions >= 1);
		if (!validPeriod || !validMax) {
			throw new UnexpectedError(
				`The stored execution limit settings are not valid: periodUnit ${JSON.stringify(periodUnit)}, instanceMaxExecutions ${JSON.stringify(maxExecutions)}`,
			);
		}

		return { periodUnit, maxExecutions };
	}

	private async readSettings({
		escape,
		runQuery,
		parseJson,
	}: MigrationContext): Promise<StoredSettings | null> {
		const rows = await runQuery<Array<{ value: string }>>(
			`SELECT ${escape.columnName('value')} AS value FROM ${escape.tableName('settings')} WHERE ${escape.columnName('key')} = 'features.executionLimits'`,
		);
		if (rows.length === 0) return null;

		const settings = parseJson<unknown>(rows[0].value);
		if (!isRecord(settings)) {
			throw new UnexpectedError('The stored execution limit settings are not a JSON object');
		}

		return settings;
	}

	private async writeSettings({ escape, runQuery }: MigrationContext, settings: StoredSettings) {
		const table = escape.tableName('settings');
		const key = escape.columnName('key');
		const value = escape.columnName('value');

		await runQuery(
			`INSERT INTO ${table} (${key}, ${value}, ${escape.columnName('loadOnStartup')}) VALUES ('features.executionLimits', :value, false) ON CONFLICT (${key}) DO UPDATE SET ${value} = :value`,
			{ value: JSON.stringify(settings) },
		);
	}

	private async insertInstancePolicy(
		{ escape, runQuery }: MigrationContext,
		{ periodUnit, maxExecutions }: InstanceLimits,
	) {
		const id = uuidv7();

		await runQuery(
			`INSERT INTO ${escape.tableName(policyTable)} (${escape.columnName('id')}, ${escape.columnName('name')}, ${escape.columnName('periodUnit')}, ${escape.columnName('maxExecutions')}) VALUES (:id, NULL, :periodUnit, :maxExecutions)`,
			{ id, periodUnit, maxExecutions },
		);
		await runQuery(
			`INSERT INTO ${escape.tableName(scopeAssignmentTable)} (${escape.columnName('policyId')}, ${escape.columnName('scope')}) VALUES (:id, 'instance')`,
			{ id },
		);
	}

	private async readInstancePolicy({
		escape,
		runQuery,
	}: MigrationContext): Promise<(InstanceLimits & { id: string }) | null> {
		const id = escape.columnName('id');
		const policyId = escape.columnName('policyId');
		const periodUnit = escape.columnName('periodUnit');
		const maxExecutions = escape.columnName('maxExecutions');

		const rows = await runQuery<Array<InstanceLimits & { id: string }>>(
			`SELECT policy.${id} AS ${id}, policy.${periodUnit} AS ${periodUnit}, policy.${maxExecutions} AS ${maxExecutions} FROM ${escape.tableName(policyTable)} policy INNER JOIN ${escape.tableName(scopeAssignmentTable)} assignment ON assignment.${policyId} = policy.${id} WHERE assignment.${escape.columnName('scope')} = 'instance'`,
		);

		return rows[0] ?? null;
	}

	private async deleteInstancePolicy({ escape, runQuery }: MigrationContext, policyId: string) {
		await runQuery(
			`DELETE FROM ${escape.tableName(scopeAssignmentTable)} WHERE ${escape.columnName('policyId')} = :policyId`,
			{ policyId },
		);
		await runQuery(
			`DELETE FROM ${escape.tableName(policyTable)} WHERE ${escape.columnName('id')} = :policyId`,
			{ policyId },
		);
	}
}
