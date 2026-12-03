import { describe, expect, it } from 'vitest';
import { nextTick, ref } from 'vue';

import { usePendingTypeAccess } from './usePendingTypeAccess';

describe('usePendingTypeAccess', () => {
	const setup = (accessVersion: number | undefined) => {
		const version = ref(accessVersion);
		return { version, ...usePendingTypeAccess(() => version.value) };
	};

	it('keeps a saved pick until the access of the version that the save returned arrives', async () => {
		const { version, pending, start, settle } = setup(1);
		const change = start('slack', 'deny');

		settle([['slack', change]], 2);

		expect(pending.get('slack')).toMatchObject({ access: 'deny', savedVersion: 2 });
		version.value = 2;
		await nextTick();
		expect(pending.has('slack')).toBe(false);
	});

	it('tags a pick with its own saved version, not a later one', async () => {
		const { version, pending, start, settle } = setup(1);
		const first = start('slack', 'deny');
		const second = start('notion', 'deny');

		settle([['slack', first]], 2);
		settle([['notion', second]], 3);

		expect(pending.get('slack')?.savedVersion).toBe(2);
		// The access of version 2 settles the first pick, while the second waits for version 3.
		version.value = 2;
		await nextTick();
		expect(pending.has('slack')).toBe(false);
		expect(pending.get('notion')?.savedVersion).toBe(3);
	});

	it('drops the saved picks only for a version newer than each of them, and keeps the unsaved picks', () => {
		const { pending, start, settle, dropSavedBefore } = setup(1);
		settle([['slack', start('slack', 'deny')]], 2);
		settle([['notion', start('notion', 'deny')]], 3);
		start('jira', 'deny');

		dropSavedBefore(3);
		expect([...pending.keys()]).toEqual(['slack', 'notion', 'jira']);

		dropSavedBefore(4);
		expect([...pending.keys()]).toEqual(['jira']);
	});

	it('counts a pick as unsaved until its save returns a version', () => {
		const { start, settle, isUnsaved } = setup(1);
		expect(isUnsaved('slack')).toBe(false);
		const change = start('slack', 'deny');

		expect(isUnsaved('slack')).toBe(true);
		settle([['slack', change]], 2);
		expect(isUnsaved('slack')).toBe(false);
	});

	it('drops a pick when the save did not apply', () => {
		const { pending, start, settle } = setup(1);
		const change = start('slack', 'deny');

		settle([['slack', change]], undefined);

		expect(pending.has('slack')).toBe(false);
	});

	it('drops a pick when the access is already at the saved version', () => {
		const { pending, start, settle } = setup(3);
		const change = start('slack', 'deny');

		settle([['slack', change]], 3);

		expect(pending.has('slack')).toBe(false);
	});

	it('leaves a later pick of the same type alone', () => {
		const { pending, start, settle } = setup(1);
		const first = start('slack', 'deny');
		start('slack', 'allow');

		settle([['slack', first]], undefined);

		expect(pending.get('slack')?.access).toBe('allow');
	});
});
