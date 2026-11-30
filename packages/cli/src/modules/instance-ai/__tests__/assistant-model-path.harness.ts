/**
 * Builds the Assistant model path for tests: the real settings service turns a
 * saved model connection into a model config, and the real agent runtime and
 * Verify service call the model. Callers pass the `fetch` that reaches the
 * model server, so a test can fake the server or call a real one.
 */
import { Agent, Tool, type ModelConfig } from '@n8n/agents';
import { Logger } from '@n8n/backend-common';
import type { OutboundHttp } from '@n8n/backend-network';
import type { CredentialsFinderService, EventService, TelemetryProxy } from '@n8n/backend-services';
import type { GlobalConfig, InstanceAiConfig } from '@n8n/config';
import type { DbLockService, SettingsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { applyAgentThinking } from '@n8n/instance-ai';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import type { CredentialsService } from '@/credentials/credentials.service';
import type { InstanceCredentialBroker } from '@/credentials/instance-credential-broker';
import type { License } from '@/license';
import type { AiService } from '@/services/ai.service';
import type { SandboxSettingsService } from '@/services/sandbox-settings.service';

import type { InstanceAiCloudBrowserService } from '../browser/instance-ai-cloud-browser.service';
import type { InstanceAiModelService } from '../instance-ai-model.service';
import { InstanceAiSettingsService } from '../instance-ai-settings.service';
import { InstanceAiVerificationService } from '../instance-ai-verification.service';
import type { InstanceAiThreadRepository } from '../repositories/instance-ai-thread.repository';

const globalConfig = {
	instanceAi: {
		model: 'openai/gpt-4',
		modelUrl: '',
		modelApiKey: '',
		n8nSandboxServiceUrl: '',
	} as unknown as InstanceAiConfig,
	deployment: { type: 'default' },
} as unknown as GlobalConfig;

/** A self-hosted settings service with no environment model, as an admin sets it up in the UI. */
export function createSettingsService(): InstanceAiSettingsService {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	Container.set(Logger, logger);
	return new InstanceAiSettingsService(
		globalConfig,
		mock<DbLockService>(),
		mock<SettingsRepository>(),
		mock<AiService>(),
		mock<CredentialsService>(),
		mock<CredentialsFinderService>(),
		mock<InstanceCredentialBroker>(),
		mock<SandboxSettingsService>(),
		mock<EventService>(),
		mock<License>(),
		mock<InstanceAiThreadRepository>(),
		mock<InstanceAiCloudBrowserService>(),
	);
}

/** The Verify service of the settings page, with its outbound transport replaced by `fetch`. */
export function createVerificationService(
	settingsService: InstanceAiSettingsService,
	fetch: typeof globalThis.fetch,
): InstanceAiVerificationService {
	const transport = mock<ReturnType<OutboundHttp['transport']>>();
	transport.asCustomFetch.mockReturnValue(fetch);
	const outboundHttp = mock<OutboundHttp>();
	outboundHttp.transport.mockReturnValue(transport);
	return new InstanceAiVerificationService(
		mock<Logger>(),
		globalConfig,
		settingsService,
		mock<InstanceAiModelService>(),
		outboundHttp,
		mock<TelemetryProxy>(),
	);
}

/**
 * An agent like the Assistant orchestrator: the same thinking settings and one
 * tool. It answers how many workflows the user has, which needs the tool.
 */
export function createToolAgent(modelConfig: ModelConfig, fetch: typeof globalThis.fetch): Agent {
	const listWorkflows = new Tool('list_workflows')
		.description('List the workflows of the user.')
		.input(z.object({}))
		.handler(async () => ({ workflows: ['Daily report'] }));
	const agent = new Agent('assistant-endpoint-test')
		.model(modelConfig)
		.modelFetch(fetch)
		.instructions('Use tools to answer.')
		.tool(listWorkflows)
		.checkpoint('memory');
	applyAgentThinking(agent, modelConfig);
	return agent;
}

export const TOOL_TURN_PROMPT = 'How many workflows do I have? Use the list_workflows tool.';
