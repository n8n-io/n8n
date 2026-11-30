import { mock } from 'vitest-mock-extended';

import type { LeaseSessionListener } from '../lease-session-manager';
import { fanOutListener } from '../session-listener-fan-out';

describe('fanOutListener', () => {
	it.each(['onSessionStarted', 'onSessionRenewed', 'onSessionLost'] as const)(
		'forwards %s to each listener in order',
		(method) => {
			const first = mock<LeaseSessionListener>();
			const second = mock<LeaseSessionListener>();

			fanOutListener([first, second])[method]('session-1');

			expect(first[method]).toHaveBeenCalledWith('session-1');
			expect(second[method]).toHaveBeenCalledWith('session-1');
			expect(first[method].mock.invocationCallOrder[0]).toBeLessThan(
				second[method].mock.invocationCallOrder[0],
			);
		},
	);
});
