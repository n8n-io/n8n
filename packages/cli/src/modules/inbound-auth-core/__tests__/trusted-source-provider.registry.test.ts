import type { TrustedSourceProvider } from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import { TrustedSourceProviderRegistry } from '../trusted-source-provider.registry';

const provider = (sourceId: string) => mock<TrustedSourceProvider>({ sourceId });

describe('TrustedSourceProviderRegistry', () => {
	it('starts empty', () => {
		const registry = new TrustedSourceProviderRegistry();

		expect(registry.all()).toEqual([]);
		expect(registry.get('sso')).toBeUndefined();
	});

	it('returns a registered provider by its source id and lists it', () => {
		const registry = new TrustedSourceProviderRegistry();
		const sso = provider('sso');

		registry.register(sso);

		expect(registry.get('sso')).toBe(sso);
		expect(registry.all()).toEqual([sso]);
	});

	it('refuses a second provider for the same source id', () => {
		const registry = new TrustedSourceProviderRegistry();
		registry.register(provider('sso'));

		expect(() => registry.register(provider('sso'))).toThrow('already registered');
	});
});
