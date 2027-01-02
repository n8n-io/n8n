import { mockDeep } from 'vitest-mock-extended';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { NodeTestHarness } from '@nodes-testing/node-test-harness';

import { Xml } from '../../Xml.node';

describe('Test XML Node', () => {
	new NodeTestHarness().setupTests();
});

describe('Xml Node - options validation', () => {
	const FORBIDDEN_KEYS = ['__proto__', 'constructor', 'prototype'];

	let xmlNode: Xml;
	let mockExecuteFunctions: ReturnType<typeof mockDeep<IExecuteFunctions>>;

	beforeEach(() => {
		xmlNode = new Xml();
		mockExecuteFunctions = mockDeep<IExecuteFunctions>();
		mockExecuteFunctions.getNode.mockReturnValue({
			id: 'xml-node',
			name: 'XML',
			type: 'n8n-nodes-base.xml',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		});
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { data: '<root foo="bar">x</root>' } },
		]);
	});

	const setupGetNodeParameter = (mode: string, options: Record<string, unknown>) => {
		mockExecuteFunctions.getNodeParameter.mockImplementation(
			(parameterName: string, _itemIndex: number, fallbackValue?: unknown) => {
				if (parameterName === 'mode') return mode;
				if (parameterName === 'dataPropertyName') return 'data';
				if (parameterName === 'options') return options;
				return fallbackValue as object;
			},
		);
	};

	describe('attrkey validation', () => {
		test.each(FORBIDDEN_KEYS)(
			'should reject invalid attrkey "%s" in xmlToJson mode',
			async (forbiddenKey) => {
				setupGetNodeParameter('xmlToJson', { attrkey: forbiddenKey, mergeAttrs: false });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Attribute Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);

		test.each(FORBIDDEN_KEYS)(
			'should reject invalid attrkey "%s" in jsonToxml mode',
			async (forbiddenKey) => {
				setupGetNodeParameter('jsonToxml', { attrkey: forbiddenKey });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Attribute Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);

		test.each(FORBIDDEN_KEYS)(
			'should reject non-string attrkey that resolves to "%s"',
			async (forbiddenKey) => {
				setupGetNodeParameter('xmlToJson', { attrkey: [forbiddenKey], mergeAttrs: false });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Attribute Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);
	});

	describe('charkey validation', () => {
		test.each(FORBIDDEN_KEYS)(
			'should reject invalid charkey "%s" in xmlToJson mode',
			async (forbiddenKey) => {
				setupGetNodeParameter('xmlToJson', { charkey: forbiddenKey });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Character Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);

		test.each(FORBIDDEN_KEYS)(
			'should reject invalid charkey "%s" in jsonToxml mode',
			async (forbiddenKey) => {
				setupGetNodeParameter('jsonToxml', { charkey: forbiddenKey });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Character Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);

		test.each(FORBIDDEN_KEYS)(
			'should reject non-string charkey that resolves to "%s"',
			async (forbiddenKey) => {
				setupGetNodeParameter('xmlToJson', { charkey: [forbiddenKey] });

				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					`The "Character Key" option value "${forbiddenKey}" is not allowed`,
				);
				await expect(xmlNode.execute.call(mockExecuteFunctions)).rejects.toThrow(
					NodeOperationError,
				);
			},
		);
	});

	describe('default option behaviour', () => {
		test('should use the parser default attribute key when attrkey option is not set', async () => {
			setupGetNodeParameter('xmlToJson', { mergeAttrs: false, explicitArray: false });
			mockExecuteFunctions.getInputData.mockReturnValue([
				{ json: { data: '<root foo="bar">x</root>' } },
			]);

			const result = await xmlNode.execute.call(mockExecuteFunctions);

			const parsed = result[0][0].json as { root: Record<string, unknown> };
			expect(parsed.root).toHaveProperty('$', { foo: 'bar' });
		});

		test('should use the parser default character key when charkey option is not set', async () => {
			setupGetNodeParameter('xmlToJson', { mergeAttrs: false, explicitArray: false });
			mockExecuteFunctions.getInputData.mockReturnValue([
				{ json: { data: '<root foo="bar">text</root>' } },
			]);

			const result = await xmlNode.execute.call(mockExecuteFunctions);

			const parsed = result[0][0].json as { root: Record<string, unknown> };
			expect(parsed.root).toHaveProperty('_', 'text');
		});
	});

	describe('attrkey and charkey are coerced to a stable string', () => {
		test('should forward the coerced attrkey string to the parser in xmlToJson mode', async () => {
			const statefulAttrkey = (() => {
				let calls = 0;
				return {
					toString: () => (++calls === 1 ? 'safe' : 'changed'),
				};
			})();

			setupGetNodeParameter('xmlToJson', {
				attrkey: statefulAttrkey,
				mergeAttrs: false,
				explicitArray: false,
			});
			mockExecuteFunctions.getInputData.mockReturnValue([
				{ json: { data: '<root foo="bar">x</root>' } },
			]);

			const result = await xmlNode.execute.call(mockExecuteFunctions);

			const parsed = result[0][0].json as { root: Record<string, unknown> };
			expect(parsed.root).toHaveProperty('safe', { foo: 'bar' });
			expect(parsed.root).not.toHaveProperty('changed');
		});

		test('should forward the coerced charkey string to the parser in xmlToJson mode', async () => {
			const statefulCharkey = (() => {
				let calls = 0;
				return {
					toString: () => (++calls === 1 ? 'safe' : 'changed'),
				};
			})();

			setupGetNodeParameter('xmlToJson', {
				charkey: statefulCharkey,
				mergeAttrs: false,
				explicitArray: false,
			});
			mockExecuteFunctions.getInputData.mockReturnValue([
				{ json: { data: '<root foo="bar">text</root>' } },
			]);

			const result = await xmlNode.execute.call(mockExecuteFunctions);

			const parsed = result[0][0].json as { root: Record<string, unknown> };
			expect(parsed.root).toHaveProperty('safe', 'text');
			expect(parsed.root).not.toHaveProperty('changed');
		});

		test('should forward the coerced attrkey string to the builder in jsonToxml mode', async () => {
			const statefulAttrkey = (() => {
				let calls = 0;
				return {
					toString: () => (++calls === 1 ? 'safe' : 'changed'),
				};
			})();

			setupGetNodeParameter('jsonToxml', {
				attrkey: statefulAttrkey,
				headless: true,
			});
			mockExecuteFunctions.getInputData.mockReturnValue([
				{ json: { root: { safe: { foo: 'bar' } } } },
			]);

			const result = await xmlNode.execute.call(mockExecuteFunctions);

			const xml = (result[0][0].json as { data: string }).data;
			expect(xml).toContain('foo="bar"');
			expect(xml).not.toContain('<safe');
			expect(xml).not.toContain('<changed');
		});
	});
});

// Regression tests for NODE-6916: resolve dataPropertyName per item in both modes.
describe('Xml Node - per-item dataPropertyName resolution', () => {
	let xmlNode: Xml;
	let mockExecuteFunctions: ReturnType<typeof mockDeep<IExecuteFunctions>>;

	beforeEach(() => {
		xmlNode = new Xml();
		mockExecuteFunctions = mockDeep<IExecuteFunctions>();
		mockExecuteFunctions.getNode.mockReturnValue({
			id: 'xml-node',
			name: 'XML',
			type: 'n8n-nodes-base.xml',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		});
		mockExecuteFunctions.continueOnFail.mockReturnValue(false);
	});

	const setupGetNodeParameter = (
		mode: string,
		dataPropertyName: string | ((itemIndex: number) => string),
		options: Record<string, unknown> = {},
	) => {
		mockExecuteFunctions.getNodeParameter.mockImplementation(
			(parameterName: string, itemIndex: number, fallbackValue?: unknown) => {
				if (parameterName === 'mode') return mode;
				if (parameterName === 'dataPropertyName') {
					return typeof dataPropertyName === 'function'
						? dataPropertyName(itemIndex)
						: dataPropertyName;
				}
				if (parameterName === 'options') return options;
				return fallbackValue as object;
			},
		);
	};

	test('should convert multiple items using a fixed dataPropertyName in xmlToJson mode', async () => {
		setupGetNodeParameter('xmlToJson', 'data');
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { data: '<first>one</first>' } },
			{ json: { data: '<second>two</second>' } },
		]);

		const result = await xmlNode.execute.call(mockExecuteFunctions);

		expect(result[0].map((item) => item.json)).toEqual([{ first: 'one' }, { second: 'two' }]);
	});

	test('should convert multiple items using a fixed dataPropertyName in jsonToxml mode', async () => {
		setupGetNodeParameter('jsonToxml', 'data', { headless: true });
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { first: 'one' } },
			{ json: { second: 'two' } },
		]);

		const result = await xmlNode.execute.call(mockExecuteFunctions);

		expect(result).toEqual([
			[
				{ json: { data: '<first>one</first>' }, pairedItem: { item: 0 } },
				{ json: { data: '<second>two</second>' }, pairedItem: { item: 1 } },
			],
		]);
	});

	test('should resolve dataPropertyName per item in xmlToJson mode', async () => {
		const propertyNames = ['firstXml', 'secondXml'];
		setupGetNodeParameter('xmlToJson', (itemIndex) => propertyNames[itemIndex]);
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { propertyName: 'firstXml', firstXml: '<first>one</first>' } },
			{ json: { propertyName: 'secondXml', secondXml: '<second>two</second>' } },
		]);

		const result = await xmlNode.execute.call(mockExecuteFunctions);

		expect(result[0].map((item) => item.json)).toEqual([{ first: 'one' }, { second: 'two' }]);
	});

	test('should report the resolved dataPropertyName when missing on a later item in xmlToJson mode', async () => {
		const propertyNames = ['firstXml', 'missingXml'];
		setupGetNodeParameter('xmlToJson', (itemIndex) => propertyNames[itemIndex]);
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { propertyName: 'firstXml', firstXml: '<first>one</first>' } },
			{ json: { propertyName: 'missingXml', secondXml: '<second>two</second>' } },
		]);

		const error = await xmlNode.execute.call(mockExecuteFunctions).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error).toMatchObject({
			message: 'Item has no JSON property called "missingXml"',
			context: { itemIndex: 1 },
		});
	});

	test('should throw a NodeOperationError with the item index when the XML is not valid', async () => {
		setupGetNodeParameter('xmlToJson', 'data');
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { data: '<first>one</first>' } },
			{ json: { data: '<second>two</third>' } },
		]);

		const error = await xmlNode.execute.call(mockExecuteFunctions).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(NodeOperationError);
		expect(error).toMatchObject({
			message: expect.stringContaining('Unexpected close tag'),
			context: { itemIndex: 1 },
		});
	});

	test('should rethrow errors that do not come from the XML conversion unchanged', async () => {
		const unexpectedError = new Error('Unexpected failure');
		setupGetNodeParameter('xmlToJson', () => {
			throw unexpectedError;
		});
		mockExecuteFunctions.getInputData.mockReturnValue([{ json: { data: '<first>one</first>' } }]);

		const error = await xmlNode.execute.call(mockExecuteFunctions).catch((err: unknown) => err);

		expect(error).toBe(unexpectedError);
	});

	test('should resolve dataPropertyName per item in jsonToxml mode', async () => {
		const propertyNames = ['firstXml', 'secondXml'];
		setupGetNodeParameter('jsonToxml', (itemIndex) => propertyNames[itemIndex], {
			headless: true,
		});
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { first: 'one' } },
			{ json: { second: 'two' } },
		]);

		const result = await xmlNode.execute.call(mockExecuteFunctions);

		expect(result).toEqual([
			[
				{ json: { firstXml: '<first>one</first>' }, pairedItem: { item: 0 } },
				{ json: { secondXml: '<second>two</second>' }, pairedItem: { item: 1 } },
			],
		]);
	});
});

describe('Xml Node - continue on fail', () => {
	let xmlNode: Xml;
	let mockExecuteFunctions: ReturnType<typeof mockDeep<IExecuteFunctions>>;

	beforeEach(() => {
		xmlNode = new Xml();
		mockExecuteFunctions = mockDeep<IExecuteFunctions>();
		mockExecuteFunctions.continueOnFail.mockReturnValue(true);
	});

	const setupGetNodeParameter = (mode: string) => {
		mockExecuteFunctions.getNodeParameter.mockImplementation(
			(parameterName: string, _itemIndex: number, fallbackValue?: unknown) => {
				if (parameterName === 'mode') return mode;
				if (parameterName === 'dataPropertyName') return 'data';
				if (parameterName === 'options') return { headless: true };
				return fallbackValue as object;
			},
		);
	};

	test('should return an error item in place of each item that fails in xmlToJson mode', async () => {
		setupGetNodeParameter('xmlToJson');
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { data: '<first>one</first>' } },
			{ json: { data: '<second>two</wrong>' } },
			{ json: { other: 'no XML here' } },
			{ json: { data: '<fourth>four</fourth>' } },
		]);

		const [output] = await xmlNode.execute.call(mockExecuteFunctions);

		expect(output).toHaveLength(4);
		expect(output[0].json).toEqual({ first: 'one' });
		expect(output[1]).toEqual({
			json: { error: expect.stringContaining('Unexpected close tag') },
			pairedItem: { item: 1 },
		});
		expect(output[2]).toEqual({
			json: { error: 'Item has no JSON property called "data"' },
			pairedItem: { item: 2 },
		});
		expect(output[3].json).toEqual({ fourth: 'four' });
	});

	test('should return an error item in place of an item that fails in jsonToxml mode', async () => {
		const circular: IDataObject = {};
		circular.self = circular;
		setupGetNodeParameter('jsonToxml');
		mockExecuteFunctions.getInputData.mockReturnValue([
			{ json: { root: circular } },
			{ json: { second: 'two' } },
		]);

		const [output] = await xmlNode.execute.call(mockExecuteFunctions);

		expect(output).toEqual([
			{ json: { error: expect.any(String) }, pairedItem: { item: 0 } },
			{ json: { data: '<second>two</second>' }, pairedItem: { item: 1 } },
		]);
	});

	test('should not change the input items when an item fails', async () => {
		const items = [{ json: { data: '<first>one</wrong>' } }];
		setupGetNodeParameter('xmlToJson');
		mockExecuteFunctions.getInputData.mockReturnValue(items);

		await xmlNode.execute.call(mockExecuteFunctions);

		expect(items).toEqual([{ json: { data: '<first>one</wrong>' } }]);
	});
});
