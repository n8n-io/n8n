import type { MigrationContext, ReversibleMigration } from '../migration-types';

const personalOwnerRole = 'project:personalOwner';
const agentOwnerRole = 'project:agentOwner';
const agentGlobalRole = 'global:agent';

/**
 * Gives the service account of each agent the read-only role
 * `project:agentOwner` in its personal project, in place of
 * `project:personalOwner`. Full ownership is now opt-in.
 *
 * `down()` gives full ownership back to every agent account. It does not
 * keep which accounts had opted in, because before this migration all had it.
 */
export class SetAgentPersonalProjectRoleToAgentOwner1796900000001 implements ReversibleMigration {
	async up(context: MigrationContext) {
		await this.ensureAgentOwnerRole(context);
		await this.swapAgentPersonalProjectRole(context, personalOwnerRole, agentOwnerRole);
	}

	async down(context: MigrationContext) {
		await this.swapAgentPersonalProjectRole(context, agentOwnerRole, personalOwnerRole);
	}

	/** Roles sync on start, after migrations. `project_relation.role` has an FK to the role. */
	private async ensureAgentOwnerRole({ escape, runQuery }: MigrationContext) {
		const role = escape.tableName('role');
		await runQuery(
			`INSERT INTO ${role} (${escape.columnName('slug')}, ${escape.columnName('roleType')}, ${escape.columnName('systemRole')}) VALUES ('${agentOwnerRole}', 'project', :systemRole) ON CONFLICT DO NOTHING`,
			{ systemRole: true },
		);
	}

	/**
	 * Changes the role on the personal project of each agent account. The match
	 * uses `project.creatorId`, so a membership in a team project never changes.
	 */
	private async swapAgentPersonalProjectRole(
		{ escape, runQuery }: MigrationContext,
		fromRole: string,
		toRole: string,
	) {
		const t = {
			projectRelation: escape.tableName('project_relation'),
			project: escape.tableName('project'),
			user: escape.tableName('user'),
		};
		const c = {
			id: escape.columnName('id'),
			role: escape.columnName('role'),
			type: escape.columnName('type'),
			userId: escape.columnName('userId'),
			roleSlug: escape.columnName('roleSlug'),
			projectId: escape.columnName('projectId'),
			creatorId: escape.columnName('creatorId'),
		};

		await runQuery(
			`UPDATE ${t.projectRelation} SET ${c.role} = :toRole
			WHERE ${c.role} = :fromRole
			AND ${c.userId} IN (SELECT ${c.id} FROM ${t.user} WHERE ${c.roleSlug} = '${agentGlobalRole}')
			AND ${c.projectId} IN (
				SELECT ${c.id} FROM ${t.project}
				WHERE ${c.type} = 'personal' AND ${c.creatorId} = ${t.projectRelation}.${c.userId}
			)`,
			{ fromRole, toRole },
		);
	}
}
