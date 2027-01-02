import type { ModuleRegistry } from '@n8n/backend-common';
import type { JwtService } from '@n8n/backend-services';
import { mock } from 'vitest-mock-extended';

import type { OAuthClientUsageService } from '@/modules/oauth-server/oauth-client-usage.service';

import { OAuthClientUsageAdapter } from '../oauth-client-usage.adapter';

const use = { userId: 'user-1', clientId: 'client-1', accessToken: 'access-token' };

function setup({ moduleActive = true, jti }: { moduleActive?: boolean; jti?: unknown } = {}) {
	const moduleRegistry = mock<ModuleRegistry>();
	moduleRegistry.isActive.mockImplementation((name) => moduleActive && name === 'oauth-server');
	const usage = mock<OAuthClientUsageService>();
	const jwtService = mock<JwtService>();
	jwtService.decodeUnverified.mockReturnValue({ jti });
	return {
		usage,
		jwtService,
		adapter: new OAuthClientUsageAdapter(moduleRegistry, usage, jwtService),
	};
}

describe('OAuthClientUsageAdapter', () => {
	it('records the use with the token id of the access token', () => {
		const { adapter, usage, jwtService } = setup({ jti: 'token-id-1' });

		adapter.recordUse(use);

		expect(jwtService.decodeUnverified).toHaveBeenCalledWith('access-token');
		expect(usage.recordUse).toHaveBeenCalledWith({ ...use, tokenId: 'token-id-1' });
	});

	it('records nothing for a token without a string token id', () => {
		const { adapter, usage } = setup({ jti: 42 });

		adapter.recordUse(use);

		expect(usage.recordUse).not.toHaveBeenCalled();
	});

	it('records nothing when the token cannot be decoded', () => {
		const { adapter, usage, jwtService } = setup();
		jwtService.decodeUnverified.mockImplementation(() => {
			throw new Error('invalid token');
		});

		expect(() => adapter.recordUse(use)).not.toThrow();
		expect(usage.recordUse).not.toHaveBeenCalled();
	});

	it('records nothing when the OAuth server module is off', () => {
		const { adapter, usage, jwtService } = setup({ moduleActive: false, jti: 'token-id-1' });

		adapter.recordUse(use);

		expect(jwtService.decodeUnverified).not.toHaveBeenCalled();
		expect(usage.recordUse).not.toHaveBeenCalled();
	});
});
