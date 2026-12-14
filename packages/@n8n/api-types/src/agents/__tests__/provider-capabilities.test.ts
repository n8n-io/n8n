import {
	acceptedMimeTypesFromCapabilities,
	getProviderAttachmentCapabilities,
	isAttachmentMediaTypeSupported,
	isAwsBedrockAnthropicModel,
	resolveModelCapabilities,
	resolvePromptCaching,
} from '../provider-capabilities';

describe('acceptedMimeTypesFromCapabilities', () => {
	it('joins every accepted media-type family', () => {
		expect(acceptedMimeTypesFromCapabilities({ image: true, pdf: true, audio: true })).toBe(
			'image/png,image/jpeg,image/gif,image/webp,application/pdf,audio/*',
		);
	});

	it('returns an empty string when nothing is accepted', () => {
		expect(acceptedMimeTypesFromCapabilities({ image: false, pdf: false, audio: false })).toBe('');
	});
});

describe('resolvePromptCaching', () => {
	it('strips (returns undefined) for an unsupported provider regardless of current config', () => {
		expect(resolvePromptCaching(undefined, false)).toBeUndefined();
		expect(resolvePromptCaching({ enabled: true }, false)).toBeUndefined();
		expect(resolvePromptCaching({ enabled: false }, false)).toBeUndefined();
	});

	it('enables OpenAI (capability `true`) by default and keeps an explicit opt-out', () => {
		expect(resolvePromptCaching(undefined, true)).toEqual({ enabled: true });
		expect(resolvePromptCaching({ enabled: true }, true)).toEqual({ enabled: true });
		expect(resolvePromptCaching({ enabled: false }, true)).toEqual({ enabled: false });
	});

	it('drops any Anthropic ttl carried over from a prior config when the capability is plain `true`', () => {
		expect(resolvePromptCaching({ enabled: true, anthropic: { ttl: '5m' } }, true)).toEqual({
			enabled: true,
		});
	});

	it('enables Anthropic (capability `ttl`) by default and keeps an explicit opt-out', () => {
		expect(resolvePromptCaching(undefined, 'ttl')).toEqual({ enabled: true });
		expect(resolvePromptCaching({ enabled: false }, 'ttl')).toEqual({ enabled: false });
	});

	it('preserves an explicit Anthropic ttl across the resolve', () => {
		expect(resolvePromptCaching({ enabled: true, anthropic: { ttl: '5m' } }, 'ttl')).toEqual({
			enabled: true,
			anthropic: { ttl: '5m' },
		});
		expect(resolvePromptCaching({ enabled: false, anthropic: { ttl: '1h' } }, 'ttl')).toEqual({
			enabled: false,
			anthropic: { ttl: '1h' },
		});
	});

	it('does not carry over an empty anthropic sub-object with no ttl', () => {
		expect(resolvePromptCaching({ enabled: true, anthropic: {} }, 'ttl')).toEqual({
			enabled: true,
		});
	});
});
describe('isAttachmentMediaTypeSupported', () => {
	it('lets Mistral models read images, but not PDFs or audio', () => {
		expect(isAttachmentMediaTypeSupported('mistral', 'image/jpeg')).toBe(true);
		expect(isAttachmentMediaTypeSupported('mistral', 'image/png')).toBe(true);
		expect(isAttachmentMediaTypeSupported('mistral', 'image/webp')).toBe(true);
		expect(isAttachmentMediaTypeSupported('mistral', 'image/heic')).toBe(false);
		expect(isAttachmentMediaTypeSupported('mistral', 'application/pdf')).toBe(false);
		expect(isAttachmentMediaTypeSupported('mistral', 'audio/mpeg')).toBe(false);
	});

	it('advertises image types for Mistral in the accepted MIME list', () => {
		expect(acceptedMimeTypesFromCapabilities(getProviderAttachmentCapabilities('mistral'))).toBe(
			'image/png,image/jpeg,image/gif,image/webp',
		);
	});

	it('resolves attachment support by model family for google-vertex models', () => {
		expect(isAttachmentMediaTypeSupported('google-vertex/gemini-4-neon', 'image/png')).toBe(true);
		expect(isAttachmentMediaTypeSupported('google-vertex/gemini-4-neon', 'application/pdf')).toBe(
			true,
		);
		expect(isAttachmentMediaTypeSupported('google-vertex/gemini-4-neon', 'audio/mpeg')).toBe(true);

		expect(isAttachmentMediaTypeSupported('google-vertex/claude-opus-5-5', 'image/png')).toBe(true);
		expect(isAttachmentMediaTypeSupported('google-vertex/claude-opus-5-5', 'application/pdf')).toBe(
			true,
		);
		expect(isAttachmentMediaTypeSupported('google-vertex/claude-opus-5-5', 'audio/mpeg')).toBe(
			false,
		);

		expect(isAttachmentMediaTypeSupported('google-vertex/mistral-medium-3', 'image/png')).toBe(
			true,
		);
		expect(
			isAttachmentMediaTypeSupported('google-vertex/mistral-medium-3', 'application/pdf'),
		).toBe(false);

		expect(isAttachmentMediaTypeSupported('google-vertex/unknown-model', 'image/png')).toBe(false);
		expect(isAttachmentMediaTypeSupported('google-vertex', 'image/png')).toBe(false);
	});
});

describe('resolveModelCapabilities', () => {
	it('resolves direct providers and multi-vendor gateway models through one table', () => {
		expect(resolveModelCapabilities('anthropic/claude-opus-5-5')).toMatchObject({
			thinking: 'budgetTokens',
			promptCaching: 'ttl',
			attachments: { image: true, pdf: true, audio: false },
		});
		expect(resolveModelCapabilities('anthropic.messages/claude-opus-4-8')).toMatchObject({
			thinking: 'budgetTokens',
			promptCaching: 'ttl',
			attachments: { image: true, pdf: true, audio: false },
		});
		expect(resolveModelCapabilities('google-vertex/gemini-4-neon')).toMatchObject({
			thinking: 'reasoningEffort',
			promptCaching: false,
			attachments: { image: true, pdf: true, audio: true },
		});
		expect(resolveModelCapabilities('google-vertex/claude-opus-5-5')).toMatchObject({
			thinking: 'budgetTokens',
			promptCaching: 'ttl',
			attachments: { image: true, pdf: true, audio: false },
		});
		expect(resolveModelCapabilities('google-vertex/mistral-medium-3')).toMatchObject({
			thinking: false,
			promptCaching: false,
			attachments: { image: true, pdf: false, audio: false },
		});
		expect(resolveModelCapabilities('google-vertex/codestral-2')).toMatchObject({
			thinking: false,
			promptCaching: false,
			attachments: { image: false, pdf: false, audio: false },
		});
		expect(resolveModelCapabilities('google-vertex/meta/llama-4-maas')).toMatchObject({
			thinking: false,
			promptCaching: false,
			attachments: { image: false, pdf: false, audio: false },
		});
		expect(resolveModelCapabilities('openrouter/anthropic/claude-sonnet-4.5')).toMatchObject({
			promptCaching: 'ttl',
		});
		expect(resolveModelCapabilities(undefined)).toMatchObject({
			thinking: false,
			promptCaching: false,
			attachments: { image: false, pdf: false, audio: false },
		});
	});

	it.each([
		'aws-bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
		'aws-bedrock/us.anthropic.claude-opus-4-6-v1',
		'aws-bedrock/global.anthropic.claude-sonnet-5-5',
		'aws-bedrock/arn:aws:bedrock:eu-west-1::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0',
		'aws-bedrock/arn:aws:bedrock:eu-west-1:123456789012:inference-profile/eu.anthropic.claude-3-7-sonnet-20250219-v1:0',
	])('resolves Claude capabilities for the Bedrock model %s', (modelId) => {
		expect(resolveModelCapabilities(modelId)).toEqual({
			thinking: 'budgetTokens',
			promptCaching: true,
			webSearch: false,
			providerTools: [],
			attachments: { image: true, pdf: false, audio: false },
		});
	});

	it.each([
		'aws-bedrock/amazon.nova-pro-v1:0',
		'aws-bedrock/meta.llama3-3-70b-instruct-v1:0',
		'aws-bedrock/mistral.mistral-large-2407-v1:0',
		'aws-bedrock/anthropic.claude-3-5-sonnet-20241022-v2:0',
		'aws-bedrock/us.anthropic.claude-3-haiku-20240307-v1:0',
		'aws-bedrock/arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3d4e5f6',
		'aws-bedrock',
	])('resolves the default capabilities for the Bedrock model %s', (modelId) => {
		expect(resolveModelCapabilities(modelId)).toEqual({
			thinking: false,
			promptCaching: false,
			webSearch: false,
			providerTools: [],
			attachments: { image: false, pdf: false, audio: false },
		});
	});

	it('gives a Claude deployment on Foundry the Claude capabilities and other deployments none', () => {
		expect(resolveModelCapabilities('azure-openai/anthropic/my-claude')).toEqual({
			thinking: 'budgetTokens',
			promptCaching: 'ttl',
			webSearch: false,
			providerTools: [],
			attachments: { image: true, pdf: false, audio: false },
		});
		expect(resolveModelCapabilities('azure-openai/gpt-6-luna')).toMatchObject({
			thinking: false,
			promptCaching: false,
			attachments: { image: false, pdf: false, audio: false },
		});
	});

	it('does not treat a Bedrock model name behind another provider as Claude on Bedrock', () => {
		expect(isAwsBedrockAnthropicModel('custom/us.anthropic.claude-sonnet-4-5-20250929-v1:0')).toBe(
			false,
		);
	});

	it('falls back to default capabilities for prototype property names', () => {
		const defaults = {
			thinking: false,
			promptCaching: false,
			webSearch: false,
			providerTools: [],
			attachments: { image: false, pdf: false, audio: false },
		};
		expect(resolveModelCapabilities('constructor/foo')).toEqual(defaults);
		expect(resolveModelCapabilities('toString')).toEqual(defaults);
		expect(resolveModelCapabilities('__proto__/bar')).toEqual(defaults);
	});
});
