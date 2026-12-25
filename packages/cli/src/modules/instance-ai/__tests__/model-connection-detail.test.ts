import { modelConnectionDetail } from '../model-connection-detail';

describe('modelConnectionDetail', () => {
	it.each([
		[
			'azureOpenAiApi',
			{ foundryEndpoint: 'https://eu-resource.services.ai.azure.com/api/projects/p', apiKey: 'k' },
			'eu-resource.services.ai.azure.com',
		],
		[
			'azureEntraCognitiveServicesOAuth2Api',
			{ foundryEndpoint: 'https://us-resource.services.ai.azure.com', clientSecret: 's' },
			'us-resource.services.ai.azure.com',
		],
		['customModelEndpointApi', { url: 'http://127.0.0.1:5810/v1' }, '127.0.0.1:5810'],
		['openAiApi', { url: 'https://gateway.example.com/v1', apiKey: 'k' }, 'gateway.example.com'],
		['anthropicApi', { url: 'https://proxy.example.com', apiKey: 'k' }, 'proxy.example.com'],
		['aws', { region: 'eu-central-1', accessKeyId: 'id' }, 'eu-central-1'],
		['awsAssumeRole', { region: 'us-east-1', roleArn: 'arn' }, 'us-east-1'],
		['googleVertexAiApi', { projectId: 'my-project', project: '__custom__' }, 'my-project'],
		['googleVertexAiApi', { project: 'listed-project' }, 'listed-project'],
	])('reads the detail of a %s connection', (type, data, expected) => {
		expect(modelConnectionDetail(type, data)).toBe(expected);
	});

	it.each([
		['a URL that does not parse', 'azureOpenAiApi', { foundryEndpoint: 'not a url' }],
		['a connection without a URL', 'anthropicApi', { apiKey: 'k' }],
		['a Vertex connection without a project', 'googleVertexAiApi', { project: '__custom__' }],
		['a type without a detail', 'openRouterApi', { url: 'https://openrouter.ai/api/v1' }],
	])('returns null for %s', (_case, type, data) => {
		expect(modelConnectionDetail(type, data)).toBeNull();
	});
});
