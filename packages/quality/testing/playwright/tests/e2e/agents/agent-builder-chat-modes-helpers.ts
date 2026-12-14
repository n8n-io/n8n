import { nanoid } from 'nanoid';

import type { ApiHelpers } from '../../../services/api-helper';

export const AGENT_BUILDER_CHAT_MODES_STORAGE = {
	N8N_EXPERIMENT_OVERRIDES: JSON.stringify({
		'133_agent_builder_experiment_cohort': 'test-toggle',
		'135_agent_builder_test_toggle': 'toggle-wide',
	}),
};

export const INSTANCE_AI_CHAT_MODES_SETTINGS = {
	'instance-ai': {
		enabled: true,
		setupCompleted: true,
		workflowBuilderAvailable: true,
		// These tests use the legacy composer and chat endpoint.
		assistantAgentEnabled: false,
	},
};

export async function createRunnableAgent(api: ApiHelpers) {
	const project = await api.projects.getMyPersonalProject();
	const name = `Chat modes ${nanoid(6)}`;
	const credential = await api.credentials.createCredential({
		name,
		type: 'anthropicApi',
		data: { apiKey: 'chat-modes-test-key' },
	});
	const agent = await api.agents.create(project.id, {
		name,
		model: 'anthropic/claude-sonnet-4-5',
		credential: credential.id,
		instructions: 'Help answer questions about the project.',
	});
	return { project, agent, name };
}
