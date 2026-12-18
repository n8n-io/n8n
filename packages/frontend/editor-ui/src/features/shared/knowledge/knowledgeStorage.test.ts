import { describe, expect, it } from 'vitest';

import { getKnowledgeStorageState } from './knowledgeStorage';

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
