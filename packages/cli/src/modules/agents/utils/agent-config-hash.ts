import type { AgentJsonConfig, AgentIntegrationConfig } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';
import { createHash } from 'node:crypto';

function canonicalizeJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map((item) => canonicalizeJson(item));
	if (!isRecord(value)) return value;

	const sorted: Record<string, unknown> = {};
	for (const key of Object.keys(value).sort()) sorted[key] = canonicalizeJson(value[key]);
	return sorted;
}

function getHash(value: unknown): string {
	return createHash('sha256')
		.update(JSON.stringify(canonicalizeJson(value)))
		.digest('hex');
}

export function getAgentConfigHash(config: AgentJsonConfig): string;
export function getAgentConfigHash(config: null): null;
export function getAgentConfigHash(config: AgentJsonConfig | null): string | null;
export function getAgentConfigHash(config: AgentJsonConfig | null): string | null {
	if (!config) return null;
	return getHash(config);
}

/** Keep pending approvals bound to the same authored definition and tool implementations. */
export function getAgentRuntimeDefinitionHash(
	config: AgentJsonConfig,
	toolCodeByName: Record<string, string> = {},
	integrations: AgentIntegrationConfig[] = [],
): string {
	const routes = [...(config.tools ?? []), ...(config.mcpServers ?? [])];
	const usedIds = new Set(
		routes.flatMap(({ approvalRoute }) =>
			approvalRoute?.type === 'configuration' ? approvalRoute.configurationIds : [],
		),
	);
	const connectedDestinations = (config.hitlConfigurations ?? []).flatMap((destination) =>
		destination.method === 'channel' &&
		usedIds.has(destination.id) &&
		integrations.some(
			(integration) =>
				integration.type === destination.channel &&
				'credentialId' in integration &&
				integration.credentialId === destination.credentialId,
		)
			? [{ type: destination.channel, credentialId: destination.credentialId }]
			: [],
	);
	return getHash({ config, toolCodeByName, integrations: connectedDestinations });
}

export function isSameAgentConfig(a: unknown, b: unknown): boolean {
	return getHash(a) === getHash(b);
}

/** The skills module owns the skill hash, so agents and skills APIs return the same value. */
export { getSkillHash as getAgentSkillHash } from '@n8n/backend-module-skills';
