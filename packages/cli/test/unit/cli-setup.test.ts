import { getN8nVersion } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import { Cipher } from 'n8n-core';

import { N8N_VERSION } from '@/constants';

describe('CLI test setup', () => {
	it('registers the CLI version for backend services', () => {
		expect(getN8nVersion()).toBe(N8N_VERSION);
	});

	it('configures the default key provider for the application cipher', async () => {
		const cipher = Container.get(Cipher);
		const encrypted = await cipher.encryptV2('test data');
		expect(await cipher.decryptV2(encrypted)).toBe('test data');
	});
});
