/**
 * Global test setup file.
 *
 * Provides default mocks for DI infrastructure so test files that call
 * `Container.get(AiConfig)` at module level don't need to set up their own
 * DI mocks unless they need custom behaviour.
 */

import { Tournament } from '@n8n/tournament';
import { Expression } from 'n8n-workflow';

Expression.registerLegacyEvaluator(Tournament);

vi.mock('@n8n/di', () => ({
	Container: {
		get: vi.fn().mockImplementation(() => ({
			openAiDefaultHeaders: {},
		})),
		getOrDefault: vi.fn().mockReturnValue(undefined),
		set: vi.fn(),
		has: vi.fn().mockReturnValue(false),
	},
	Service: () => () => {},
}));

vi.mock('@n8n/config', async () => {
	const actual = await vi.importActual<typeof import('@n8n/config')>('@n8n/config');

	class AiConfig {
		openAiDefaultHeaders: Record<string, string> = {};
	}

	return {
		...actual,
		AiConfig,
	};
});
