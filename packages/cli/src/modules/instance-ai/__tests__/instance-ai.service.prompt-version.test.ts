import { resolveOperatorPromptVersion } from '../turn-setup/assistant-turn-environment.factory';

describe('resolveOperatorPromptVersion', () => {
	it.each(['', '   ', undefined])('treats %p as no pin', (configured) => {
		// An empty string must not reach `resolvePromptProfile`: it would be
		// reported as a fallback from an unknown version instead of a clean default.
		expect(resolveOperatorPromptVersion(configured)).toBeUndefined();
	});

	it('trims surrounding whitespace', () => {
		expect(resolveOperatorPromptVersion('  default@1\n')).toBe('default@1');
	});

	it('throws on an unpublished version, so a typo fails the run instead of silently serving the default', () => {
		expect(() => resolveOperatorPromptVersion('missing@1')).toThrow(
			'Unknown Instance AI prompt version',
		);
	});
});
