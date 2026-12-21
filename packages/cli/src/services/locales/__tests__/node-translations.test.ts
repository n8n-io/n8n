import type { ICredentialType, INodeProperties, INodeTypeDescription } from 'n8n-workflow';

import {
	DescriptionTranslator,
	NodeTranslator,
	toNodeTranslationFile,
	type CredentialTranslationFile,
} from '../node-translations';

const GMAIL = 'n8n-nodes-base.gmail';

const messageId: INodeProperties = {
	displayName: 'Message ID',
	name: 'messageId',
	type: 'string',
	default: '',
	placeholder: '172ce2c4a72cc243',
	displayOptions: { show: { resource: ['message'] } },
};

const draftId: INodeProperties = {
	...messageId,
	displayName: 'Draft ID',
	displayOptions: { show: { resource: ['draft'] } },
};

const gmail = (properties: INodeProperties[], version = 2) =>
	({
		displayName: 'Gmail',
		name: GMAIL,
		description: 'Consume the Gmail API',
		version,
		defaults: { name: 'Gmail' },
		properties,
	}) as INodeTypeDescription;

const createTranslator = (
	nodeFiles: Record<string, unknown> = {},
	credentialFiles: Record<string, CredentialTranslationFile> = {},
) =>
	new DescriptionTranslator({
		nodes: new Map(
			Object.entries(nodeFiles).map(([type, content]) => [
				type,
				toNodeTranslationFile(content as Record<string, unknown>),
			]),
		),
		credentials: new Map(Object.entries(credentialFiles)),
	});

describe('DescriptionTranslator', () => {
	it('translates the header and the text of a parameter and its options', () => {
		const translator = createTranslator({
			[GMAIL]: {
				header: { displayName: 'Correo Gmail', description: 'Usa la API de Gmail' },
				nodeView: {
					'resource.displayName': 'Recurso',
					'resource.description': 'El recurso',
					'resource.hint': 'Una pista',
					'resource.options.message.displayName': 'Mensaje',
					'resource.options.message.description': 'Un mensaje',
					'resource.options.message.action': 'Obtener un mensaje',
					'messageId.placeholder': 'ID de ejemplo',
				},
			},
		});

		const translated = translator.translateNode(
			gmail([
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					default: 'message',
					description: 'The resource',
					hint: 'A hint',
					options: [
						{
							name: 'Message',
							value: 'message',
							description: 'A message',
							action: 'Get a message',
						},
						{ name: 'Draft', value: 'draft' },
					],
				},
				messageId,
			]),
		);

		expect(translated).toEqual({
			displayName: 'Correo Gmail',
			name: GMAIL,
			description: 'Usa la API de Gmail',
			version: 2,
			defaults: { name: 'Correo Gmail' },
			properties: [
				{
					displayName: 'Recurso',
					englishDisplayName: 'Resource',
					name: 'resource',
					type: 'options',
					default: 'message',
					description: 'El recurso',
					hint: 'Una pista',
					options: [
						{
							name: 'Mensaje',
							value: 'message',
							description: 'Un mensaje',
							action: 'Obtener un mensaje',
						},
						{ name: 'Draft', value: 'draft' },
					],
				},
				{ ...messageId, placeholder: 'ID de ejemplo' },
			],
		});
		expect(translator.getSummary()).toEqual({ unmatchedFiles: [], unmatchedKeys: 0 });
	});

	it('keeps no English label for a label without a translation', () => {
		const translator = createTranslator({
			[GMAIL]: { header: { description: 'Usa la API de Gmail' }, nodeView: {} },
		});

		const translated = translator.translateNode(gmail([messageId]));

		expect(translated).not.toHaveProperty('englishDisplayName');
		expect(translated.properties[0]).not.toHaveProperty('englishDisplayName');
	});

	it('gives priority to the files of the operator, and keeps the English label', () => {
		const packageTranslator = createTranslator({
			[GMAIL]: {
				header: { displayName: 'Correo del paquete', description: 'Texto del paquete' },
				nodeView: {
					'messageId.displayName': 'ID del paquete',
					'messageId.placeholder': 'Ejemplo del paquete',
					'messageId.resource.draft.displayName': 'ID del borrador del paquete',
					'removed.displayName': 'Eliminado',
				},
			},
		});
		const operatorTranslator = createTranslator({
			[GMAIL]: {
				header: { displayName: 'Correo del operador' },
				nodeView: { 'messageId.displayName': 'ID del operador' },
			},
		});

		const translator = new NodeTranslator(packageTranslator, operatorTranslator);

		const translated = translator.translateNode(gmail([messageId, draftId]));

		expect(translated).toEqual({
			displayName: 'Correo del operador',
			name: GMAIL,
			description: 'Texto del paquete',
			version: 2,
			defaults: { name: 'Correo del operador' },
			properties: [
				{
					...messageId,
					displayName: 'ID del operador',
					englishDisplayName: 'Message ID',
					placeholder: 'Ejemplo del paquete',
				},
				// The key of the operator has no resource, and still applies before the key of the package
				{
					...draftId,
					displayName: 'ID del operador',
					englishDisplayName: 'Draft ID',
					placeholder: 'Ejemplo del paquete',
				},
			],
		});
		// The key of the package for drafts counts as used, although the operator hides it
		expect(translator.getSummary()).toEqual({
			unmatchedFiles: [],
			unmatchedKeys: 0,
			unmatchedPackageKeys: 1,
		});
	});

	describe('the default name of a new node', () => {
		const SET = 'n8n-nodes-base.set';
		const editFields: INodeTypeDescription = {
			...gmail([]),
			displayName: 'Edit Fields (Set)',
			name: SET,
			defaults: { name: 'Edit Fields' },
		};

		it('uses the key `defaultName`', () => {
			const translator = createTranslator({
				[GMAIL]: { header: { displayName: 'Correo Gmail', defaultName: 'Correo' } },
				[SET]: { header: { defaultName: 'Editar campos' } },
			});

			expect(translator.translateNode(gmail([])).defaults).toEqual({ name: 'Correo' });
			expect(translator.translateNode(editFields).defaults).toEqual({ name: 'Editar campos' });
			expect(translator.getSummary().unmatchedKeys).toBe(0);
		});

		it('uses the translated node name when the English texts are the same', () => {
			const translator = createTranslator({
				[GMAIL]: { header: { displayName: 'Correo Gmail' } },
			});

			expect(translator.translateNode(gmail([])).defaults).toEqual({ name: 'Correo Gmail' });
		});

		it('stays English without the key when the English texts are different', () => {
			const translator = createTranslator({
				[SET]: { header: { displayName: 'Editar campos (Set)' } },
			});

			expect(translator.translateNode(editFields).defaults).toEqual(editFields.defaults);
		});

		it('stays English for a key with an empty value or a value of a wrong type', () => {
			const translator = createTranslator({
				[GMAIL]: { header: { displayName: 'Correo Gmail', defaultName: '' } },
				[SET]: { header: { defaultName: 5 } },
			});

			expect(translator.translateNode(gmail([])).defaults).toEqual({ name: 'Gmail' });
			expect(translator.translateNode(editFields).defaults).toEqual(editFields.defaults);
		});
	});

	describe('parameters with the same name', () => {
		const labelId: INodeProperties = {
			...messageId,
			displayName: 'Label ID',
			displayOptions: { show: { resource: ['label'] } },
		};
		const labelsOf = (translator: DescriptionTranslator, properties: INodeProperties[]) =>
			translator.translateNode(gmail(properties)).properties.map(({ displayName }) => displayName);

		it('gives each parameter the translation of the key with its resource', () => {
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: {
						'messageId.displayName': 'ID',
						'messageId.resource.message.displayName': 'ID del mensaje',
						'messageId.resource.draft.displayName': 'ID del borrador',
					},
				},
			});

			// The parameter for labels has no key of its own, and uses the key without a resource
			expect(labelsOf(translator, [messageId, draftId, labelId])).toEqual([
				'ID del mensaje',
				'ID del borrador',
				'ID',
			]);
			expect(translator.getSummary()).toEqual({ unmatchedFiles: [], unmatchedKeys: 0 });
		});

		it.each([
			[
				'the key with the resource and the operation',
				['resource.message.operation.get', 'resource.message', 'operation.get', ''],
				'resource.message.operation.get',
			],
			['the key with the resource', ['resource.message', 'operation.get', ''], 'resource.message'],
			['the key with the operation', ['operation.get', ''], 'operation.get'],
			['the key with only the name', [''], ''],
		])('uses %s first', (_case, contexts, expected) => {
			const key = (context: string) =>
				['messageId', context, 'displayName'].filter((part) => part !== '').join('.');
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: Object.fromEntries(contexts.map((context) => [key(context), key(context)])),
				},
			});
			const property: INodeProperties = {
				...messageId,
				displayOptions: { show: { resource: ['message'], operation: ['get'] } },
			};

			expect(labelsOf(translator, [property])).toEqual([key(expected)]);
			// A key that a more specific key hides still matches the parameter
			expect(translator.getSummary().unmatchedKeys).toBe(0);
		});

		it('uses the first resource of a parameter that has a key', () => {
			const property: INodeProperties = {
				...messageId,
				displayOptions: { show: { resource: ['thread', 'message', 'draft'] } },
			};
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: {
						'messageId.resource.draft.displayName': 'ID del borrador',
						'messageId.resource.message.displayName': 'ID del mensaje',
					},
				},
			});

			expect(labelsOf(translator, [property])).toEqual(['ID del mensaje']);
		});

		it('applies the resource of a parameter to its options and to its fields', () => {
			const operation = (resource: string, action: string): INodeProperties => ({
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				default: 'get',
				displayOptions: { show: { resource: [resource] } },
				options: [{ name: 'Get', value: 'get', action }],
			});
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: {
						'operation.options.get.displayName': 'Obtener',
						'operation.resource.draft.options.get.action': 'Obtener un borrador',
						'operation.resource.message.options.get.action': 'Obtener un mensaje',
					},
				},
			});

			const { properties } = translator.translateNode(
				gmail([operation('draft', 'Get a draft'), operation('message', 'Get a message')]),
			);

			expect(properties.map(({ options }) => options)).toEqual([
				[{ name: 'Obtener', value: 'get', action: 'Obtener un borrador' }],
				[{ name: 'Obtener', value: 'get', action: 'Obtener un mensaje' }],
			]);
		});

		it('gives no conflict with a parameter that has the name of a resource or of a key word', () => {
			const parameter = (name: string, displayName: string): INodeProperties => ({
				displayName,
				name,
				type: 'string',
				default: '',
			});
			const resource: INodeProperties = {
				...parameter('resource', 'Resource'),
				type: 'options',
				options: [{ name: 'Draft', value: 'draft' }],
			};
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: {
						'draft.displayName': 'Parámetro borrador',
						'operation.displayName': 'Operación',
						'resource.displayName': 'Recurso',
						'resource.options.draft.displayName': 'Borrador',
						'messageId.resource.draft.displayName': 'ID del borrador',
					},
				},
			});

			const { properties } = translator.translateNode(
				gmail([
					parameter('draft', 'Draft'),
					parameter('operation', 'Operation'),
					resource,
					draftId,
				]),
			);

			expect(properties.map(({ displayName }) => displayName)).toEqual([
				'Parámetro borrador',
				'Operación',
				'Recurso',
				'ID del borrador',
			]);
			expect(properties[2].options).toEqual([{ name: 'Borrador', value: 'draft' }]);
			expect(translator.getSummary().unmatchedKeys).toBe(0);
		});

		it('counts a key with a resource that no parameter has, and a value that is not a string', () => {
			const translator = createTranslator({
				[GMAIL]: {
					nodeView: {
						'messageId.resource.thread.displayName': 'ID del hilo',
						'messageId.displayName': { 'Message ID': 'ID del mensaje' },
					},
				},
			});

			expect(labelsOf(translator, [messageId, draftId])).toEqual(['Message ID', 'Draft ID']);
			expect(translator.getSummary().unmatchedKeys).toBe(2);
		});
	});

	it('translates the fields of a collection and the groups of a fixed collection', () => {
		const translator = createTranslator({
			[GMAIL]: {
				nodeView: {
					'additionalFields.placeholder': 'Añadir campo',
					'additionalFields.options.cc.displayName': 'Con copia',
					'additionalFields.options.format.options.html.displayName': 'Formato HTML',
					'filters.multipleValueButtonText': 'Añadir condición',
					'filters.addOptionalFieldButtonText': 'Añadir opción',
					'filters.options.conditions.displayName': 'Condiciones',
					'filters.options.conditions.values.field.displayName': 'Campo',
				},
			},
		});

		const { properties } = translator.translateNode(
			gmail([
				{
					displayName: 'Additional Fields',
					name: 'additionalFields',
					type: 'collection',
					placeholder: 'Add Field',
					default: {},
					options: [
						{ displayName: 'CC', name: 'cc', type: 'string', default: '' },
						{
							displayName: 'Format',
							name: 'format',
							type: 'options',
							default: 'html',
							options: [{ name: 'HTML', value: 'html' }],
						},
					],
				},
				{
					displayName: 'Filters',
					name: 'filters',
					type: 'fixedCollection',
					default: {},
					typeOptions: {
						multipleValues: true,
						multipleValueButtonText: 'Add Condition',
						addOptionalFieldButtonText: 'Add Option',
					},
					options: [
						{
							displayName: 'Conditions',
							name: 'conditions',
							values: [{ displayName: 'Field', name: 'field', type: 'string', default: '' }],
						},
					],
				},
			]),
		);

		expect(properties).toEqual([
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Añadir campo',
				default: {},
				options: [
					{
						displayName: 'Con copia',
						englishDisplayName: 'CC',
						name: 'cc',
						type: 'string',
						default: '',
					},
					{
						displayName: 'Format',
						name: 'format',
						type: 'options',
						default: 'html',
						options: [{ name: 'Formato HTML', value: 'html' }],
					},
				],
			},
			{
				displayName: 'Filters',
				name: 'filters',
				type: 'fixedCollection',
				default: {},
				typeOptions: {
					multipleValues: true,
					multipleValueButtonText: 'Añadir condición',
					addOptionalFieldButtonText: 'Añadir opción',
				},
				options: [
					{
						displayName: 'Condiciones',
						name: 'conditions',
						values: [
							{
								displayName: 'Campo',
								englishDisplayName: 'Field',
								name: 'field',
								type: 'string',
								default: '',
							},
						],
					},
				],
			},
		]);
		expect(translator.getSummary().unmatchedKeys).toBe(0);
	});

	it('shows a text with expression and message syntax characters as it is written', () => {
		const text = 'Usa {{ $json.id }} | correo@ejemplo.com {n}';
		const translator = createTranslator({
			[GMAIL]: { nodeView: { 'messageId.displayName': text } },
		});

		const { properties } = translator.translateNode(gmail([messageId]));

		expect(properties[0].displayName).toBe(text);
	});

	it('applies one file to all versions and counts a key that no version has', () => {
		const translator = createTranslator({
			[GMAIL]: {
				header: { subtitle: 'Sin uso' },
				nodeView: {
					'messageId.displayName': 'ID del mensaje',
					'labelId.displayName': 'ID de la etiqueta',
					'removed.displayName': 'Eliminado',
					'messageId.placeholder': 42,
				},
			},
		});

		const versionOne = translator.translateNode(gmail([messageId], 1));
		const versionTwo = translator.translateNode(
			gmail([{ ...messageId, displayName: 'Label ID', name: 'labelId' }], 2),
		);

		expect(versionOne.properties[0].displayName).toBe('ID del mensaje');
		expect(versionOne.properties[0].placeholder).toBe('172ce2c4a72cc243');
		expect(versionTwo.properties[0].displayName).toBe('ID de la etiqueta');
		// `header.subtitle`, `removed.displayName`, and `messageId.placeholder` with a value of a wrong type
		expect(translator.getSummary()).toEqual({ unmatchedFiles: [], unmatchedKeys: 3 });
	});

	it('keeps the English text for an empty translation', () => {
		const translator = createTranslator({
			[GMAIL]: { header: { displayName: '' }, nodeView: { 'messageId.displayName': '' } },
		});

		const translated = translator.translateNode(gmail([messageId]));

		expect(translated.displayName).toBe('Gmail');
		expect(translated.properties[0].displayName).toBe('Message ID');
	});

	it('leaves a node type without a file unchanged and reports the files that match no type', () => {
		const translator = createTranslator(
			{ [GMAIL]: { header: { displayName: 'Correo' } }, 'n8n-nodes-base.gmailTool': {} },
			{ slackApi: {} },
		);
		const trigger = { ...gmail([messageId]), name: 'n8n-nodes-base.gmailTrigger' };

		expect(translator.translateNode(trigger)).toBe(trigger);
		expect(translator.getSummary().unmatchedFiles).toEqual([
			'nodes/n8n-nodes-base.gmail.json',
			'nodes/n8n-nodes-base.gmailTool.json',
			'credentials/slackApi.json',
		]);
	});

	it('translates the fields of a credential type and does not change the source', () => {
		const translator = createTranslator(
			{},
			{
				gmailOAuth2: {
					'region.displayName': 'Región',
					'region.description': 'La región de la cuenta',
					'region.options.eu.displayName': 'Europa',
				},
			},
		);
		const credential = {
			name: 'gmailOAuth2',
			displayName: 'Gmail OAuth2 API',
			properties: [
				{
					displayName: 'Region',
					name: 'region',
					type: 'options',
					default: 'eu',
					description: 'The region of the account',
					options: [{ name: 'Europe', value: 'eu' }],
				},
			],
		} as ICredentialType;
		const source = structuredClone(credential);

		expect(translator.translateCredential(credential)).toEqual({
			name: 'gmailOAuth2',
			displayName: 'Gmail OAuth2 API',
			properties: [
				{
					displayName: 'Región',
					englishDisplayName: 'Region',
					name: 'region',
					type: 'options',
					default: 'eu',
					description: 'La región de la cuenta',
					options: [{ name: 'Europa', value: 'eu' }],
				},
			],
		});
		expect(credential).toEqual(source);
		expect(translator.getSummary().unmatchedFiles).toEqual([]);
	});
});
