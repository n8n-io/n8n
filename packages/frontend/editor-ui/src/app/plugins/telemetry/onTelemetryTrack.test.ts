import { telemetry } from './index';
import { onTelemetryTrack } from './trackListeners';

describe('onTelemetryTrack', () => {
	it('calls listeners with the event name and properties until they are removed', () => {
		const listener = vi.fn();
		const remove = onTelemetryTrack(listener);

		telemetry.track('User opened nodes panel', { mode: 'trigger' });
		expect(listener).toHaveBeenCalledWith('User opened nodes panel', { mode: 'trigger' });

		remove();
		telemetry.track('User opened nodes panel');
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it('keeps tracking when a listener throws', () => {
		const remove = onTelemetryTrack(() => {
			throw new Error('listener failed');
		});
		const listener = vi.fn();
		const removeSecond = onTelemetryTrack(listener);

		expect(() => telemetry.track('User saved workflow')).not.toThrow();
		expect(listener).toHaveBeenCalledWith('User saved workflow', {});

		remove();
		removeSecond();
	});
});
