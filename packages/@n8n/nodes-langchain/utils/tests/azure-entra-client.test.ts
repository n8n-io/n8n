import { createEntraAzureClient } from '../azure-entra-client';

const create = (deployment: string) =>
	createEntraAzureClient({
		endpoint: 'https://resource.openai.azure.com/',
		deployment,
		apiVersion: '2024-02-01',
		tokenProvider: async () => 'token',
		configuration: {},
	});

describe('createEntraAzureClient', () => {
	const originalEnv = process.env;

	beforeEach(() => {
		process.env = { ...originalEnv };
	});

	afterEach(() => {
		process.env = originalEnv;
	});

	it('should address the deployment under the endpoint', () => {
		expect(create('gpt-4o').baseURL).toBe(
			'https://resource.openai.azure.com/openai/deployments/gpt-4o',
		);
	});

	it('should encode the deployment as one path segment', () => {
		expect(create('my dep?x=1#y').baseURL).toBe(
			'https://resource.openai.azure.com/openai/deployments/my%20dep%3Fx%3D1%23y',
		);
	});

	it.each(['..', '../other', 'a/../b', ''])('should refuse the deployment "%s"', (deployment) => {
		expect(() => create(deployment)).toThrow();
	});

	it('should not read an API key from the host environment', () => {
		process.env.AZURE_OPENAI_API_KEY = 'fake-canary-azure-key';

		expect(() => create('gpt-4o')).not.toThrow();
	});
});
