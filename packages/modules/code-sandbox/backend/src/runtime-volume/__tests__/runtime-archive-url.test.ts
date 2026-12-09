import {
	NoRuntimeArchiveForArchitectureError,
	runtimeArchiveUrl,
	toLoggableUrl,
} from '../runtime-archive-url';

const runtime = { runtime: 'n8n-js', runtimeVersion: '2.50.0-Beta+1' } as const;

describe('runtimeArchiveUrl', () => {
	it.each([
		[
			'x64',
			'https://github.com/n8n-io/n8n/releases/download/n8n%402.50.0-Beta%2B1/code-runtime-n8n-js-2.50.0-beta_1-amd64.tar.gz',
		],
		[
			'arm64',
			'https://github.com/n8n-io/n8n/releases/download/n8n%402.50.0-Beta%2B1/code-runtime-n8n-js-2.50.0-beta_1-arm64.tar.gz',
		],
	] as const)('gives the release archive for %s when no URL is configured', (architecture, url) => {
		expect(runtimeArchiveUrl('', runtime, architecture).href).toBe(url);
	});

	it('fails when the releases have no archive for the architecture', () => {
		const failure = () => runtimeArchiveUrl('', runtime, 's390x');

		expect(failure).toThrow(NoRuntimeArchiveForArchitectureError);
		expect(failure).toThrow(
			'n8n has no code runtime archive for this CPU architecture. Set `N8N_CODE_SANDBOX_JS_RUNTIME_VOLUME_URL`.',
		);
		expect(failure).toThrow(expect.objectContaining({ extra: { architecture: 's390x' } }));
	});

	it('gives the configured URL, also on an architecture without a release archive', () => {
		const url = runtimeArchiveUrl('file:///data/code-runtime.tar.gz', runtime, 's390x');

		expect(url.href).toBe('file:///data/code-runtime.tar.gz');
	});
});

describe('toLoggableUrl', () => {
	it('leaves out the credentials and the query', () => {
		const url = new URL('https://user:secret@mirror.example.com:8443/runtime.tar.gz?token=abc#x');

		expect(toLoggableUrl(url)).toBe('https://mirror.example.com:8443/runtime.tar.gz');
	});

	it('keeps the path of a file URL', () => {
		expect(toLoggableUrl(new URL('file:///data/code-runtime.tar.gz'))).toBe(
			'file:///data/code-runtime.tar.gz',
		);
	});
});
