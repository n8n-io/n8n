import { N8N_NODE_CONFIG } from '../n8n-node.config';
import { overridesModuleSchema } from '../overrides';
import { resolveOperations } from '../resolve-operations';
import type { Spec, SpecOperation, SpecTag } from '../types';

const tag = (name: string, displayName = name): SpecTag => ({
	name,
	displayName,
	group: { name: 'BuildAndRun', displayName: 'Build and run' },
});

const operation = (operationId: string, overrides: Partial<SpecOperation> = {}): SpecOperation => ({
	operationId,
	summary: `Summary of ${operationId}`,
	method: 'GET',
	apiPath: `/${operationId}`,
	tag: tag('Workflow'),
	deprecated: false,
	paginated: false,
	emptyResponse: false,
	parameters: [],
	blockers: [],
	...overrides,
});

const spec = (...operations: SpecOperation[]): Spec => ({ operations });

describe('resolveOperations', () => {
	it('should give each operation the singular resource of its tag', () => {
		const { rows } = resolveOperations(
			spec(
				operation('getWorkflow', { tag: tag('Workflow', 'Workflows') }),
				operation('deleteExecution', { tag: tag('Executions') }),
				operation('getRateLimitSettings', {
					tag: tag('SettingsRateLimits', 'Settings Rate Limits'),
				}),
			),
			{},
			N8N_NODE_CONFIG.spec,
		);

		expect(rows.map((row) => row.resource)).toEqual([
			{ id: 'workflow', displayName: 'Workflow' },
			{ id: 'execution', displayName: 'Execution' },
			{ id: 'settingsRateLimit', displayName: 'Settings Rate Limit' },
		]);
	});

	it('should report two tags in the node with the same resource', () => {
		const { errors } = resolveOperations(
			spec(
				operation('getExecution', { tag: tag('Execution') }),
				operation('deleteExecution', { tag: tag('Executions') }),
			),
			{ getExecution: { default: true } },
			N8N_NODE_CONFIG.spec,
			'execution',
		);

		expect(errors).toEqual(['"execution" is the resource of 2 tags: Execution, Executions.']);
	});

	it('should set the exclude reason only on the operations in exclude', () => {
		const { rows, errors } = resolveOperations(
			spec(operation('getWorkflow'), operation('deleteWorkflow')),
			{ getWorkflow: { default: true }, deleteWorkflow: { exclude: 'Not reviewed yet' } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(rows.map((row) => row.excludeReason)).toEqual([undefined, 'Not reviewed yet']);
		expect(errors).toEqual([]);
	});

	it('should report an override for an operation that is not in the spec', () => {
		const { errors } = resolveOperations(
			spec(operation('getWorkflow')),
			{ getWorkflow: { default: true }, getWorkflw: { exclude: 'Not reviewed yet' } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'overrides: "getWorkflw" is not an operation in the spec. The spec does not contain this operation any more, or the ID is not correct.',
		]);
	});

	it('should report an empty reason in exclude', () => {
		const { errors } = resolveOperations(
			spec(operation('getWorkflow')),
			{
				getWorkflow: { exclude: '  ' },
			},
			N8N_NODE_CONFIG.spec,
		);

		expect(errors).toEqual(['exclude: "getWorkflow" has no reason.']);
	});

	it('should give the operation the summary of its entry', () => {
		const { rows, errors } = resolveOperations(
			spec(operation('createUser')),
			{ createUser: { summary: 'Create a user', default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
		expect(rows[0].operation.summary).toBe('Create a user');
	});

	it('should refuse an empty summary in an entry', () => {
		const { success } = overridesModuleSchema.safeParse({
			overrides: { createUser: { summary: '  ' } },
		});

		expect(success).toBe(false);
	});

	it('should report an operation with a blocker that is not in exclude', () => {
		const { errors } = resolveOperations(
			spec(operation('exportPackage', { blockers: ['application/gzip response'] })),
			{ exportPackage: { default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'"exportPackage" is not in exclude, but the generator cannot build it: application/gzip response. Add it to exclude with a reason, or add support to the generator.',
		]);
	});

	it('should accept an operation with a blocker that is in exclude', () => {
		const { errors } = resolveOperations(
			spec(operation('exportPackage', { blockers: ['application/gzip response'] })),
			{ exportPackage: { exclude: 'The generator cannot read a gzip response' } },
			N8N_NODE_CONFIG.spec,
		);

		expect(errors).toEqual([]);
	});

	it('should report only a required parameter that has the name of a node field', () => {
		const resourceParameter = (required: boolean) => ({
			name: 'resource',
			location: 'query' as const,
			required,
			deprecated: false,
			schema: { type: 'string' },
		});
		const { errors } = resolveOperations(
			spec(
				operation('getCapabilities', { parameters: [resourceParameter(true)] }),
				operation('getDiscover', { parameters: [resourceParameter(false)] }),
			),
			{ getDiscover: { default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'"getCapabilities" is not in exclude, but the generator cannot build it: parameter name "resource". Add it to exclude with a reason, or add support to the generator.',
		]);
	});

	it('should replace a flattened list with the fields of one item, without read-only fields', () => {
		const relations = {
			name: 'relations',
			location: 'body' as const,
			required: true,
			deprecated: false,
			schema: {
				type: 'array',
				items: {
					type: 'object',
					required: ['userId'],
					properties: {
						id: { type: 'string', readOnly: true },
						userId: { type: 'string' },
						role: { type: 'string' },
					},
				},
			},
		};
		const { rows, errors } = resolveOperations(
			spec(operation('addUsersToProject', { parameters: [relations] })),
			{ addUsersToProject: { flatten: 'relations', default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
		expect(rows[0].operation.parameters).toEqual([
			{
				name: 'userId',
				location: 'body',
				property: 'relations[0].userId',
				required: true,
				deprecated: false,
				schema: { type: 'string' },
			},
			{
				name: 'role',
				location: 'body',
				property: 'relations[0].role',
				required: false,
				deprecated: false,
				schema: { type: 'string' },
			},
		]);
	});

	it('should replace a flattened list body with the fields of one item in the first list element', () => {
		const body = {
			name: 'body',
			location: 'wholeBody' as const,
			required: true,
			deprecated: false,
			schema: {
				type: 'array',
				items: {
					type: 'object',
					required: ['email'],
					properties: { email: { type: 'string' }, role: { type: 'string' } },
				},
			},
		};
		const { rows, errors } = resolveOperations(
			spec(operation('createUser', { parameters: [body] })),
			{ createUser: { flatten: 'body', default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
		expect(rows[0].operation.parameters).toEqual([
			{
				name: 'email',
				location: 'body',
				property: '[0].email',
				required: true,
				deprecated: false,
				schema: { type: 'string' },
			},
			{
				name: 'role',
				location: 'body',
				property: '[0].role',
				required: false,
				deprecated: false,
				schema: { type: 'string' },
			},
		]);
	});

	it('should replace a flattened object with its fields, which are optional when the object is optional', () => {
		const additionalOptions = {
			name: 'additionalOptions',
			location: 'body' as const,
			required: false,
			deprecated: false,
			schema: {
				type: 'object',
				required: ['days'],
				properties: {
					days: { type: 'integer' },
					categories: { type: 'array', items: { type: 'string', enum: ['nodes'] } },
				},
			},
		};
		const { rows, errors } = resolveOperations(
			spec(operation('generateAudit', { parameters: [additionalOptions] })),
			{ generateAudit: { flatten: 'additionalOptions', default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
		expect(rows[0].operation.parameters).toEqual([
			{
				name: 'days',
				location: 'body',
				property: 'additionalOptions.days',
				required: false,
				deprecated: false,
				schema: { type: 'integer' },
			},
			{
				name: 'categories',
				location: 'body',
				property: 'additionalOptions.categories',
				required: false,
				deprecated: false,
				schema: { type: 'array', items: { type: 'string', enum: ['nodes'] } },
			},
		]);
	});

	it('should report a flatten entry that the generator cannot apply', () => {
		const list = (name: string, location: 'body' | 'wholeBody' = 'body') => ({
			name,
			location,
			required: true,
			deprecated: false,
			schema: {
				type: 'array',
				items: { type: 'object', properties: { name: { type: 'string' } } },
			},
		});
		const name = { ...list('name'), schema: { type: 'string' } };
		const idempotencyKey = {
			...list('idempotencyKey'),
			location: 'header' as const,
			property: 'Idempotency-Key',
			required: false,
			schema: { type: 'string' },
		};
		const { errors } = resolveOperations(
			spec(
				operation('updateUser', {
					parameters: [{ ...list('body', 'wholeBody'), schema: { type: 'object' } }],
				}),
				operation('createTags', { parameters: [name, list('tags')] }),
				operation('addUsersToProject', { parameters: [idempotencyKey, list('relations')] }),
			),
			{
				updateUser: { flatten: 'body', default: true },
				createTags: { flatten: 'tags' },
				addUsersToProject: { flatten: 'relation' },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'flatten: "updateUser" has no body field "body" that is an object or a list of objects.',
			'flatten: "createTags" gets two fields with the name "name".',
			'flatten: "addUsersToProject" has no body field "relation" that is an object or a list of objects.',
		]);
	});

	it('should report a pagination entry with a cursor operation or without the query parameters', () => {
		const query = (name: string) => ({
			name,
			location: 'query' as const,
			required: false,
			deprecated: false,
			schema: { type: 'string' },
		});
		const { errors } = resolveOperations(
			spec(
				operation('getWorkflows', { paginated: true, parameters: [query('skip'), query('take')] }),
				operation('listFolders', { parameters: [query('take')] }),
				operation('listTags', { parameters: [{ ...query('skip'), location: 'body' }] }),
			),
			{
				getWorkflows: { pagination: 'offset', default: true },
				listFolders: { pagination: 'offset' },
				listTags: { pagination: 'offset' },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'pagination: "getWorkflows" already has cursor pagination.',
			'pagination: "listFolders" has no query parameter "skip".',
			'pagination: "listTags" has no query parameter "skip".',
			'pagination: "listTags" has no query parameter "take".',
		]);
	});

	it('should keep splitItems on each row and report it for an operation that has pagination', () => {
		const { rows, errors } = resolveOperations(
			spec(
				operation('getLogStreamingDestinations'),
				operation('getWorkflows', { paginated: true }),
				operation('listFolders', {
					parameters: ['skip', 'take'].map((name) => ({
						name,
						location: 'query' as const,
						required: false,
						deprecated: false,
						schema: { type: 'string' },
					})),
				}),
			),
			{
				getLogStreamingDestinations: { splitItems: true, default: true },
				getWorkflows: { splitItems: true },
				listFolders: { pagination: 'offset', splitItems: true },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(rows.map((row) => row.splitItems)).toEqual([true, true, true]);
		expect(errors).toEqual([
			'splitItems: "getWorkflows" has pagination, which already gives one item for each element.',
			'splitItems: "listFolders" has pagination, which already gives one item for each element.',
		]);
	});

	it('should keep topLevel on each row and report a topLevel field that is missing or required', () => {
		const body = (name: string, required = false) => ({
			name,
			location: 'body' as const,
			required,
			deprecated: false,
			schema: { type: 'string' },
		});
		const { rows, errors } = resolveOperations(
			spec(
				operation('createLogStreamingDestination', {
					parameters: [body('url', true), body('sendHeaders')],
				}),
			),
			{
				createLogStreamingDestination: {
					topLevel: ['sendHeaders', 'url', 'jsonHeaders'],
					default: true,
				},
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(rows[0].topLevel).toEqual(['sendHeaders', 'url', 'jsonHeaders']);
		expect(errors).toEqual([
			'topLevel: "url" of "createLogStreamingDestination" is required, so it is at the top level.',
			'topLevel: "createLogStreamingDestination" has no field "jsonHeaders".',
		]);
	});

	it('should report displayOptions on a field in Options, and accept them on a required field, a topLevel field, and an excluded operation', () => {
		const body = (name: string, required = false) => ({
			name,
			location: 'body' as const,
			required,
			deprecated: false,
			schema: { type: 'string' },
		});
		const parameters = [body('url', true), body('sendHeaders'), body('jsonHeaders'), body('label')];
		const shown = { displayOptions: { show: { sendHeaders: [true] } } };
		const { errors } = resolveOperations(
			spec(
				operation('createLogStreamingDestination', { parameters }),
				operation('updateLogStreamingDestination', { parameters }),
			),
			{
				'*': { fields: { url: shown, sendHeaders: shown, jsonHeaders: shown } },
				createLogStreamingDestination: { topLevel: ['sendHeaders'], default: true },
				updateLogStreamingDestination: { exclude: 'Not in the node' },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'fields: "jsonHeaders" of "createLogStreamingDestination" has displayOptions, but only a required field or a field in topLevel can have them.',
		]);
	});

	it('should report two operations in the node with the same summary in one tag', () => {
		const { errors } = resolveOperations(
			spec(
				operation('activateWorkflow', { summary: 'Publish a workflow' }),
				operation('publishWorkflow', { summary: 'Publish a workflow' }),
			),
			{ publishWorkflow: { default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([
			'"Workflow / Publish a workflow" is the name of 2 operations: activateWorkflow, publishWorkflow.',
		]);
	});

	it('should accept the same summary when one of the operations is deprecated', () => {
		const { errors } = resolveOperations(
			spec(
				operation('activateWorkflow', { summary: 'Publish a workflow', deprecated: true }),
				operation('publishWorkflow', { summary: 'Publish a workflow' }),
			),
			{ publishWorkflow: { default: true } },
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
	});

	it('should accept the same summary when one of the operations is in exclude', () => {
		const { errors } = resolveOperations(
			spec(
				operation('activateWorkflow', { summary: 'Publish a workflow' }),
				operation('publishWorkflow', { summary: 'Publish a workflow' }),
			),
			{
				activateWorkflow: { exclude: 'Deprecated, use publishWorkflow' },
				publishWorkflow: { default: true },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
	});

	it('should accept the same summary in two tags', () => {
		const { errors } = resolveOperations(
			spec(
				operation('getCredentialTypePolicyAttachments', {
					summary: 'Retrieve the attachments',
					tag: tag('CredentialTypePolicy'),
				}),
				operation('getNodeTypePolicyAttachments', {
					summary: 'Retrieve the attachments',
					tag: tag('NodeTypePolicy'),
				}),
			),
			{
				getCredentialTypePolicyAttachments: { default: true },
				getNodeTypePolicyAttachments: { default: true },
			},
			N8N_NODE_CONFIG.spec,
			'credentialTypePolicy',
		);

		expect(errors).toEqual([]);
	});

	it('should mark only the operation with default: true as the default', () => {
		const { rows } = resolveOperations(
			spec(operation('getWorkflow'), operation('getWorkflows')),
			{
				getWorkflows: { default: true },
			},
			N8N_NODE_CONFIG.spec,
		);

		expect(rows.map((row) => row.isDefault)).toEqual([false, true]);
	});

	it('should report a missing default resource and each resource without one default operation', () => {
		const { errors } = resolveOperations(
			spec(
				operation('getWorkflow'),
				operation('getWorkflows'),
				operation('getTag', { tag: tag('Tag') }),
			),
			{ getWorkflow: { default: true }, getWorkflows: { default: true } },
			N8N_NODE_CONFIG.spec,
		);

		expect(errors).toEqual([
			'defaultResource must be one of the resources in the node: workflow, tag.',
			'"workflow" needs one operation in the node with default: true. It has 2: getWorkflow, getWorkflows.',
			'"tag" needs one operation in the node with default: true. It has none.',
		]);
	});

	it('should need no defaults when the node has no operations', () => {
		const { errors } = resolveOperations(
			spec(operation('getWorkflow')),
			{
				getWorkflow: { exclude: 'Not reviewed yet' },
			},
			N8N_NODE_CONFIG.spec,
		);

		expect(errors).toEqual([]);
	});

	it('should give each operation the field from "*" and let the field of the operation replace it', () => {
		const locator = { type: 'resourceLocator' as const, default: { mode: 'list', value: '' } };
		const { rows, errors } = resolveOperations(
			spec(operation('getWorkflow'), operation('deleteWorkflow')),
			{
				'*': { fields: { workflowId: locator } },
				getWorkflow: { default: true },
				deleteWorkflow: { fields: { workflowId: { type: 'string' } } },
			},
			N8N_NODE_CONFIG.spec,
			'workflow',
		);

		expect(errors).toEqual([]);
		expect(rows.map((row) => row.fields)).toEqual([
			{ workflowId: locator },
			{ workflowId: { type: 'string' } },
		]);
	});
});
