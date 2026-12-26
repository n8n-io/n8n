import { agentContextWithConfigOverrides } from '../harness/agent-execution';
import { agentHandler } from '../harness/artifacts/agent-handler';
import type { AgentArtifact } from '../types';

const artifact: AgentArtifact = {
	agentId: 'agent-1',
	config: {
		name: 'Task Agent',
		model: 'anthropic/claude-sonnet-5-5',
		instructions: 'Seed instructions: delete when asked.',
		memory: { enabled: true, storage: 'n8n' },
	},
	skills: {},
};

const context = { rendered: agentHandler.renderArtifact(artifact), artifact };

describe('agentContextWithConfigOverrides', () => {
	it('renders the config the run used, with the overrides merged in', () => {
		const result = agentContextWithConfigOverrides(context, {
			instructions: 'Override instructions: confirm before deleting.',
			memory: { observationalMemory: { enabled: true } },
		});

		expect(result?.rendered).toContain('Override instructions: confirm before deleting.');
		expect(result?.rendered).not.toContain('Seed instructions');
		expect(result?.artifact?.config).toEqual({
			name: 'Task Agent',
			model: 'anthropic/claude-sonnet-5-5',
			instructions: 'Override instructions: confirm before deleting.',
			memory: { enabled: true, storage: 'n8n', observationalMemory: { enabled: true } },
		});
	});

	it('returns the context unchanged without overrides', () => {
		expect(agentContextWithConfigOverrides(context, undefined)).toBe(context);
	});

	it('returns a context without a fetched config unchanged', () => {
		const unfetched = { rendered: '(agent configuration could not be fetched)' };

		expect(agentContextWithConfigOverrides(unfetched, { instructions: 'New' })).toBe(unfetched);
	});
});
