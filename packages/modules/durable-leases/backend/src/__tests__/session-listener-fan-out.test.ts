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

	it.each(['onSessionStarted', 'onSessionRenewed', 'onSessionLost'] as const)(
		'calls every listener on %s when one throws and then rethrows the first error',
		(method) => {
			const failure = new Error('first failed');
			const first = mock<LeaseSessionListener>();
			first[method].mockImplementation(() => {
				throw failure;
			});
			const second = mock<LeaseSessionListener>();
			second[method].mockImplementation(() => {
				throw new Error('second failed');
			});
			const third = mock<LeaseSessionListener>();

			expect(() => fanOutListener([first, second, third])[method]('session-1')).toThrow(failure);

			expect(second[method]).toHaveBeenCalledWith('session-1');
			expect(third[method]).toHaveBeenCalledWith('session-1');
		},
	);
});
