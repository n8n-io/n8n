import { mockLogger } from '@n8n/backend-test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlobalConfig } from '@n8n/config';
import type { PersonRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';

import { AnalyticsDistinctIdResolver } from '../analytics-distinct-id.service';

describe('AnalyticsDistinctIdResolver', () => {
	const personRepository = mock<PersonRepository>();
	const externalHooks = mock<ExternalHooks>();
	const globalConfig = mock<GlobalConfig>({ deployment: { type: 'default' } });
	const person = { id: 'u1', email: 'Ada@Example.com', analyticsDistinctId: null };

	const build = () =>
		new AnalyticsDistinctIdResolver(mockLogger(), globalConfig, externalHooks, personRepository);

	const dashboardAnswers = (distinctId: string | null | undefined) => {
		externalHooks.hasHook.mockReturnValue(true);
		externalHooks.run.mockImplementation(async (_name, args) => {
			const context = (args as [{ distinctId?: string | null }])[0];
			if (distinctId !== undefined) context.distinctId = distinctId;
		});
	};

	beforeEach(() => {
		vi.resetAllMocks();
		globalConfig.deployment.type = 'default';
		personRepository.setAnalyticsDistinctIdIfUnset.mockImplementation(
			async (_id, minted) => minted,
		);
	});

	describe('self-hosted', () => {
		it('mints a UUIDv7 for a person with no id', async () => {
			const id = await build().resolve(person, { isCurrentUserCall: false });

			expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('returns the stored id without a write', async () => {
			const id = await build().resolve(
				{ ...person, analyticsDistinctId: 'stored' },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe('stored');
			expect(personRepository.setAnalyticsDistinctIdIfUnset).not.toHaveBeenCalled();
		});

		it('returns the value that won a race', async () => {
			personRepository.setAnalyticsDistinctIdIfUnset.mockResolvedValue('winner');

			expect(await build().resolve(person, { isCurrentUserCall: false })).toBe('winner');
		});
	});

	describe('cloud', () => {
		beforeEach(() => {
			globalConfig.deployment.type = 'cloud';
		});

		it('returns no id and mints nothing outside a current-user call', async () => {
			expect(await build().resolve(person, { isCurrentUserCall: false })).toBeNull();
			expect(personRepository.setAnalyticsDistinctIdIfUnset).not.toHaveBeenCalled();
		});

		it('replaces the stored id with the dashboard id', async () => {
			dashboardAnswers('dash-id');
			personRepository.replaceAnalyticsDistinctId.mockResolvedValue('replaced');

			const id = await build().resolve(
				{ ...person, analyticsDistinctId: 'old' },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe('dash-id');
			expect(externalHooks.run).toHaveBeenCalledWith('analytics.resolveDistinctId', [
				{ email: 'ada@example.com', distinctId: 'dash-id' },
			]);
		});

		it('keeps the stored id when another person holds the dashboard id', async () => {
			dashboardAnswers('dash-id');
			personRepository.replaceAnalyticsDistinctId.mockResolvedValue('taken');

			const id = await build().resolve(
				{ ...person, analyticsDistinctId: 'old' },
				{ isCurrentUserCall: true },
			);

			expect(id).toBe('old');
		});

		it('mints only after a "not a member" answer', async () => {
			dashboardAnswers(null);

			const id = await build().resolve(person, { isCurrentUserCall: true });

			expect(id).toBeTruthy();
			expect(personRepository.setAnalyticsDistinctIdIfUnset).toHaveBeenCalledTimes(1);
		});

		it.each([
			['the hook leaves the id undefined', () => dashboardAnswers(undefined)],
			['the hook is missing', () => externalHooks.hasHook.mockReturnValue(false)],
			[
				'the hook throws',
				() => {
					externalHooks.hasHook.mockReturnValue(true);
					externalHooks.run.mockRejectedValue(new Error('timeout'));
				},
			],
		])('stores and mints nothing when %s', async (_label, arrange) => {
			arrange();

			expect(await build().resolve(person, { isCurrentUserCall: true })).toBeNull();
			expect(personRepository.setAnalyticsDistinctIdIfUnset).not.toHaveBeenCalled();
			expect(personRepository.replaceAnalyticsDistinctId).not.toHaveBeenCalled();
		});

		it('asks the dashboard at most once a day for each person', async () => {
			dashboardAnswers(null);
			const resolver = build();
			const stored = { ...person, analyticsDistinctId: 'minted' };

			await resolver.resolve(stored, { isCurrentUserCall: true });
			await resolver.resolve(stored, { isCurrentUserCall: true });

			expect(externalHooks.run).toHaveBeenCalledTimes(1);
		});
	});
});
