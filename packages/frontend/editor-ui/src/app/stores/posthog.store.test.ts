import type { FrontendSettings } from '@n8n/api-types';
import postHogInitStub from '../../../public/static/posthog.init.js?raw';

// The store and its tests are in `@n8n/stores`. This file keeps the test of the shell's
// bootstrap stub, and the settings that `assistant.store.test.ts` imports.

export const DEFAULT_POSTHOG_SETTINGS: FrontendSettings['posthog'] = {
	enabled: true,
	apiHost: 'host',
	apiKey: 'key',
	disableSessionRecording: true,
	debug: false,
	proxy: 'proxy',
};

describe('Posthog store', () => {
	it('queues group calls in the PostHog bootstrap stub', () => {
		const [, queuedMethods = ''] = postHogInitStub.match(/o\s*=\s*'([^']+)'\.split/s) ?? [];

		expect(queuedMethods.split(/\s+/)).toContain('group');
	});
});
