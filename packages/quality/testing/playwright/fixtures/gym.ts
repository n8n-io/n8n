import type { GymTenant } from 'n8n-containers/services/gym';

import { test as base } from './base';

export { expect } from './base';

export const test = base.extend<{ gym: GymTenant }>({
	gym: async ({ services }, use) => await services.gym.withTenant(use),
});
