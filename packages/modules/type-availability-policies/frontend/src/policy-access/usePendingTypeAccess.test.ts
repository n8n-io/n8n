import { describe, expect, it } from 'vitest';

import { usePendingTypeAccess } from './usePendingTypeAccess';

describe('usePendingTypeAccess', () => {
	it('shows a pick until its save settles', () => {
		const { pending, start, settle } = usePendingTypeAccess();
		const change = start('slack', 'deny');

		expect(pending.get('slack')).toEqual({ access: 'deny' });
		settle([['slack', change]]);

		expect(pending.has('slack')).toBe(false);
	});

	it('counts a pick as unsaved until its save settles', () => {
		const { start, settle, isUnsaved } = usePendingTypeAccess();
		expect(isUnsaved('slack')).toBe(false);
		const change = start('slack', 'deny');

		expect(isUnsaved('slack')).toBe(true);
		settle([['slack', change]]);
		expect(isUnsaved('slack')).toBe(false);
	});

	it('leaves a later pick of the same type alone', () => {
		const { pending, start, settle } = usePendingTypeAccess();
		const first = start('slack', 'deny');
		start('slack', 'allow');

		settle([['slack', first]]);

		expect(pending.get('slack')?.access).toBe('allow');
	});
});
