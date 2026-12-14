import type { AgentsConfig } from '../agents.config';
import { isHumanReviewEnabled, setHumanReviewFlagResolver } from '../agents-human-review';

function config(humanReviewEnabled: boolean): AgentsConfig {
	return { humanReviewEnabled } as AgentsConfig;
}

describe('isHumanReviewEnabled', () => {
	afterEach(() => {
		setHumanReviewFlagResolver(undefined);
	});

	it('returns true from the env var and does not call the resolver', async () => {
		const resolver = vi.fn(async () => false);
		setHumanReviewFlagResolver(resolver);

		await expect(isHumanReviewEnabled(config(true))).resolves.toBe(true);
		expect(resolver).not.toHaveBeenCalled();
	});

	it('returns false when the resolver is unset and the env var is off', async () => {
		await expect(isHumanReviewEnabled(config(false))).resolves.toBe(false);
	});

	it('returns true when the resolver returns true and the env var is off', async () => {
		setHumanReviewFlagResolver(async () => true);

		await expect(isHumanReviewEnabled(config(false))).resolves.toBe(true);
	});

	it.each([false, undefined, 'control'])('treats resolver value %s as off', async (value) => {
		setHumanReviewFlagResolver(async () => value);

		await expect(isHumanReviewEnabled(config(false))).resolves.toBe(false);
	});

	it('returns false when the resolver rejects', async () => {
		setHumanReviewFlagResolver(async () => {
			throw new Error('PostHog unavailable');
		});

		await expect(isHumanReviewEnabled(config(false))).resolves.toBe(false);
	});
});
