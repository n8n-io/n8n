import { buildAgentUserPrompt } from '../agent-user-prompts';
import type { AgentUserContext } from '../agent-user';

const context: AgentUserContext = {
	goal: 'Get the order sent express',
	dataSetup: 'Order #123 ships tomorrow.',
	transcript: [],
	earlierSessions: [],
};

// The prompt that the Agent evals build today. A change here changes how their simulated user behaves.
const PROMPT_WITHOUT_GUIDANCE = [
	'## Goal for this conversation\nGet the order sent express',
	'## World\nOrder #123 ships tomorrow.',
	'## This conversation so far\n(nothing yet)',
	'Write the opening message of this conversation (send_message).',
].join('\n\n');

describe('buildAgentUserPrompt guidance', () => {
	it('keeps the prompt unchanged without guidance', () => {
		expect(buildAgentUserPrompt(context)).toBe(PROMPT_WITHOUT_GUIDANCE);
	});

	it.each([[[]], [['   ', '']]])('has no guidance section for %j', (guidance) => {
		expect(buildAgentUserPrompt({ ...context, guidance })).toBe(PROMPT_WITHOUT_GUIDANCE);
	});

	it('lists each message, and says to use them as intent and never to mention them', () => {
		const prompt = buildAgentUserPrompt({
			...context,
			guidance: ['Where is my order?', 'Make it express please'],
		});

		expect(prompt).toContain('## What the real user said');
		expect(prompt).toContain('- Where is my order?');
		expect(prompt).toContain('- Make it express please');
		expect(prompt).toMatch(/not word for word/i);
		expect(prompt).toMatch(/never mention/i);
	});

	it('puts the guidance after the world and before the conversation so far', () => {
		const prompt = buildAgentUserPrompt({ ...context, guidance: ['Where is my order?'] });

		expect(prompt.indexOf('## World')).toBeLessThan(prompt.indexOf('## What the real user said'));
		expect(prompt.indexOf('## What the real user said')).toBeLessThan(
			prompt.indexOf('## This conversation so far'),
		);
	});
});
