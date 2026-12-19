import { UnrecognizedCredentialTypeError } from 'n8n-core';
import type { ICredentialType, INodeProperties, LoadedClass } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CredentialTypes } from '@/credential-types';
import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

describe('CredentialTypes', () => {
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>();

	const credentialTypes = new CredentialTypes(loadNodesAndCredentials);

	const testCredential: LoadedClass<ICredentialType> = {
		sourcePath: '',
		type: mock(),
	};

	loadNodesAndCredentials.getCredential.mockImplementation((credentialType) => {
		if (credentialType === 'testCredential') return testCredential;
		throw new UnrecognizedCredentialTypeError(credentialType);
	});

	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('getByName', () => {
		test('Should throw error when calling invalid credential name', () => {
			expect(() => credentialTypes.getByName('unknownCredential')).toThrowError('c');
		});

		test('Should return correct credential type for valid name', () => {
			expect(credentialTypes.getByName('testCredential')).toStrictEqual(testCredential.type);
		});
	});

	describe('recognizes', () => {
		test('Should recognize credential type that exists in knownCredentials', () => {
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					loadedCredentials: {},
					knownCredentials: { testCredential: mock({ supportedNodes: [] }) },
				} as never) as LoadNodesAndCredentials,
			);

			expect(credentialTypes.recognizes('testCredential')).toBe(true);
		});

		test('Should recognize credential type that exists in loadedCredentials', () => {
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					loadedCredentials: { testCredential },
					knownCredentials: {},
				} as never) as LoadNodesAndCredentials,
			);

			expect(credentialTypes.recognizes('testCredential')).toBe(true);
		});

		test('Should not recognize unknown credential type', () => {
			expect(credentialTypes.recognizes('unknownCredential')).toBe(false);
		});
	});

	describe('getSupportedNodes', () => {
		test('Should return supported nodes for known credential type', () => {
			const supportedNodes = ['node1', 'node2'];
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					knownCredentials: { testCredential: mock({ supportedNodes }) },
				} as never) as LoadNodesAndCredentials,
			);

			expect(credentialTypes.getSupportedNodes('testCredential')).toEqual(supportedNodes);
		});

		test('Should return empty array for unknown credential type supported nodes', () => {
			expect(credentialTypes.getSupportedNodes('unknownCredential')).toBeEmptyArray();
		});
	});

	describe('getParentTypes', () => {
		test('Should return parent types for credential type with extends', () => {
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					knownCredentials: {
						childType: { extends: ['parentType1', 'parentType2'] },
						parentType1: { extends: ['grandparentType'] },
						parentType2: { extends: [] },
						grandparentType: { extends: [] },
					},
				} as never) as LoadNodesAndCredentials,
			);

			const parentTypes = credentialTypes.getParentTypes('childType');
			expect(parentTypes).toContain('parentType1');
			expect(parentTypes).toContain('parentType2');
			expect(parentTypes).toContain('grandparentType');
		});

		test('Should return empty array for credential type without extends', () => {
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					knownCredentials: { testCredential: { extends: [] } },
				} as never) as LoadNodesAndCredentials,
			);

			expect(credentialTypes.getParentTypes('testCredential')).toBeEmptyArray();
		});

		test('Should return empty array for unknown credential type parent types', () => {
			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({
					knownCredentials: {},
				} as never) as LoadNodesAndCredentials,
			);

			expect(credentialTypes.getParentTypes('unknownCredential')).toBeEmptyArray();
		});

		test('Should not mutate the original extends array', () => {
			const knownCredentials = {
				childType: { extends: ['parentType'] },
				parentType: { extends: ['grandparentType'] },
				grandparentType: { extends: [] },
			};

			const credentialTypes = new CredentialTypes(
				mock<LoadNodesAndCredentials>({ knownCredentials } as never) as LoadNodesAndCredentials,
			);

			const originalExtends = knownCredentials.childType.extends;
			const originalLength = originalExtends.length;

			credentialTypes.getParentTypes('childType');
			credentialTypes.getParentTypes('childType');
			credentialTypes.getParentTypes('childType');

			expect(originalExtends).toHaveLength(originalLength);
		});
	});

	describe('getProperties', () => {
		const field = (name: string, label: string, extra: Partial<INodeProperties> = {}) =>
			({ displayName: label, name, type: 'string', default: '', ...extra }) as INodeProperties;

		function typesFrom(
			definitions: Record<string, { extends?: string[]; properties: INodeProperties[] }>,
		) {
			const loader = mock<LoadNodesAndCredentials>();
			loader.getCredential.mockImplementation((name) => {
				if (!(name in definitions)) throw new UnrecognizedCredentialTypeError(name);
				return { sourcePath: '', type: { name, displayName: name, ...definitions[name] } };
			});
			return new CredentialTypes(loader);
		}

		const resolved = (definitions: Parameters<typeof typesFrom>[0], name: string): string[] =>
			typesFrom(definitions)
				.getProperties(name)
				.map(({ name: field, displayName }) => `${field}:${displayName}`)
				.sort();

		it.each<[string, Parameters<typeof typesFrom>[0], string, string[]]>([
			[
				'a property of the type replaces a parent property of the same name',
				{
					parent: { properties: [field('shared', 'Parent'), field('onlyParent', 'Parent')] },
					child: { extends: ['parent'], properties: [field('shared', 'Child')] },
				},
				'child',
				['onlyParent:Parent', 'shared:Child'],
			],
			[
				'several parents merge in the order of `extends`',
				{
					grandparent: { properties: [field('shared', 'Grandparent')] },
					first: { extends: ['grandparent'], properties: [] },
					second: { properties: [field('shared', 'Second')] },
					child: { extends: ['first', 'second'], properties: [] },
				},
				'child',
				['shared:Second'],
			],
			[
				'a root type keeps its own doNotInherit properties',
				{
					root: {
						properties: [field('jwe', 'Own', { doNotInherit: true }), field('plain', 'Own')],
					},
				},
				'root',
				['jwe:Own', 'plain:Own'],
			],
			[
				'a doNotInherit property of a parent is skipped',
				{
					parent: { properties: [field('jwe', 'P', { doNotInherit: true }), field('plain', 'P')] },
					child: { extends: ['parent'], properties: [] },
				},
				'child',
				['plain:P'],
			],
			[
				'a cycle in `extends` ends',
				{
					a: { extends: ['b'], properties: [field('a', 'A')] },
					b: { extends: ['a'], properties: [field('b', 'B')] },
				},
				'a',
				['a:A', 'b:B'],
			],
			[
				'the OAuth token field is added to an OAuth root type',
				{ oAuth2Api: { properties: [field('clientId', 'Client')] } },
				'oAuth2Api',
				['clientId:Client', 'oauthTokenData:oauthTokenData'],
			],
		])('%s', (_label, definitions, name, expected) => {
			expect(resolved(definitions, name)).toEqual(expected);
		});

		it('throws for an unknown type and for an unknown parent', () => {
			const types = typesFrom({ child: { extends: ['missing'], properties: [] } });

			expect(() => types.getProperties('unknown')).toThrow();
			expect(() => types.getProperties('child')).toThrow();
		});
	});
});
