import type { ILockService } from '@n8n/backend-common';
import type { Redis } from 'ioredis';
import { mock } from 'vitest-mock-extended';

import { RedisSimulationWorldStore } from '../redis-simulation-world-store';

/** The part of a key that Redis Cluster hashes: the text between the first `{` and the next `}`. */
function hashedPart(key: string): string {
	const start = key.indexOf('{');
	if (start === -1) return key;
	const end = key.indexOf('}', start + 1);
	if (end === -1 || end === start + 1) return key;
	return key.slice(start + 1, end);
}

describe('RedisSimulationWorldStore keys', () => {
	it.each([
		['a prefix without a hash tag', 'n8n', 'u:p:a:t'],
		['a prefix with a hash tag', '{n8n}', 'u:p:a:t'],
	])('puts the world and the claims of one chat in one Cluster slot, with %s', (_, prefix, key) => {
		const store = new RedisSimulationWorldStore(mock<Redis>(), prefix, mock<ILockService>());

		const world = hashedPart(store.worldKey(key));

		expect(hashedPart(store.claimKey(key, 'tc-1'))).toBe(world);
		expect(hashedPart(store.claimKey(key, 'tc-2'))).toBe(world);
		expect(hashedPart(store.generationKey(key))).toBe(world);
		expect(hashedPart(store.saveLostKey(key, 0))).toBe(world);
	});

	it('spreads the chats over the slots when the prefix has no hash tag', () => {
		const store = new RedisSimulationWorldStore(mock<Redis>(), 'n8n', mock<ILockService>());

		expect(hashedPart(store.worldKey('chat-a'))).toBe('chat-a');
		expect(hashedPart(store.worldKey('chat-b'))).toBe('chat-b');
	});
});
