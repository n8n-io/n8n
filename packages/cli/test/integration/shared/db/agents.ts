import type { AgentMessage } from '@n8n/agents';
import type { StoredAgentConfig } from '@n8n/api-types';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';

import { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import {
	AgentMessageEntity,
	type AgentMessageOrigin,
} from '@/modules/agents/entities/agent-message.entity';
import { AgentThreadEntity } from '@/modules/agents/entities/agent-thread.entity';
import { Agent, type ProjectAgent } from '@/modules/agents/entities/agent.entity';
import { systemChatMemoryResourceId } from '@/modules/agents/utils/agent-memory-scope';
import { AgentRepository } from '@/modules/agents/repositories/agent.repository';
import { SystemAgentRegistrationService } from '@/modules/agents/system-agents/system-agent-registration.service';
import { ServiceAccountService } from '@/services/service-account.service';

/**
 * Creates a service account with a personal project and returns its id. Every
 * agent needs one in `identityId`. Prefer `createAgent`. Use this only when a
 * test must build the agent row itself.
 */
export async function createAgentIdentity(name = 'Agent'): Promise<string> {
	const { serviceAccount } = await Container.get(ServiceAccountService).create(name);
	return serviceAccount.id;
}

/**
 * Saves a project agent. Pass only the fields the test cares about. Without
 * `identityId`, the agent gets its own new identity.
 */
export async function createAgent(
	overrides: Partial<Agent> & { projectId: string },
): Promise<ProjectAgent> {
	const name = overrides.name ?? 'Test agent';
	// A blank agent name is valid here, but a service account needs one.
	const identityId = overrides.identityId ?? (await createAgentIdentity(name.trim() || 'Agent'));
	return await Container.get(AgentRepository).save(
		Object.assign(new Agent(), { name, ...overrides, identityId }),
	);
}

/** Creates or renames a code-defined instance agent, as on start. */
export async function ensureInstanceAgent(
	id: string,
	name: string,
	config?: StoredAgentConfig,
): Promise<void> {
	await Container.get(SystemAgentRegistrationService).ensureInstanceAgent(id, name, config);
}

/**
 * Saves a session of a user with an instance agent, with its memory thread,
 * as the chat creates them. The agent must exist (`ensureInstanceAgent`).
 */
export async function createAgentSession(session: {
	agentId: string;
	agentName?: string;
	ownerId: string;
	projectId: string;
	accessScope?: AgentExecutionThread['accessScope'];
	title?: string | null;
	parentThreadId?: string | null;
	updatedAt?: Date;
}): Promise<string> {
	const id = randomUUID();
	const dataSource = Container.get(DataSource);
	await dataSource.getRepository(AgentExecutionThread).insert({
		id,
		agentId: session.agentId,
		agentName: session.agentName ?? 'Agent',
		projectId: session.projectId,
		accessScope: session.accessScope ?? 'user',
		ownerId: session.ownerId,
		title: session.title ?? null,
		parentThreadId: session.parentThreadId ?? null,
		...(session.updatedAt && { updatedAt: session.updatedAt }),
	});
	await dataSource.getRepository(AgentThreadEntity).insert({
		id,
		resourceId: systemChatMemoryResourceId(session.ownerId),
		title: null,
		metadata: null,
	});
	return id;
}

/**
 * Saves a message of a session. By default the runtime consumed it when it
 * was created, as for a message that the user sent to an idle chat.
 */
export async function createAgentSessionMessage(message: {
	threadId: string;
	ownerId: string;
	role: string;
	content: AgentMessage;
	id?: string;
	createdAt?: Date;
	/** `null` for a row that the runtime wrote, such as a reply. */
	origin?: AgentMessageOrigin | null;
	/** `null` for an input that the runtime did not consume. */
	modelContextAt?: Date | null;
}): Promise<string> {
	const id = message.id ?? randomUUID();
	const createdAt = message.createdAt ?? new Date();
	const row = Object.assign(new AgentMessageEntity(), {
		id,
		threadId: message.threadId,
		resourceId: systemChatMemoryResourceId(message.ownerId),
		role: message.role,
		type: null,
		content: message.content,
		author: null,
		origin: message.origin === undefined ? { source: 'chat' } : message.origin,
		modelContent: null,
		modelContextAt: message.modelContextAt === undefined ? createdAt : message.modelContextAt,
		createdAt,
		updatedAt: createdAt,
	});
	await Container.get(DataSource).getRepository(AgentMessageEntity).save(row);
	return id;
}

/** Deletes every agent session, with its memory thread and messages. */
export async function deleteAgentSessions(): Promise<void> {
	const dataSource = Container.get(DataSource);
	await dataSource.getRepository(AgentMessageEntity).delete({});
	await dataSource.getRepository(AgentThreadEntity).delete({});
	await dataSource.getRepository(AgentExecutionThread).delete({});
}
