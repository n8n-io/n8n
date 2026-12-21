import { describe, expect, it } from 'vitest';

import { formatAgentNames, getKnowledgeStorageState } from './knowledgeStorage';

describe('getKnowledgeStorageState', () => {
	it.each([
		{ usedBytes: 0, state: 'ok' },
		{ usedBytes: 89, state: 'ok' },
		{ usedBytes: 90, state: 'near' },
		{ usedBytes: 100, state: 'near' },
		{ usedBytes: 101, state: 'over' },
	])('is $state at $usedBytes of 100 bytes', ({ usedBytes, state }) => {
		expect(getKnowledgeStorageState(usedBytes, 100)).toBe(state);
	});
});

describe('formatAgentNames', () => {
	const i18n = {
		locale: 'en',
		baseText: (
			_key: string,
			{
				interpolate,
				adjustToNumber,
			}: { interpolate: Record<string, string>; adjustToNumber: number },
		) =>
			`${interpolate.names} and ${interpolate.count} more ${adjustToNumber === 1 ? 'agent' : 'agents'}`,
	} as unknown as Parameters<typeof formatAgentNames>[1];
	const names = (count: number) =>
		Array.from({ length: count }, (_, index) => `Agent ${index + 1}`);

	it.each([
		{ count: 1, text: 'Agent 1' },
		{ count: 3, text: 'Agent 1, Agent 2, Agent 3' },
		{ count: 4, text: 'Agent 1, Agent 2, Agent 3 and 1 more agent' },
		{ count: 6, text: 'Agent 1, Agent 2, Agent 3 and 3 more agents' },
	])('formats $count agents', ({ count, text }) => {
		expect(formatAgentNames(names(count), i18n)).toBe(text);
	});
});
