import { isEnvFeatureEnabled } from '@n8n/backend-common';

/**
 * Whether the work for Agents and Skills in Promotions is on. Today it lets package exports
 * carry the exact Skill versions that Agents pin, and the export and import of Skill availability.
 * Promotions can use the same flag for its Agent and Skill steps.
 *
 * Off by default. Set `N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS=true` to turn it on. The flag is
 * temporary, so it is an `N8N_ENV_FEAT_` variable and not a documented `@Env` setting.
 */
export function isAgentSkillPromotionsEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS');
}
