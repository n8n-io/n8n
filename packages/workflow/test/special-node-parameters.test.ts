import type {
	ICredentialType,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from '../src/interfaces';
import {
	applySpecialNodeParameters,
	injectCustomApiCallOptions,
} from '../src/special-node-parameters';

const toNodeType = (nodeType: object) => nodeType as INodeType;

const propertyNames = (nodeType: INodeType) =>
	nodeType.description.properties.map((property) => property.name);

const myString: INodeProperties = {
	displayName: 'My String',
	name: 'myString',
	type: 'string',
	default: '',
};

describe('applySpecialNodeParameters', () => {
	describe('declarative node', () => {
		test('should add the request options', () => {
			const nodeType = toNodeType({ description: { properties: [myString] } });

			applySpecialNodeParameters(nodeType);

			expect(propertyNames(nodeType)).toEqual(['myString', 'requestOptions']);
			const requestOptions = nodeType.description.properties[1];
			expect(requestOptions.options?.map((option) => option.name)).toEqual([
				'batching',
				'allowUnauthorizedCerts',
				'proxy',
				'timeout',
			]);
		});

		test('should merge existing request options, sorted by display name', () => {
			const nodeType = toNodeType({
				description: {
					properties: [
						{
							displayName: 'Request Options',
							name: 'requestOptions',
							type: 'collection',
							default: {},
							options: [{ ...myString, displayName: 'Custom' }],
						},
					],
				},
			});

			applySpecialNodeParameters(nodeType);

			const [requestOptions] = nodeType.description.properties;
			expect(requestOptions.options?.map((option) => option.name)).toEqual([
				'batching',
				'myString',
				'allowUnauthorizedCerts',
				'proxy',
				'timeout',
			]);
		});

		test.each([
			['an execute method', { execute: vi.fn(), description: { properties: [] } }],
			['a trigger method', { trigger: vi.fn(), description: { properties: [] } }],
			['a webhook method', { webhook: vi.fn(), description: { properties: [] } }],
			['a non-main output', { description: { outputs: ['main', 'ai_agent'], properties: [] } }],
		])('should not add the request options to a node with %s', (_, nodeType) => {
			const node = toNodeType(nodeType);

			applySpecialNodeParameters(node);

			expect(node.description.properties).toEqual([]);
		});
	});

	test('should add the poll times first to a polling node', () => {
		const nodeType = toNodeType({ description: { polling: true, properties: [myString] } });

		applySpecialNodeParameters(nodeType);

		expect(propertyNames(nodeType)).toEqual(['pollTimes', 'myString']);
	});

	describe('webhook node', () => {
		test('should add the allowed origins first to the options collection', () => {
			const nodeType = toNodeType({
				webhook: vi.fn(),
				description: {
					supportsCORS: true,
					properties: [
						{
							displayName: 'Options',
							name: 'options',
							type: 'collection',
							default: {},
							options: [myString],
						},
					],
				},
			});

			applySpecialNodeParameters(nodeType);

			const [options] = nodeType.description.properties;
			expect(options.options?.map((option) => option.name)).toEqual(['allowedOrigins', 'myString']);
		});

		test('should add the allowed origins as a parameter when there is no options collection', () => {
			const nodeType = toNodeType({
				webhook: vi.fn(),
				description: { supportsCORS: true, properties: [myString] },
			});

			applySpecialNodeParameters(nodeType);

			expect(propertyNames(nodeType)).toEqual(['myString', 'allowedOrigins']);
		});

		test('should not add the allowed origins without CORS support', () => {
			const nodeType = toNodeType({ webhook: vi.fn(), description: { properties: [myString] } });

			applySpecialNodeParameters(nodeType);

			expect(propertyNames(nodeType)).toEqual(['myString']);
		});
	});
});

describe('injectCustomApiCallOptions', () => {
	const makeNode = (
		credentialName: string,
		version: Partial<INodeTypeDescription> = {},
	): INodeTypeDescription => ({
		name: 'test',
		displayName: 'Test',
		group: ['transform'],
		description: 'Test node',
		version: 1,
		defaults: {},
		inputs: [],
		outputs: ['main'],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				options: [{ name: 'Page', value: 'page' }],
				default: 'page',
			},
		],
		credentials: [{ name: credentialName }],
		...version,
	});

	const makeCredential = (name: string, extendsTypes?: string[]): ICredentialType => ({
		name,
		displayName: name,
		properties: [],
		...(extendsTypes ? { extends: extendsTypes } : {}),
	});

	const injectedOption = { name: 'Custom API Call', value: '__CUSTOM_API_CALL__' };
	const optionsOf = (node: INodeTypeDescription) => node.properties[0].options;

	test('should add the option when a credential extends a base OAuth type', () => {
		const node = makeNode('slackOAuth2Api');

		injectCustomApiCallOptions([node], [makeCredential('slackOAuth2Api', ['oAuth2Api'])]);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
	});

	test('should add the option when a credential has an authenticate field', () => {
		const node = makeNode('exampleApi');
		const credential = { ...makeCredential('exampleApi'), authenticate: { type: 'generic' } };

		injectCustomApiCallOptions([node], [credential as ICredentialType]);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
	});

	test('should follow an extends chain through an intermediate type', () => {
		const node = makeNode('confluenceCloudOAuth2Api');

		injectCustomApiCallOptions(
			[node],
			[
				makeCredential('confluenceCloudOAuth2Api', ['atlassianOAuth2Api']),
				makeCredential('atlassianOAuth2Api', ['oAuth2Api']),
			],
		);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
	});

	test('should not add the option when the chain never reaches a base OAuth type', () => {
		const node = makeNode('someApi');

		injectCustomApiCallOptions(
			[node],
			[makeCredential('someApi', ['intermediateApi']), makeCredential('intermediateApi')],
		);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }]);
	});

	test('should not loop on a cyclic extends chain', () => {
		const node = makeNode('cyclicApi');

		injectCustomApiCallOptions(
			[node],
			[
				makeCredential('cyclicApi', ['otherCyclicApi']),
				makeCredential('otherCyclicApi', ['cyclicApi']),
			],
		);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }]);
	});

	test('should add the option only to the newest version of a node', () => {
		const older = makeNode('slackOAuth2Api', { version: 1, defaultVersion: 2 });
		const newest = makeNode('slackOAuth2Api', { version: 2, defaultVersion: 2 });

		injectCustomApiCallOptions([older, newest], [makeCredential('slackOAuth2Api', ['oAuth2Api'])]);

		expect(optionsOf(older)).toEqual([{ name: 'Page', value: 'page' }]);
		expect(optionsOf(newest)).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
	});

	test('should add the option one time', () => {
		const node = makeNode('slackOAuth2Api');
		const credentials = [makeCredential('slackOAuth2Api', ['oAuth2Api'])];

		injectCustomApiCallOptions([node], credentials);
		injectCustomApiCallOptions([node], credentials);

		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
	});

	test('should report a credential type that it does not know', () => {
		const node = makeNode('unknownApi');
		const onUnknownCredential = vi.fn();

		injectCustomApiCallOptions([node], [], onUnknownCredential);

		expect(onUnknownCredential).toHaveBeenCalledWith(node, 'unknownApi');
		expect(optionsOf(node)).toEqual([{ name: 'Page', value: 'page' }]);
	});
});
