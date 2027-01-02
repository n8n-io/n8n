import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';

import { buildProperties, renderNodeFiles } from '../build-properties';
import { N8N_NODE_CONFIG } from '../n8n-node.config';
import type { ApiParameter, OperationRow } from '../types';
import { asDefault, getTag, getWorkflow, parameter, row, workflowId } from './fixtures';

const PARSED_JSON = '={{ typeof $value === "string" ? $value.parseJson() : $value }}';

const build = (...rows: OperationRow[]) => buildProperties(rows, N8N_NODE_CONFIG.spec);

const offsetPaginated = (parameters: ApiParameter[]): OperationRow => ({
	...row('listFolders', { parameters }),
	pagination: 'offset',
});

const named = (properties: INodeProperties[], name: string) =>
	properties.find((property) => property.name === name);

const choicesOf = (property: INodeProperties | undefined) =>
	(property?.options ?? []) as INodePropertyOptions[];

describe('buildProperties', () => {
	it('should give the node a resource selector and each resource an operation selector', () => {
		const properties = build(row('getWorkflow'), row('archiveWorkflow'), getTag);

		expect(
			properties.map((property) => ({
				name: property.name,
				show: property.displayOptions?.show,
				values: choicesOf(property).map((choice) => choice.value),
				default: property.default,
			})),
		).toEqual([
			{ name: 'resource', values: ['tag', 'workflow'], default: 'tag' },
			{
				name: 'operation',
				show: { resource: ['workflow'] },
				values: ['archiveWorkflow', 'getWorkflow'],
				default: 'archiveWorkflow',
			},
			{ name: 'operation', show: { resource: ['tag'] }, values: ['getTag'], default: 'getTag' },
		]);
	});

	it('should send the method and the path, with each path parameter encoded', () => {
		const [, operation] = build(
			row('getWorkflows'),
			row('updateWorkflowTags', {
				method: 'PUT',
				apiPath: '/workflows/{workflowId}/tags',
				parameters: [workflowId],
			}),
		);

		expect(choicesOf(operation).map((choice) => [choice.value, choice.routing?.request])).toEqual([
			['getWorkflows', { method: 'GET', url: '/workflows' }],
			[
				'updateWorkflowTags',
				{
					method: 'PUT',
					url: '=/workflows/{{ toPathSegment($parameter["workflowId"]) }}/tags',
				},
			],
		]);
	});

	it('should make a number path parameter a string field with an empty default', () => {
		const properties = build(
			row('getExecution', {
				apiPath: '/executions/{executionId}',
				parameters: [
					parameter('executionId', {
						location: 'path',
						required: true,
						schema: { type: 'integer', minimum: 1 },
					}),
				],
			}),
		);

		const field = named(properties, 'executionId');
		expect(field).toMatchObject({ type: 'string', default: '' });
		expect(field?.typeOptions).toBeUndefined();
	});

	it('should show a required parameter as a required field and an optional one in Options', () => {
		const properties = build(
			row('createTag', {
				method: 'POST',
				parameters: [
					parameter('name', { location: 'body', required: true }),
					parameter('projectId', { location: 'body' }),
					parameter('dryRun'),
				],
			}),
		);

		expect(named(properties, 'name')).toMatchObject({
			required: true,
			displayOptions: { show: { resource: ['workflow'], operation: ['createTag'] } },
			routing: { send: { type: 'body', property: 'name' } },
		});
		expect(named(properties, 'options')?.options).toEqual([
			expect.objectContaining({
				name: 'dryRun',
				routing: { send: { type: 'query', property: 'dryRun' } },
			}),
			expect.objectContaining({
				name: 'projectId',
				routing: { send: { type: 'body', property: 'projectId' } },
			}),
		]);
	});

	it('should show a required parameter outside Options and without required when a field override sets required to false', () => {
		const properties = build(
			row(
				'updateOtelSettings',
				{
					method: 'PUT',
					parameters: [parameter('exporterHeaders', { location: 'body', required: true })],
				},
				{ exporterHeaders: { required: false } },
			),
		);

		const headers = named(properties, 'exporterHeaders');
		expect(headers).toMatchObject({
			routing: { send: { type: 'body', property: 'exporterHeaders' } },
		});
		expect(headers).not.toHaveProperty('required');
		expect(named(properties, 'options')).toBeUndefined();
	});

	it('should show a topLevel parameter outside Options, without required unless a field override sets it', () => {
		const properties = build({
			...row(
				'createLogStreamingDestination',
				{
					method: 'POST',
					parameters: ['sendHeaders', 'jsonHeaders', 'method'].map((name) =>
						parameter(name, { location: 'body' }),
					),
				},
				{ jsonHeaders: { required: true } },
			),
			topLevel: ['sendHeaders', 'jsonHeaders'],
		});

		expect(named(properties, 'sendHeaders')).not.toHaveProperty('required');
		expect(named(properties, 'sendHeaders')).toMatchObject({
			routing: { send: { type: 'body', property: 'sendHeaders' } },
		});
		expect(named(properties, 'jsonHeaders')).toMatchObject({ required: true });
		expect(choicesOf(named(properties, 'options')).map((option) => option.name)).toEqual([
			'method',
		]);
	});

	it('should add the display conditions of a field override to the generated conditions, and keep the generated ones for the same key', () => {
		const properties = build(
			row(
				'createLogStreamingDestination',
				{ method: 'POST', parameters: [parameter('url', { location: 'body', required: true })] },
				{
					url: {
						displayOptions: { show: { sendHeaders: [true], operation: ['getWorkflow'] } },
					},
				},
			),
		);

		expect(named(properties, 'url')?.displayOptions).toEqual({
			show: {
				sendHeaders: [true],
				resource: ['workflow'],
				operation: ['createLogStreamingDestination'],
			},
		});
	});

	it('should send a field with a request property to that path in the body', () => {
		const properties = build(
			row('addUsersToProject', {
				method: 'POST',
				parameters: [
					parameter('userId', {
						location: 'body',
						required: true,
						property: 'relations[0].userId',
					}),
				],
			}),
		);

		expect(named(properties, 'userId')?.routing).toEqual({
			send: { type: 'body', property: 'relations[0].userId' },
		});
	});

	it('should send null for an empty nullable string field that is required or has a minimum length, and the value for other optional ones', () => {
		const properties = build(
			row('updateSkill', {
				method: 'PUT',
				parameters: [
					parameter('projectId', {
						location: 'body',
						required: true,
						schema: { type: 'string', nullable: true },
					}),
					parameter('folderId', {
						location: 'body',
						schema: { type: 'string', nullable: true, minLength: 1 },
					}),
					parameter('description', {
						location: 'body',
						schema: { type: 'string', nullable: true },
					}),
				],
			}),
		);

		expect(named(properties, 'projectId')?.routing).toEqual({
			send: { type: 'body', property: 'projectId', value: '={{ $value || null }}' },
		});
		const options = named(properties, 'options')?.options as INodeProperties[];
		expect(named(options, 'folderId')?.routing).toEqual({
			send: { type: 'body', property: 'folderId', value: '={{ $value || null }}' },
		});
		expect(named(options, 'description')?.routing).toEqual({
			send: { type: 'body', property: 'description' },
		});
	});

	it('should send a header field in Options as a request header with the header name', () => {
		const properties = build(
			row('createWorkflow', {
				method: 'POST',
				parameters: [
					parameter('idempotencyKey', { location: 'header', property: 'Idempotency-Key' }),
				],
			}),
		);

		expect(named(properties, 'options')?.options).toEqual([
			expect.objectContaining({
				name: 'idempotencyKey',
				type: 'string',
				routing: { request: { headers: { 'Idempotency-Key': '={{ $value || undefined }}' } } },
			}),
		]);
	});

	it('should send a request body that is not an object as the whole body', () => {
		const properties = build(
			row('updateWorkflowTags', {
				method: 'PUT',
				parameters: [
					parameter('body', {
						location: 'wholeBody',
						required: true,
						schema: { type: 'array', items: { type: 'object' } },
					}),
				],
			}),
		);

		expect(named(properties, 'body')).toMatchObject({
			type: 'json',
			default: '[]',
			routing: { request: { body: PARSED_JSON } },
		});
	});

	it('should start the body as a list when the fields go to the first list element', () => {
		const properties = build(
			row('createUser', {
				method: 'POST',
				apiPath: '/users',
				parameters: [
					parameter('email', { location: 'body', property: '[0].email', required: true }),
					parameter('role', { location: 'body', property: '[0].role' }),
				],
			}),
		);

		expect(choicesOf(named(properties, 'operation'))[0].routing?.request).toEqual({
			method: 'POST',
			url: '/users',
			body: [],
		});
		expect(named(properties, 'email')?.routing).toEqual({
			send: { type: 'body', property: '[0].email' },
		});
	});

	describe('a body with variants', () => {
		const ofVariant = (values: string[]) => ({ property: 'type', values });
		const unionRow = () =>
			row('createDestination', {
				method: 'POST',
				parameters: [
					parameter('type', {
						location: 'body',
						required: true,
						schema: { type: 'string', enum: ['webhook', 'sentry'], default: 'webhook' },
					}),
					parameter('url', { location: 'body', required: true, variantOf: ofVariant(['webhook']) }),
					parameter('method', { location: 'body', variantOf: ofVariant(['webhook']) }),
					parameter('label', { location: 'body' }),
					parameter('dsn', { location: 'body', required: true, variantOf: ofVariant(['sentry']) }),
				],
			});
		const showOf = (property?: INodeProperties) => {
			const { resource, operation, ...rest } = property?.displayOptions?.show ?? {};
			return rest;
		};

		it('should give the discriminator a dropdown of the variants with the first one as default', () => {
			const type = named(build(unionRow()), 'type');

			expect(type).toMatchObject({ type: 'options', required: true, default: 'webhook' });
			expect(choicesOf(type).map((choice) => choice.value)).toEqual(['sentry', 'webhook']);
			expect(type?.routing).toEqual({ send: { type: 'body', property: 'type' } });
		});

		it('should show the required fields of a variant only for that variant', () => {
			const properties = build(unionRow());

			expect(showOf(named(properties, 'url'))).toEqual({ type: ['webhook'] });
			expect(showOf(named(properties, 'dsn'))).toEqual({ type: ['sentry'] });
			expect(named(properties, 'url')?.required).toBe(true);
		});

		it('should give each variant an Options collection with its own and the shared optional fields', () => {
			const collections = build(unionRow()).filter((property) => property.name === 'options');

			expect(
				collections.map((collection) => ({
					show: showOf(collection),
					options: (collection.options as INodeProperties[]).map((option) => option.name),
				})),
			).toEqual([
				{ show: { type: ['webhook'] }, options: ['label', 'method'] },
				{ show: { type: ['sentry'] }, options: ['label'] },
			]);
		});

		it('should give variants with the same optional fields one Options collection for every variant', () => {
			const collections = build(
				row('createDestination', {
					method: 'POST',
					parameters: [
						parameter('type', {
							location: 'body',
							required: true,
							schema: { type: 'string', enum: ['webhook', 'sentry'], default: 'webhook' },
						}),
						parameter('url', {
							location: 'body',
							required: true,
							variantOf: ofVariant(['webhook']),
						}),
						parameter('label', { location: 'body' }),
					],
				}),
			).filter((property) => property.name === 'options');

			expect(collections).toHaveLength(1);
			expect(showOf(collections[0])).toEqual({});
		});

		it('should give no Options collection to a variant without optional fields', () => {
			const collections = build(
				row('createDestination', {
					method: 'POST',
					parameters: [
						parameter('type', {
							location: 'body',
							required: true,
							schema: { type: 'string', enum: ['webhook', 'sentry'], default: 'webhook' },
						}),
						parameter('method', { location: 'body', variantOf: ofVariant(['webhook']) }),
					],
				}),
			).filter((property) => property.name === 'options');

			expect(collections.map(showOf)).toEqual([{ type: ['webhook'] }]);
		});
	});

	it('should give a paginated operation Return All and a Limit of at least 1, and send its query on each page', () => {
		const [, operation, returnAll, limit, collection] = build(
			row('getWorkflows', {
				paginated: true,
				parameters: [
					parameter('limit', { schema: { type: 'number', default: 100, maximum: 250 } }),
					parameter('name'),
				],
			}),
		);

		expect(choicesOf(operation)[0].routing?.output).toEqual({
			postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
		});
		expect(returnAll).toMatchObject({ name: 'returnAll', type: 'boolean', default: false });
		expect(returnAll.routing).toEqual({
			send: { paginate: '={{ $value }}' },
			operations: {
				pagination: {
					type: 'generic',
					properties: {
						continue: '={{ !!$response.body?.nextCursor }}',
						request: {
							qs: {
								limit: '={{ $request.qs?.["limit"] }}',
								name: '={{ $request.qs?.["name"] }}',
								cursor: '={{ $response.body?.nextCursor }}',
							},
						},
					},
				},
			},
		});
		expect(limit).toMatchObject({
			name: 'limit',
			default: 100,
			description: 'Max number of results to return',
			typeOptions: { minValue: 1, maxValue: 250 },
			displayOptions: { show: { returnAll: [false] } },
		});
		expect(collection.options).toEqual([expect.objectContaining({ name: 'name' })]);
	});

	it('should keep a limit minimum from the spec that is above 1', () => {
		const [, , , limit] = build(
			row('getWorkflows', {
				paginated: true,
				parameters: [parameter('limit', { schema: { type: 'number', default: 100, minimum: 10 } })],
			}),
		);

		expect(limit.typeOptions).toEqual({ minValue: 10 });
	});

	it('should start a limit at 1 when the spec excludes a minimum of 0', () => {
		const [, , , limit] = build(
			row('getWorkflows', {
				paginated: true,
				parameters: [
					parameter('limit', {
						schema: { type: 'integer', default: 100, minimum: 0, exclusiveMinimum: true },
					}),
				],
			}),
		);

		expect(limit.typeOptions).toEqual({ minValue: 1 });
	});

	it('should set the minimum and the default of an integer field above an excluded minimum', () => {
		const properties = build(
			row('updateRateLimitSettings', {
				method: 'PUT',
				parameters: [
					parameter('windowSeconds', {
						location: 'body',
						required: true,
						schema: { type: 'integer', minimum: 0, exclusiveMinimum: true },
					}),
				],
			}),
		);

		expect(named(properties, 'windowSeconds')).toMatchObject({
			type: 'number',
			default: 1,
			typeOptions: { minValue: 1 },
		});
	});

	it('should keep an excluded minimum of a decimal field as the minimum and the default', () => {
		const properties = build(
			row('updateSampling', {
				method: 'PUT',
				parameters: [
					parameter('sampleRate', {
						location: 'body',
						required: true,
						schema: { type: 'number', minimum: 0, exclusiveMinimum: true },
					}),
				],
			}),
		);

		expect(named(properties, 'sampleRate')).toMatchObject({
			type: 'number',
			default: 0,
			typeOptions: { minValue: 0 },
		});
	});

	it('should show a required limit of a paginated operation once, as a required field, when Return All is off', () => {
		const properties = build(
			row('getWorkflows', {
				paginated: true,
				parameters: [parameter('limit', { required: true, schema: { type: 'number' } })],
			}),
		);

		expect(properties.filter((property) => property.name === 'limit')).toEqual([
			expect.objectContaining({
				required: true,
				displayOptions: { show: expect.objectContaining({ returnAll: [false] }) },
			}),
		]);
	});

	it('should give an operation with offset pagination Return All that pages with skip and take, a number Limit from 1 that sends a string take, and no skip field', () => {
		const [, operation, returnAll, limit, collection] = build(
			offsetPaginated([parameter('skip'), parameter('take'), parameter('sortBy')]),
		);

		expect(choicesOf(operation)[0].routing?.output).toEqual({
			postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }],
		});
		expect(returnAll).toMatchObject({ name: 'returnAll', type: 'boolean', default: false });
		expect(returnAll.routing).toEqual({
			send: { paginate: '={{ $value }}' },
			operations: {
				pagination: {
					type: 'offset',
					properties: {
						limitParameter: 'take',
						offsetParameter: 'skip',
						pageSize: 100,
						type: 'query',
					},
				},
			},
		});
		expect(limit).toMatchObject({
			displayName: 'Limit',
			name: 'take',
			type: 'number',
			default: 1,
			description: 'Max number of results to return',
			typeOptions: { minValue: 1 },
			routing: { send: { type: 'query', property: 'take' } },
			displayOptions: { show: { returnAll: [false] } },
		});
		expect(collection.options).toEqual([expect.objectContaining({ name: 'sortBy' })]);
	});

	it('should ask for pages of the take maximum when it is below 100', () => {
		const [, , returnAll] = build(
			offsetPaginated([
				parameter('skip'),
				parameter('take', { schema: { type: 'integer', maximum: 50 } }),
			]),
		);

		expect(returnAll.routing?.operations?.pagination).toMatchObject({
			properties: { pageSize: 50 },
		});
	});

	it('should give each schema type a node field', () => {
		const properties = build(
			row('createWorkflow', {
				method: 'POST',
				parameters: [
					parameter('flag', {
						schema: { type: 'string', enum: ['false', 'true'], default: 'true' },
					}),
					parameter('status', { schema: { type: 'string', enum: ['new', 'done'] } }),
					parameter('role', {
						schema: {
							anyOf: [
								{ type: 'string', enum: ['project:admin', 'project:viewer'] },
								{ type: 'string', minLength: 1 },
							],
						},
					}),
					parameter('name', { schema: { type: 'string', format: 'uuid' } }),
					parameter('since', { schema: { type: 'string', format: 'date-time' } }),
					parameter('count', { schema: { type: 'integer', default: 5, maximum: 10 } }),
					parameter('page', { schema: { type: 'integer', minimum: 1 } }),
					parameter('active', { schema: { type: 'boolean' } }),
					parameter('categories', {
						schema: { type: 'array', items: { type: 'string', enum: ['nodes', 'database'] } },
					}),
					parameter('nodes', { schema: { type: 'array', items: { type: 'object' } } }),
					parameter('settings', { schema: { anyOf: [{ type: 'string' }, { type: 'object' }] } }),
				].map((field) => ({ ...field, required: true })),
			}),
		);

		const fields = properties
			.filter((property) => property.displayOptions?.show?.operation)
			.map((property) => ({
				name: property.name,
				type: property.type,
				default: property.default,
				hint: property.hint,
				typeOptions: property.typeOptions,
				value: property.routing?.send?.value,
				values:
					property.type === 'options' || property.type === 'multiOptions'
						? choicesOf(property).map((c) => c.value)
						: undefined,
			}));

		expect(fields).toEqual([
			{ name: 'flag', type: 'boolean', default: true, value: '={{ String($value) }}' },
			{ name: 'status', type: 'options', default: '', values: ['done', 'new'] },
			{
				name: 'role',
				type: 'options',
				default: '',
				values: ['project:admin', 'project:viewer'],
			},
			{ name: 'name', type: 'string', default: '' },
			{
				name: 'since',
				type: 'dateTime',
				default: '',
				hint: 'Uses the workflow timezone',
				value: '={{ $value ? DateTime.fromISO($value).toISO() : undefined }}',
			},
			{ name: 'count', type: 'number', default: 5, typeOptions: { maxValue: 10 } },
			{ name: 'page', type: 'number', default: 1, typeOptions: { minValue: 1 } },
			{ name: 'active', type: 'boolean', default: false },
			{ name: 'categories', type: 'multiOptions', default: [], values: ['database', 'nodes'] },
			{ name: 'nodes', type: 'json', default: '[]', value: PARSED_JSON },
			{ name: 'settings', type: 'json', default: '{}', value: PARSED_JSON },
		]);
	});

	it('should return success for an operation with an empty response', () => {
		const [, operation] = build(row('deleteTag', { method: 'DELETE', emptyResponse: true }));

		expect(choicesOf(operation)[0].routing?.output).toEqual({
			postReceive: [{ type: 'set', properties: { value: '={{ { "success": true } }}' } }],
		});
	});

	it('should return one item for each element of data only for an operation with splitItems', () => {
		const [, operation] = build(
			{ ...row('getLogStreamingDestinations'), splitItems: true },
			row('getLogStreamingEventTypes'),
		);

		expect(choicesOf(operation).map((option) => option.routing?.output)).toEqual([
			{ postReceive: [{ type: 'rootProperty', properties: { property: 'data' } }] },
			undefined,
		]);
	});

	it('should mark a deprecated operation in its name and action', () => {
		const [, operation] = build(
			row('activateWorkflow', { summary: 'Publish a workflow', deprecated: true }),
		);

		expect(choicesOf(operation)[0]).toMatchObject({
			name: 'Publish a Workflow (Deprecated)',
			action: 'Publish a workflow (deprecated)',
		});
	});

	it('should select the default resource and the default operation of each resource', () => {
		const properties = buildProperties(
			[row('archiveWorkflow'), asDefault(row('getWorkflows')), asDefault(getTag)],
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(
			properties
				.filter(({ name }) => name === 'resource' || name === 'operation')
				.map((property) => property.default),
		).toEqual(['workflow', 'getWorkflows', 'getTag']);
	});

	it('should write the display names and the operation names in title case, with acronyms in upper case', () => {
		const [, operation, versionId, workflowIds, connectionUrl] = build(
			row('getWorkflowVersion', {
				summary: 'Retrieve a workflow version',
				parameters: [
					parameter('workflowVersionId', { required: true }),
					parameter('workflowIds', { required: true }),
					parameter('connectionUrl', { required: true }),
				],
			}),
		);

		expect(choicesOf(operation)[0]).toMatchObject({
			name: 'Retrieve a Workflow Version',
			action: 'Retrieve a workflow version',
		});
		expect(versionId.displayName).toBe('Workflow Version ID');
		expect(workflowIds.displayName).toBe('Workflow IDs');
		expect(connectionUrl.displayName).toBe('Connection URL');
	});

	it('should name each enum option from its value in title case, with acronyms in upper case and : / _ - as word breaks', () => {
		const values = [
			'createdAt:desc',
			'global:chatUser',
			'id',
			'select_account',
			'reference-only',
			'http/protobuf',
			'startTls',
		];
		const properties = build(
			row('getWorkflows', {
				parameters: [
					parameter('value', { required: true, schema: { type: 'string', enum: values } }),
				],
			}),
		);

		expect(
			Object.fromEntries(
				choicesOf(named(properties, 'value')).map(({ value, name }) => [value, name]),
			),
		).toEqual({
			'createdAt:desc': 'Created At Desc',
			'global:chatUser': 'Global Chat User',
			id: 'ID',
			select_account: 'Select Account',
			'reference-only': 'Reference Only',
			'http/protobuf': 'HTTP Protobuf',
			startTls: 'Start TLS',
		});
	});

	it('should sort the enum options by name and keep the spec values, the spec default, and an empty default without one', () => {
		const sortBy = {
			type: 'string',
			enum: ['name:asc', 'name:desc', 'createdAt:asc', 'createdAt:desc', 'size:asc', 'size:desc'],
		};
		const properties = build(
			row('listDataTables', {
				parameters: [
					parameter('sortBy', { required: true, schema: { ...sortBy, default: 'name:desc' } }),
					parameter('orderBy', { required: true, schema: sortBy }),
				],
			}),
		);

		const sorted = [
			{ name: 'Created At Asc', value: 'createdAt:asc' },
			{ name: 'Created At Desc', value: 'createdAt:desc' },
			{ name: 'Name Asc', value: 'name:asc' },
			{ name: 'Name Desc', value: 'name:desc' },
			{ name: 'Size Asc', value: 'size:asc' },
			{ name: 'Size Desc', value: 'size:desc' },
		];
		expect(named(properties, 'sortBy')).toMatchObject({ default: 'name:desc', options: sorted });
		expect(named(properties, 'orderBy')).toMatchObject({ default: '', options: sorted });
	});

	it('should keep the options of a field override in the given names and order', () => {
		const options = [
			{ name: 'HTTP/Protobuf', value: 'http/protobuf' },
			{ name: 'gRPC', value: 'grpc' },
		];
		const properties = build(
			row(
				'updateOtelSettings',
				{
					parameters: [
						parameter('protocol', {
							required: true,
							schema: { type: 'string', enum: ['grpc', 'http/protobuf'] },
						}),
					],
				},
				{ protocol: { options } },
			),
		);

		expect(named(properties, 'protocol')?.options).toEqual(options);
	});

	it('should build no properties when the node has no operations', () => {
		expect(build()).toEqual([]);
	});

	it('should put a field override over the generated field, in the required fields and in Options', () => {
		const properties = build(
			getWorkflow([workflowId, parameter('excludePinnedData', { schema: { type: 'boolean' } })], {
				workflowId: { displayName: 'Workflow', description: 'Workflow to get' },
				excludePinnedData: { displayName: 'Exclude Pinned Data', default: true },
			}),
		);

		expect(named(properties, 'workflowId')).toEqual({
			displayName: 'Workflow',
			name: 'workflowId',
			type: 'string',
			default: '',
			description: 'Workflow to get',
			required: true,
			displayOptions: { show: { resource: ['workflow'], operation: ['getWorkflow'] } },
		});
		expect(named(properties, 'options')?.options).toEqual([
			expect.objectContaining({
				displayName: 'Exclude Pinned Data',
				name: 'excludePinnedData',
				type: 'boolean',
				default: true,
				routing: { send: { type: 'query', property: 'excludePinnedData' } },
			}),
		]);
	});

	it('should send the method from the operation and the URL from the resource locator path field', () => {
		const properties = build(
			row(
				'getWorkflowVersion',
				{
					apiPath: '/workflows/{workflowId}/versions/{workflowVersionId}',
					parameters: [
						workflowId,
						parameter('workflowVersionId', { location: 'path', required: true }),
					],
				},
				{ workflowId: { type: 'resourceLocator', default: { mode: 'list', value: '' } } },
			),
		);

		expect(choicesOf(named(properties, 'operation'))[0].routing?.request).toEqual({
			method: 'GET',
		});
		expect(named(properties, 'workflowId')?.routing).toEqual({
			request: {
				url: '=/workflows/{{ toPathSegment($value) }}/versions/{{ toPathSegment($parameter["workflowVersionId"]) }}',
			},
		});
		expect(named(properties, 'workflowVersionId')?.routing).toBeUndefined();
	});

	it('should send a resource locator field outside the path like any other field', () => {
		const properties = build(
			row(
				'getExecutions',
				{ apiPath: '/executions', parameters: [parameter('workflowId')] },
				{ workflowId: { type: 'resourceLocator', default: { mode: 'list', value: '' } } },
			),
		);

		expect(choicesOf(named(properties, 'operation'))[0].routing?.request).toEqual({
			method: 'GET',
			url: '/executions',
		});
		expect(named(properties, 'options')?.options).toEqual([
			expect.objectContaining({
				type: 'resourceLocator',
				routing: { send: { type: 'query', property: 'workflowId' } },
			}),
		]);
	});
});

describe('renderNodeFiles', () => {
	const files = renderNodeFiles(
		buildProperties([getTag], N8N_NODE_CONFIG.spec),
		['agent', 'tag'],
		'properties.generated.ts',
		[getTag],
	);

	it('should write the entry file and a file for each given resource', () => {
		expect([...files.keys()]).toEqual([
			'properties.generated.ts',
			'agent.generated.ts',
			'tag.generated.ts',
		]);
	});

	it('should write no properties in the file of a resource without operations in the node', () => {
		expect(files.get('agent.generated.ts')).toBe(
			"import type { INodeProperties } from 'n8n-workflow';\n\nexport const properties: INodeProperties[] = [];\n",
		);
	});

	it('should disable the lint rules of the operations of a resource once at the top of its file', () => {
		const rows: OperationRow[] = [
			{
				...getTag,
				eslintDisable: [
					'n8n-nodes-base/node-param-placeholder-miscased-id',
					'n8n-nodes-base/node-param-description-miscased-id',
				],
			},
			{
				...row('deleteTag'),
				resource: getTag.resource,
				eslintDisable: ['n8n-nodes-base/node-param-description-miscased-id'],
			},
			row('getWorkflow'),
		];
		const firstLines = [
			...renderNodeFiles(build(...rows), ['tag', 'workflow'], 'properties.generated.ts', rows),
		].map(([name, text]) => [name, text.split('\n')[0]]);

		expect(firstLines).toEqual([
			['properties.generated.ts', "import type { INodeProperties } from 'n8n-workflow';"],
			[
				'tag.generated.ts',
				'/* eslint-disable n8n-nodes-base/node-param-description-miscased-id, n8n-nodes-base/node-param-placeholder-miscased-id */',
			],
			['workflow.generated.ts', "import type { INodeProperties } from 'n8n-workflow';"],
		]);
	});
});
