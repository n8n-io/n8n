import { useUserEventTimers } from '../userEvent';

it('advances event timestamps and restores real timers', ({ onTestFinished }) => {
	expect(vi.isFakeTimers()).toBe(false);
	onTestFinished(() => {
		expect(vi.isFakeTimers()).toBe(false);
	});

	const { advanceTimers } = useUserEventTimers();
	const start = Date.now();
	let fired = false;
	setTimeout(() => {
		fired = true;
	}, 100);

	advanceTimers(0);
	expect(Date.now()).toBe(start + 1);
	expect(fired).toBe(false);
	advanceTimers(99);
	expect(fired).toBe(true);
});
