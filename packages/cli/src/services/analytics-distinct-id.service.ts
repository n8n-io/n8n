import { Logger } from '@n8n/backend-common';
import type { NewProjectIdentityProvider } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import { PersonRepository } from '@n8n/db';
import type { Person } from '@n8n/db';
import { Service } from '@n8n/di';
import { v7 as uuidv7 } from 'uuid';

import { ExternalHooks } from '@/external-hooks';

const DASHBOARD_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The same as the flag cache. A replaced id reaches this process within this time. */
const ID_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * Returns the PostHog distinct id of a person.
 *
 * Self-hosted: the stored id, else a minted UUIDv7.
 * Cloud: the dashboard decides the id of an organization member. The mint
 * happens only after the dashboard answers "not a member". With no answer,
 * the resolver stores nothing and mints nothing.
 */
@Service()
export class AnalyticsDistinctIdResolver implements NewProjectIdentityProvider {
	/**
	 * Spike only. The design keeps the time of the last check in `user.settings`.
	 * This map resets at restart, which costs one extra dashboard check.
	 */
	private readonly lastDashboardCheck = new Map<string, number>();

	private readonly idCache = new Map<string, { id: string; expiresAt: number }>();

	constructor(
		private readonly logger: Logger,
		private readonly globalConfig: GlobalConfig,
		private readonly externalHooks: ExternalHooks,
		private readonly personRepository: PersonRepository,
	) {}

	/**
	 * `isCurrentUserCall` is true for login, `GET /rest/login`, owner setup and
	 * invite accept. Only these calls may ask the dashboard.
	 */
	async resolve(
		person: Pick<Person, 'id' | 'email' | 'analyticsDistinctId'>,
		{ isCurrentUserCall }: { isCurrentUserCall: boolean },
	): Promise<string | null> {
		const stored = person.analyticsDistinctId;

		if (!this.isCloud()) return stored ?? (await this.mint(person.id));

		if (stored && !this.dashboardCheckIsDue(person.id, isCurrentUserCall)) return stored;
		if (!isCurrentUserCall) return stored;

		const answer = await this.askDashboard(person.email);
		this.lastDashboardCheck.set(person.id, Date.now());

		if (answer === 'no-answer') return stored;
		if (answer === null) return stored ?? (await this.mint(person.id));
		if (answer === stored) return stored;

		const result = await this.personRepository.replaceAnalyticsDistinctId(person.id, answer);
		if (result === 'taken') {
			this.logger.warn(
				'Analytics id from the dashboard belongs to another user. Keeping the stored id.',
			);
			return stored;
		}
		return answer;
	}

	/**
	 * For callers that hold only a user id, such as event tracking. It never asks
	 * the dashboard. The cache keeps the user lookup off the hot path.
	 */
	async distinctIdForUser(userId: string): Promise<string | null> {
		const cached = this.idCache.get(userId);
		if (cached && cached.expiresAt > Date.now()) return cached.id;

		const person = await this.personRepository.findById(userId);
		if (!person) return null;

		const id = await this.resolve(person, { isCurrentUserCall: false });
		if (id) this.idCache.set(userId, { id, expiresAt: Date.now() + ID_CACHE_TTL_MS });
		return id;
	}

	private isCloud() {
		return this.globalConfig.deployment.type === 'cloud';
	}

	private dashboardCheckIsDue(personId: string, isCurrentUserCall: boolean) {
		if (!isCurrentUserCall) return false;
		const last = this.lastDashboardCheck.get(personId);
		return last === undefined || Date.now() - last > DASHBOARD_CHECK_INTERVAL_MS;
	}

	/** Returns the id, `null` for "not a member", or `'no-answer'`. */
	private async askDashboard(email: string): Promise<string | null | 'no-answer'> {
		if (!this.externalHooks.hasHook('analytics.resolveDistinctId')) return 'no-answer';

		const context: { email: string; distinctId?: string | null } = {
			email: email.toLowerCase(),
		};
		try {
			await this.externalHooks.run('analytics.resolveDistinctId', [context]);
		} catch {
			return 'no-answer';
		}
		return context.distinctId === undefined ? 'no-answer' : context.distinctId;
	}

	/** The database accepts one write. The re-read returns the winner of a race. */
	private async mint(personId: string): Promise<string | null> {
		return await this.personRepository.setAnalyticsDistinctIdIfUnset(personId, uuidv7());
	}
}
