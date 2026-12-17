import { Logger } from '@n8n/backend-common';
import { type OperationContext, ProjectRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import {
	Expression,
	ExpressionEngineError,
	type IDataObject,
	type StandaloneResolver,
} from 'n8n-workflow';

import { withProjectContext } from './claims-context.builder';
import type {
	ProjectInfo,
	ResolvedInstanceRole,
	ResolvedProjectRole,
	ResolvedRoles,
	RoleMappingConfig,
	RoleMappingRule,
	RoleResolverContext,
} from './role-resolver-types';

@Service()
export class RoleResolverService {
	constructor(
		private readonly logger: Logger,
		private readonly projectRepository: ProjectRepository,
	) {}

	async resolveRoles(
		config: RoleMappingConfig,
		context: RoleResolverContext,
		ctx: OperationContext = {},
	): Promise<ResolvedRoles> {
		const projects = await this.collectProjectInfoForRules(config.projectRoleRules, ctx);

		return await Expression.withStandaloneResolver(async (resolve) => ({
			instanceRole: await this.resolveInstanceRole(
				config.instanceRoleRules,
				context,
				config.fallbackInstanceRole,
				resolve,
			),
			projectRoles: await this.resolveProjectRoles(
				config.projectRoleRules,
				context,
				projects,
				resolve,
			),
		}));
	}

	private async collectProjectInfoForRules(
		rules: RoleMappingRule[],
		ctx: OperationContext,
	): Promise<Map<string, ProjectInfo>> {
		const projectIds = [
			...new Set(rules.filter((r) => r.enabled && r.projectId).map((r) => r.projectId as string)),
		];

		if (projectIds.length === 0) {
			return new Map();
		}

		const projects = await this.projectRepository.findTeamProjectInfoByIds(projectIds, ctx);

		const map = new Map<string, ProjectInfo>();
		for (const project of projects) {
			map.set(project.id, {
				id: project.id,
				name: project.name,
				type: project.type,
				description: project.description,
			});
		}
		return map;
	}

	private async resolveInstanceRole(
		rules: RoleMappingRule[],
		context: RoleResolverContext,
		fallback: string,
		resolve: StandaloneResolver,
	): Promise<ResolvedInstanceRole> {
		for (const rule of rules) {
			if (!rule.enabled) continue;
			if (await this.evaluateExpression(rule.expression, context, rule.id, resolve)) {
				return {
					role: rule.role,
					matchedRuleId: rule.id,
					expression: rule.expression,
					isFallback: false,
				};
			}
		}
		return { role: fallback, matchedRuleId: null, expression: null, isFallback: true };
	}

	private async resolveProjectRoles(
		rules: RoleMappingRule[],
		context: RoleResolverContext,
		projects: Map<string, ProjectInfo>,
		resolve: StandaloneResolver,
	): Promise<Map<string, ResolvedProjectRole>> {
		const matched = new Map<string, ResolvedProjectRole>();

		for (const rule of rules) {
			if (!rule.enabled) continue;
			if (!rule.projectId) continue;
			if (matched.has(rule.projectId)) continue;

			const project = projects.get(rule.projectId);
			if (!project) {
				this.logger.warn(
					`Skipping role mapping rule "${rule.id}": project "${rule.projectId}" not found or not a team project`,
				);
				continue;
			}

			const enrichedContext = withProjectContext(context, project);
			if (await this.evaluateExpression(rule.expression, enrichedContext, rule.id, resolve)) {
				matched.set(rule.projectId, {
					projectId: rule.projectId,
					role: rule.role,
					matchedRuleId: rule.id,
					expression: rule.expression,
				});
			}
		}

		return matched;
	}

	private async evaluateExpression(
		expression: string,
		context: RoleResolverContext,
		ruleId: string,
		resolve: StandaloneResolver,
	): Promise<boolean> {
		try {
			const result = await resolve(expression, context as unknown as IDataObject);
			const matched = String(result) === 'true';
			this.logger.debug('Role mapping rule evaluated', {
				ruleId,
				matched,
				resultType: typeof result,
			});
			return matched;
		} catch (error) {
			if (error instanceof ExpressionEngineError) {
				throw error;
			}
			this.logger.warn('Role resolver expression evaluation failed, treating as false', {
				ruleId,
				expression,
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
	}
}
