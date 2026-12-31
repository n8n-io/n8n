import { isEnvFeatureEnabled } from '@n8n/backend-common';

/**
 * Enables Skill pins in Agent draft exports and the transfer of Skill availability.
 * When the export uses the published version of an Agent, it keeps the pins even if this flag is off.
 *
 * Off by default. Set `N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS=true` to turn it on. The flag is
 * temporary, so it is an `N8N_ENV_FEAT_` variable and not a documented `@Env` setting.
 */
export function isAgentSkillPromotionsEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_AGENT_SKILL_PROMOTIONS');
}
