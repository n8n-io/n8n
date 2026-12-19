import { MCP_SKILLS_EXTENSION_FLAG } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { InstanceWriteAccessService, PostHogClient } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import type { ApiKeyScope } from '@n8n/permissions';
import { isRecord } from '@n8n/utils/is-record';

import { McpProtectedResource } from './mcp-protected-resource';
import { McpSettingsService } from './mcp.settings.service';
import { type Call, type Operation, scopeAtoms } from './operation';

export type Caller = Pick<Call, 'user' | 'editorScopes' | 'isOperationAvailable'> & {
	scopes: ApiKeyScope[];
};

const knowledgeState = 'get_knowledge_state';

function knowledgeStateOnly({ scope, name }: Operation) {
	return name === knowledgeState || !scopeAtoms(scope).includes('knowledge:read');
}

// This hint only narrows the scopes to check. The catalog validates the route and its input.
function requestedOperation(params: unknown) {
	if (
		!isRecord(params) ||
		typeof params.name !== 'string' ||
		params.name === 'discover_operations'
	) {
		return;
	}
	const args = params.arguments;
	if (params.name.endsWith('_operation') && isRecord(args) && typeof args.name === 'string') {
		return args.name;
	}
	return params.name;
}

@Service()
export class McpAvailability {
	constructor(
		private readonly modules: ModuleRegistry,
		private readonly settings: McpSettingsService,
		private readonly flags: PostHogClient,
		private readonly resource: McpProtectedResource,
	) {}

	private async skills(user: User) {
		if (!this.modules.isActive('skills')) return false;
		const { SkillsGate } = await import('../skills/index.js');
		if (!Container.get(SkillsGate).isEnabled) return false;
		const settings = await this.settings.getSettings();
		if (!settings.mcpAccessEnabled || !settings.skillsEnabled) return false;
		return (await this.flags.getFeatureFlags(user))[MCP_SKILLS_EXTENSION_FLAG] === true;
	}

	private async agents() {
		if (!this.modules.isActive('agents')) return false;
		const { AgentsSettingsService } = await import('../agents/index.js');
		return await Container.get(AgentsSettingsService).getEnabled();
	}

	private async servers() {
		if (!this.modules.isActive('mcp-servers')) return false;
		const { CustomMcpServersGate } = await import('@n8n/backend-module-mcp-servers');
		return await Container.get(CustomMcpServersGate).isEnabled();
	}

	private async knowledge(target?: string): Promise<boolean | 'state'> {
		if (!this.modules.isActive('knowledge') || !this.modules.isActive('agents')) return false;
		if (target === knowledgeState) return 'state';
		const { KnowledgeAvailabilityService } = await import('../knowledge/index.js');
		return (await Container.get(KnowledgeAvailabilityService).isCollectionsEnabled())
			? true
			: 'state';
	}

	async forRequest(body: unknown, caller: Caller): Promise<Caller> {
		if (!isRecord(body) || (body.method !== 'tools/list' && body.method !== 'tools/call')) {
			return caller;
		}

		const target = body.method === 'tools/call' ? requestedOperation(body.params) : undefined;
		const granted = [...caller.scopes, ...(caller.editorScopes ?? [])];
		let tools: Record<string, string[]> | undefined;
		const needs = (domain: string) =>
			granted.some((scope) => {
				if (!scope.startsWith(`${domain}:`)) return false;
				if (!target) return true;
				tools ??= this.resource.getScopeTools();
				return tools[`instance:${scope}`]?.includes(target);
			});

		// A failed optional gate must not disable unrelated tools.
		const check = async <T>(domain: string, read: () => Promise<T>) => {
			try {
				// App bindings and publication also check agent grants.
				const agentBinding =
					domain === 'agent' &&
					(caller.scopes.includes('agent:execute') || caller.scopes.includes('agent:publish')) &&
					needs('app');
				return (agentBinding || needs(domain)) && (await read());
			} catch {
				return false;
			}
		};
		const [skills, agents, servers, knowledge] = await Promise.all([
			check('skill', async () => await this.skills(caller.user)),
			check('agent', async () => await this.agents()),
			check('mcpServer', async () => await this.servers()),
			check('knowledge', async () => await this.knowledge(target)),
		]);
		const scopes = caller.scopes.filter((scope) => {
			if (scope.startsWith('skill:')) return skills;
			if (scope.startsWith('agent:')) return agents;
			return true;
		});
		const editorScopes = caller.editorScopes?.filter((scope) => {
			if (scope.startsWith('mcpServer:')) return servers;
			if (scope.startsWith('knowledge:')) {
				return knowledge === true || (knowledge === 'state' && scope === 'knowledge:read');
			}
			return true;
		});
		const writes = Container.get(InstanceWriteAccessService);
		return {
			...caller,
			scopes,
			editorScopes,
			// The branch can become read-only between discovery and execution.
			isOperationAvailable: (op) =>
				(op.risk === 'read' || !writes.isReadOnly()) &&
				(knowledge !== 'state' || knowledgeStateOnly(op)),
		};
	}
}
