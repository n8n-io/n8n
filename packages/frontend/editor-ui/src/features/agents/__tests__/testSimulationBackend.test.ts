import { describe, expect, it } from 'vitest';

import { readAgentTestSimulationBackend } from '@/features/agents/components/chatMode/testSimulationBackend';

describe('readAgentTestSimulationBackend', () => {
	it.each([
		[{ tools: [], backend: 'gym' }, 'gym'],
		[{ tools: [], backend: 'llm-mock' }, 'llm-mock'],
		[{ tools: [], backend: 'none' }, 'none'],
		// A server before n8n#46756 does not send the field.
		[{ tools: [] }, undefined],
		[{ tools: [], backend: 'real' }, undefined],
		[{ tools: [], backend: '' }, undefined],
		[{ tools: [], backend: null }, undefined],
	])('reads %j as %s', (response, expected) => {
		expect(readAgentTestSimulationBackend(response)).toBe(expected);
	});
});
