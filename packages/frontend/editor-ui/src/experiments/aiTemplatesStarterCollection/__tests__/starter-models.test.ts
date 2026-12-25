import { AGENT_WITH_MEMORY } from '../workflows/1_agent_with_memory';
import { AGENT_WITH_TOOLS } from '../workflows/2_agent_with_tools';
import { AGENT_WITH_KNOWLEDGE } from '../workflows/3_agent_with_knowledge';

describe('AI starter collection templates', () => {
	it.each([
		['1_agent_with_memory', AGENT_WITH_MEMORY],
		['2_agent_with_tools', AGENT_WITH_TOOLS],
		['3_agent_with_knowledge', AGENT_WITH_KNOWLEDGE],
	])('%s uses an active OpenAI chat model rather than deprecated IDs', (_name, workflow) => {
		const serialized = JSON.stringify(workflow);
		expect(serialized).toContain('gpt-6.1-terra');
		expect(serialized).not.toMatch(/gpt-4o-mini|gpt-4\.1-mini|gpt-3\.5-turbo|"gpt-4"/);
	});
});
