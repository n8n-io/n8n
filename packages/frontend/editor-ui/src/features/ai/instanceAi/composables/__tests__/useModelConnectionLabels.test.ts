import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { useModelConnectionLabels } from '@/features/ai/instanceAi/composables/useModelConnectionLabels';
import { useCredentialsStore } from '@/features/credentials/credentials.store';

const TEXTS: Record<string, string> = {
	'instanceAi.modelConnections.customProvider': 'Custom endpoint',
	'instanceAi.modelConnections.label.withSignIn': '{provider} ({signIn})',
	'instanceAi.modelConnections.meta.providerSignInDetail': '{provider} · {signIn} · {detail}',
	'instanceAi.modelConnections.meta.providerSignIn': '{provider} · {signIn}',
	'instanceAi.modelConnections.meta.providerDetail': '{provider} · {detail}',
	'instanceAi.onboarding.model.signIn.awsKeys': 'Access keys',
	'instanceAi.onboarding.model.apiKey': 'API key',
};

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({
		// The texts and their placeholders are the ones of en.json
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			(TEXTS[key] ?? key).replace(
				/\{(\w+)\}/g,
				(placeholder, name: string) => options?.interpolate?.[name] ?? placeholder,
			),
	}),
}));

const OLD_NAME = 'n8n Assistant model';

describe('useModelConnectionLabels', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		useCredentialsStore().setCredentialTypes([
			{ name: 'groqApi', displayName: 'Groq', properties: [] },
		] as never);
	});

	it.each([
		['a named connection', { name: 'EU production', type: 'aws' }, 'EU production'],
		['an old AWS connection', { name: OLD_NAME, type: 'aws' }, 'Amazon Bedrock (Access keys)'],
		// A provider with one sign-in method needs no method in its label
		['an old Vertex connection', { name: OLD_NAME, type: 'googleVertexAiApi' }, 'Google Vertex AI'],
		[
			'an old custom connection',
			{ name: OLD_NAME, type: 'customModelEndpointApi' },
			'Custom endpoint',
		],
		// The form cannot show this type, so the label is the name of the credential type
		['an old Groq connection', { name: OLD_NAME, type: 'groqApi' }, 'Groq'],
	])('labels %s', (_case, connection, expected) => {
		const { connectionLabel } = useModelConnectionLabels();

		expect(connectionLabel({ id: 'id', ...connection })).toBe(expected);
	});

	it.each([
		[
			{ type: 'azureOpenAiApi', detail: 'eu.services.ai.azure.com' },
			'Microsoft Foundry · API key · eu.services.ai.azure.com',
		],
		[{ type: 'aws', detail: null }, 'Amazon Bedrock · Access keys'],
		[{ type: 'googleVertexAiApi', detail: 'my-project' }, 'Google Vertex AI · my-project'],
		[{ type: 'anthropicApi' }, 'Anthropic'],
	])('describes %o', (connection, expected) => {
		const { connectionDescription } = useModelConnectionLabels();

		expect(connectionDescription({ id: 'id', name: 'Any name', ...connection })).toBe(expected);
	});

	it('gives a new connection the provider label, with a number when the label is taken', () => {
		const { newConnectionName } = useModelConnectionLabels();
		const connections = [
			{ id: '1', name: 'microsoft foundry', type: 'azureOpenAiApi' },
			{ id: '2', name: 'Microsoft Foundry 2', type: 'azureOpenAiApi' },
			// The label of an old connection has its sign-in method, so it does not take the plain label
			{ id: '3', name: OLD_NAME, type: 'aws' },
			{ id: '4', name: OLD_NAME, type: 'googleVertexAiApi' },
		];

		expect(newConnectionName('azure-openai', connections)).toBe('Microsoft Foundry 3');
		expect(newConnectionName('aws-bedrock', connections)).toBe('Amazon Bedrock');
		expect(newConnectionName('google-vertex', connections)).toBe('Google Vertex AI 2');
		expect(newConnectionName('custom', connections)).toBe('Custom endpoint');
	});

	it('supports only the connection types that the model form can show', () => {
		const { isSupportedConnection } = useModelConnectionLabels();

		expect(isSupportedConnection({ id: '1', name: 'A', type: 'awsAssumeRole' })).toBe(true);
		expect(isSupportedConnection({ id: '2', name: 'B', type: 'slackApi' })).toBe(false);
	});
});
