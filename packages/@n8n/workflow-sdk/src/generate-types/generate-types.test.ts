/**
 * Tests for generate-types.ts
 *
 * Following TDD: These tests are written BEFORE the implementation.
 * Run with: pnpm test generate-types.test.ts
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type * as GenerateTypesModule from '../generate-types/generate-types';

/**
 * Return every member name that a `{ ... }` block declares more than once.
 * This is what `tsc` reports as TS2300 for the generated files. The installed
 * TypeScript 7 package has no JavaScript compiler API, so a small scanner
 * does the walk: every `{` opens a scope, and a member is a plain or quoted
 * name followed by an optional `?` and a `:`. Comments and string literals
 * are skipped.
 *
 * The generated definitions are TypeScript-like text: a member ends at the
 * end of its line (there is no `;`), and an output type can declare several
 * members of one type together (`a?, b?: string`).
 */
function findDuplicateTypeMembers(source: string): string[] {
	const memberPattern = /^(?:([A-Za-z_$][\w$]*)|'((?:\\.|[^'\\\n])*)')[ \t]*\??[ \t]*([:,])/;
	const duplicates: string[] = [];
	const scopes: Array<Set<string>> = [];
	let expectMember = false;
	let i = 0;

	const skipTo = (needle: string, from: number): number => {
		const index = source.indexOf(needle, from);
		return index === -1 ? source.length : index + needle.length;
	};

	while (i < source.length) {
		const ch = source[i];
		const rest = source.slice(i, i + 2);

		if (rest === '/*') {
			i = skipTo('*/', i + 2);
			continue;
		}
		if (rest === '//') {
			// Stop before the line break: it starts the next member.
			i = skipTo('\n', i + 2) - 1;
			if (source[i] !== '\n') i = source.length;
			continue;
		}

		if (expectMember) {
			const match = memberPattern.exec(source.slice(i));
			if (match) {
				const name = match[1] ?? match[2];
				const scope = scopes[scopes.length - 1];
				if (scope.has(name)) duplicates.push(name);
				scope.add(name);
				i += match[0].length;
				// After a comma comes the next name of a grouped declaration.
				expectMember = match[3] === ',';
				continue;
			}
		}

		if (ch === "'" || ch === '"' || ch === '`') {
			i++;
			while (i < source.length && source[i] !== ch) {
				i += source[i] === '\\' ? 2 : 1;
			}
			i++;
			expectMember = false;
			continue;
		}

		if (ch === '{') {
			scopes.push(new Set());
			expectMember = true;
		} else if (ch === '}') {
			scopes.pop();
			expectMember = false;
		} else if (ch === ';' || ch === ',' || ch === '\n') {
			expectMember = scopes.length > 0;
		} else if (!/\s/.test(ch)) {
			expectMember = false;
		}
		i++;
	}
	return duplicates;
}

// We'll import these functions once implemented
// For now, we define the expected interfaces and test structure

// =============================================================================
// Type Definitions (Expected interfaces from the implementation)
// =============================================================================

interface BuilderHintVariation {
	content: string;
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
}

interface ParameterBuilderHint {
	propertyHint: string;
	placeholderSupported?: boolean;
	extraTypeDefContent?: BuilderHintVariation[];
}

interface NestedOption {
	name: string;
	value?: string | number | boolean;
	description?: string;
	displayName?: string;
	builderHint?: ParameterBuilderHint;
	values?: NodeProperty[];
	type?: string;
	default?: unknown;
	// Nested options can themselves have options (e.g., options type inside a collection)
	options?: NestedOption[];
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
}

interface NodeProperty {
	name: string;
	displayName: string;
	type: string;
	description?: string;
	hint?: string;
	builderHint?: ParameterBuilderHint;
	default?: unknown;
	required?: boolean;
	placeholder?: string;
	options?: NestedOption[];
	displayOptions?: {
		show?: Record<string, unknown[]>;
		hide?: Record<string, unknown[]>;
	};
	typeOptions?: Record<string, unknown>;
	noDataExpression?: boolean;
	modes?: Array<{
		name: string;
		displayName?: string;
		type?: string;
		typeOptions?: Record<string, unknown>;
	}>;
}

interface NodeTypeDescription {
	name: string;
	displayName: string;
	description?: string;
	group: string[];
	version: number | number[];
	defaultVersion?: number;
	properties: NodeProperty[];
	credentials?: Array<{ name: string; required?: boolean }>;
	inputs: string | string[] | Array<{ type: string; displayName?: string; required?: boolean }>;
	outputs: string | string[] | Array<{ type: string; displayName?: string }>;
	subtitle?: string;
	usableAsTool?: boolean;
	hidden?: boolean;
	schemaPath?: string;
	builderHint?: {
		message?: string;
		searchHint?: string;
		inputs?: Record<
			string,
			{
				required?: boolean;
				displayOptions?: {
					show?: Record<string, unknown[]>;
					hide?: Record<string, unknown[]>;
				};
			}
		>;
		extraTypeDefContent?: BuilderHintVariation[];
	};
}

// =============================================================================
// Mock Data for Testing
// =============================================================================

const mockHttpRequestNode: NodeTypeDescription = {
	name: 'n8n-nodes-base.httpRequest',
	displayName: 'HTTP Request',
	description: 'Makes HTTP requests and returns the response data',
	group: ['transform'],
	version: [3, 4, 4.1, 4.2],
	defaultVersion: 4.2,
	inputs: ['main'],
	outputs: ['main'],
	credentials: [{ name: 'httpBasicAuth' }, { name: 'httpDigestAuth' }, { name: 'httpHeaderAuth' }],
	properties: [
		{
			displayName: 'Method',
			name: 'method',
			type: 'options',
			options: [
				{ name: 'DELETE', value: 'DELETE' },
				{ name: 'GET', value: 'GET' },
				{ name: 'HEAD', value: 'HEAD' },
				{ name: 'OPTIONS', value: 'OPTIONS' },
				{ name: 'PATCH', value: 'PATCH' },
				{ name: 'POST', value: 'POST' },
				{ name: 'PUT', value: 'PUT' },
			],
			default: 'GET',
			description: 'The HTTP method to use',
		},
		{
			displayName: 'URL',
			name: 'url',
			type: 'string',
			required: true,
			default: '',
			description: 'The URL to make the request to',
		},
		{
			displayName: 'Authentication',
			name: 'authentication',
			type: 'options',
			options: [
				{ name: 'None', value: 'none' },
				{ name: 'Predefined Credential Type', value: 'predefinedCredentialType' },
				{ name: 'Generic Credential Type', value: 'genericCredentialType' },
			],
			default: 'none',
		},
		{
			displayName: 'Send Query Parameters',
			name: 'sendQuery',
			type: 'boolean',
			default: false,
		},
		{
			displayName: 'Timeout',
			name: 'timeout',
			type: 'number',
			default: 10000,
			description: 'Time in ms to wait for a response',
		},
	],
};

const mockGmailNode: NodeTypeDescription = {
	name: 'n8n-nodes-base.gmail',
	displayName: 'Gmail',
	description: 'Send and receive emails using Gmail',
	group: ['transform'],
	version: [2, 2.1],
	defaultVersion: 2.1,
	inputs: ['main'],
	outputs: ['main'],
	credentials: [{ name: 'gmailOAuth2', required: true }],
	properties: [
		{
			displayName: 'Resource',
			name: 'resource',
			type: 'options',
			options: [
				{ name: 'Draft', value: 'draft' },
				{ name: 'Label', value: 'label' },
				{ name: 'Message', value: 'message' },
				{ name: 'Thread', value: 'thread' },
			],
			default: 'message',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			displayOptions: { show: { resource: ['message'] } },
			options: [
				{ name: 'Delete', value: 'delete', description: 'Delete a message' },
				{ name: 'Get', value: 'get', description: 'Get a message' },
				{ name: 'Get Many', value: 'getAll', description: 'Get many messages' },
				{ name: 'Reply', value: 'reply', description: 'Reply to a message' },
				{ name: 'Send', value: 'send', description: 'Send an email' },
			],
			default: 'send',
		},
		{
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			displayOptions: { show: { resource: ['label'] } },
			options: [
				{ name: 'Create', value: 'create', description: 'Create a label' },
				{ name: 'Delete', value: 'delete', description: 'Delete a label' },
				{ name: 'Get', value: 'get', description: 'Get a label' },
				{ name: 'Get Many', value: 'getAll', description: 'Get many labels' },
			],
			default: 'create',
		},
		{
			displayName: 'To',
			name: 'to',
			type: 'string',
			required: true,
			default: '',
			description: 'Email recipient',
			displayOptions: { show: { resource: ['message'], operation: ['send', 'reply'] } },
		},
		{
			displayName: 'Subject',
			name: 'subject',
			type: 'string',
			required: true,
			default: '',
			description: 'Email subject',
			displayOptions: { show: { resource: ['message'], operation: ['send'] } },
		},
		{
			displayName: 'Message',
			name: 'message',
			type: 'string',
			required: true,
			default: '',
			description: 'Email body (HTML or plain text)',
			displayOptions: { show: { resource: ['message'], operation: ['send', 'reply'] } },
		},
		{
			displayName: 'Message ID',
			name: 'messageId',
			type: 'string',
			required: true,
			default: '',
			description: 'The ID of the message',
			displayOptions: { show: { resource: ['message'], operation: ['get', 'delete', 'reply'] } },
		},
		{
			displayName: 'Label Name',
			name: 'labelName',
			type: 'string',
			required: true,
			default: '',
			description: 'Name of the label to create',
			displayOptions: { show: { resource: ['label'], operation: ['create'] } },
		},
		{
			displayName: 'Label ID',
			name: 'labelId',
			type: 'string',
			required: true,
			default: '',
			description: 'ID of the label',
			displayOptions: { show: { resource: ['label'], operation: ['get', 'delete'] } },
		},
		{
			displayName: 'Options',
			name: 'options',
			type: 'collection',
			placeholder: 'Add Option',
			default: {},
			displayOptions: { show: { resource: ['message'], operation: ['send'] } },
			options: [
				{
					displayName: 'Append Attribution',
					name: 'appendAttribution',
					type: 'boolean',
					default: true,
					description: 'Whether to append n8n attribution to the email',
				},
				{
					displayName: 'CC',
					name: 'ccList',
					type: 'string',
					default: '',
					description: 'Comma-separated list of CC recipients',
				},
				{
					displayName: 'BCC',
					name: 'bccList',
					type: 'string',
					default: '',
					description: 'Comma-separated list of BCC recipients',
				},
			],
		},
	],
};

const mockTriggerNode: NodeTypeDescription = {
	name: 'n8n-nodes-base.scheduleTrigger',
	displayName: 'Schedule Trigger',
	description: 'Triggers the workflow on a schedule',
	group: ['trigger'],
	version: [1, 1.1, 1.2],
	inputs: [],
	outputs: ['main'],
	properties: [
		{
			displayName: 'Trigger Times',
			name: 'rule',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					displayName: 'Trigger Times',
					name: 'interval',
					values: [
						{
							displayName: 'Mode',
							name: 'mode',
							type: 'options',
							options: [
								{ name: 'Every Minute', value: 'everyMinute' },
								{ name: 'Every Hour', value: 'everyHour' },
								{ name: 'Every Day', value: 'everyDay' },
								{ name: 'Every Week', value: 'everyWeek' },
								{ name: 'Every Month', value: 'everyMonth' },
								{ name: 'Custom', value: 'custom' },
							],
							default: 'everyDay',
						},
						{
							displayName: 'Hour',
							name: 'hour',
							type: 'number',
							default: 0,
							displayOptions: { show: { mode: ['everyDay', 'everyWeek', 'everyMonth'] } },
						},
					],
				},
			],
		},
	],
};

// =============================================================================
// Test Suite
// =============================================================================

describe('generate-types', () => {
	// Import the module - will fail until implemented
	let generateTypes: typeof GenerateTypesModule;

	beforeAll(async () => {
		// Dynamic import to handle module not existing yet
		try {
			generateTypes = await import('../generate-types/generate-types.js');
		} catch {
			// Module doesn't export functions yet - tests will fail as expected in TDD
		}
		// Cold module compilation can exceed the default 10s hook timeout on a
		// loaded CI runner, so give the import ample headroom.
	}, 30_000);

	// =========================================================================
	// Property Type Mapping Tests
	// =========================================================================

	describe('mapPropertyType', () => {
		it('should map string type without an Expression wrapper', () => {
			const prop: NodeProperty = { name: 'url', displayName: 'URL', type: 'string', default: '' };
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string');
		});

		it('should map number type without an Expression wrapper', () => {
			const prop: NodeProperty = {
				name: 'timeout',
				displayName: 'Timeout',
				type: 'number',
				default: 10000,
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('number');
		});

		it('should map boolean type without an Expression wrapper', () => {
			const prop: NodeProperty = {
				name: 'enabled',
				displayName: 'Enabled',
				type: 'boolean',
				default: false,
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('boolean');
		});

		it('should map options type to union of literal values', () => {
			const prop: NodeProperty = {
				name: 'method',
				displayName: 'Method',
				type: 'options',
				options: [
					{ name: 'GET', value: 'GET' },
					{ name: 'POST', value: 'POST' },
					{ name: 'PUT', value: 'PUT' },
				],
				default: 'GET',
			};
			const result = generateTypes.mapPropertyType(prop);
			// No spaces around `|`: that is one token less for each value.
			expect(result).toBe("'GET'|'POST'|'PUT'");
		});

		it('should not repeat a value that several options share', () => {
			const prop: NodeProperty = {
				name: 'method',
				displayName: 'Method',
				type: 'options',
				options: [
					{ name: 'GET', value: 'GET' },
					{ name: 'COPY', value: 'COPY' },
					{ name: 'COPY (WebDAV)', value: 'COPY' },
				],
				default: 'GET',
			};
			expect(generateTypes.mapPropertyType(prop)).toBe("'GET'|'COPY'");
			expect(generateTypes.mapPropertyType({ ...prop, type: 'multiOptions' })).toBe(
				"Array<'GET'|'COPY'>",
			);
		});

		it('should map multiOptions type to array of union values', () => {
			const prop: NodeProperty = {
				name: 'tags',
				displayName: 'Tags',
				type: 'multiOptions',
				options: [
					{ name: 'Important', value: 'important' },
					{ name: 'Urgent', value: 'urgent' },
					{ name: 'Low', value: 'low' },
				],
				default: [],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe("Array<'important'|'urgent'|'low'>");
		});

		it('should map json type to object | string', () => {
			const prop: NodeProperty = {
				name: 'body',
				displayName: 'Body',
				type: 'json',
				default: '{}',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('object | string');
		});

		it('should map resourceLocator type without modes to generic type', () => {
			const prop: NodeProperty = {
				name: 'channel',
				displayName: 'Channel',
				type: 'resourceLocator',
				default: {},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('{ __rl: true; mode: string; value: string; cachedResultName?: string }');
		});

		it('should map resourceLocator type with specific modes', () => {
			const prop: NodeProperty = {
				name: 'documentId',
				displayName: 'Document',
				type: 'resourceLocator',
				default: {},
				modes: [
					{ name: 'list', displayName: 'From List' },
					{ name: 'url', displayName: 'By URL' },
					{ name: 'id', displayName: 'By ID' },
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe(
				"{ __rl: true; mode: 'list'|'url'|'id'; value: string; cachedResultName?: string }",
			);
		});

		it('should map agentSelector type to the resource-locator shape (not unknown), like workflowSelector', () => {
			const prop = {
				name: 'agentId',
				displayName: 'Agent',
				type: 'agentSelector',
				default: { mode: 'list', value: '' },
			} as unknown as NodeProperty;
			const result = generateTypes.mapPropertyType(prop);
			expect(result).not.toBe('unknown');
			expect(result).toContain('__rl: true');
			expect(result).toContain("mode: 'list'|'id'");
			expect(result).toContain('cachedResultName?: string');
			expect(result).not.toContain('Expression<');
		});

		it('should map filter type', () => {
			const prop: NodeProperty = {
				name: 'filters',
				displayName: 'Filters',
				type: 'filter',
				default: {},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('FilterValue');
		});

		it('should map assignmentCollection type', () => {
			const prop: NodeProperty = {
				name: 'assignments',
				displayName: 'Values to Set',
				type: 'assignmentCollection',
				default: {},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('AssignmentCollectionValue');
		});

		it('should map resourceLocator with modes and loadOptionsDependsOn', () => {
			const prop: NodeProperty = {
				name: 'sheetName',
				displayName: 'Sheet',
				type: 'resourceLocator',
				default: {},
				typeOptions: {
					loadOptionsDependsOn: ['documentId.value'],
				},
				modes: [{ name: 'list' }, { name: 'url' }, { name: 'id' }, { name: 'name' }],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe(
				"{ __rl: true; mode: 'list'|'url'|'id'|'name'; value: string; cachedResultName?: string }",
			);
		});

		it('should map resourceLocator with loadOptionsDependsOn but no modes', () => {
			const prop: NodeProperty = {
				name: 'sheetName',
				displayName: 'Sheet',
				type: 'resourceLocator',
				default: {},
				typeOptions: {
					loadOptionsDependsOn: ['documentId.value'],
				},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('{ __rl: true; mode: string; value: string; cachedResultName?: string }');
		});

		it('should map filter type with loadOptionsDependsOn', () => {
			const prop: NodeProperty = {
				name: 'filters',
				displayName: 'Filters',
				type: 'filter',
				default: {},
				typeOptions: {
					loadOptionsDependsOn: ['resource'],
				},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('FilterValue');
		});

		it('should map assignmentCollection type with loadOptionsDependsOn', () => {
			const prop: NodeProperty = {
				name: 'assignments',
				displayName: 'Values to Set',
				type: 'assignmentCollection',
				default: {},
				typeOptions: {
					loadOptionsDependsOn: ['table'],
				},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('AssignmentCollectionValue');
		});

		it('should map resourceMapper type to structured mapper value', () => {
			const prop: NodeProperty = {
				name: 'columns',
				displayName: 'Columns',
				type: 'resourceMapper',
				default: { mappingMode: 'defineBelow', value: null },
			};

			const result = generateTypes.mapPropertyType(prop);

			expect(result).toBe('ResourceMapperValue');
		});

		it('should map resourceMapper with loadOptionsDependsOn and noDataExpression to structured mapper value', () => {
			const prop: NodeProperty = {
				name: 'columns',
				displayName: 'Columns',
				type: 'resourceMapper',
				noDataExpression: true,
				default: { mappingMode: 'defineBelow', value: null },
				typeOptions: {
					loadOptionsDependsOn: ['sheetName.value'],
				},
			};

			const result = generateTypes.mapPropertyType(prop);

			expect(result).toBe('ResourceMapperValue');
		});

		it('should map string type with multipleValues to an array type', () => {
			const prop: NodeProperty = {
				name: 'attendees',
				displayName: 'Attendees',
				type: 'string',
				default: '',
				typeOptions: {
					multipleValues: true,
				},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string[]');
		});

		it('should map fixedCollection type to proper nested interface', () => {
			const prop: NodeProperty = {
				name: 'queryParameters',
				displayName: 'Query Parameters',
				type: 'fixedCollection',
				default: {},
				options: [
					{
						displayName: 'Parameters',
						name: 'parameters',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// fixedCollection should generate nested structure. A short structure
			// without comments goes on one line.
			expect(result).toBe('{ parameters?: { name?: string; value?: string } }');
		});

		it('should use one tab for each nesting level and no semicolons', () => {
			const prop: NodeProperty = {
				name: 'queryParameters',
				displayName: 'Query Parameters',
				type: 'fixedCollection',
				default: {},
				typeOptions: { multipleValues: true },
				options: [
					{
						displayName: 'Parameters',
						name: 'parameters',
						values: [
							{
								displayName: 'Name',
								name: 'name',
								type: 'string',
								default: '',
								description: 'The name of the query parameter',
							},
							{ displayName: 'Value', name: 'value', type: 'string', default: '' },
						],
					},
				],
			};
			expect(generateTypes.mapPropertyType(prop)).toBe(
				[
					'{',
					'\t\tparameters?: Array<{',
					'\t\t\tname?: string // The name of the query parameter',
					'\t\t\tvalue?: string',
					'\t\t}>',
					'\t}',
				].join('\n'),
			);
		});

		describe('same-named nested declarations', () => {
			const collectionWith = (options: NodeProperty[]): NodeProperty => ({
				name: 'otherOptions',
				displayName: 'Options',
				type: 'collection',
				default: {},
				options,
			});

			const fieldName = (displayOptions: NodeProperty['displayOptions']): NodeProperty => ({
				displayName: 'Field Name',
				name: 'fieldName',
				type: 'string',
				default: '',
				displayOptions,
			});

			it('should emit one key with every condition when the types are identical', () => {
				const result = generateTypes.mapPropertyType(
					collectionWith([
						fieldName({ show: { fieldType: ['text'] } }),
						fieldName({ show: { fieldSource: ['manual'] } }),
					]),
				);

				expect(result.match(/fieldName\?:/g)).toHaveLength(1);
				expect(result).toContain('@displayOptions.show fieldType=text');
				expect(result).toContain('@displayOptions.show fieldSource=manual');
				expect(findDuplicateTypeMembers(`type T = ${result};`)).toEqual([]);
			});

			it('should collapse a hide/show fork of one key into one condition', () => {
				// The Form node's fieldName: hidden for html, shown again for hiddenField
				const result = generateTypes.mapPropertyType(
					collectionWith([
						fieldName({ hide: { fieldType: ['html'] } }),
						fieldName({ show: { fieldType: ['hiddenField'] } }),
					]),
				);

				expect(result.match(/@displayOptions/g)).toHaveLength(1);
				expect(result).toContain('@displayOptions.hide fieldType=html');
			});

			it('should union the values when show conditions differ in one key', () => {
				const result = generateTypes.mapPropertyType(
					collectionWith([
						fieldName({ show: { fieldType: ['text'], mode: ['manual'] } }),
						fieldName({ show: { fieldType: ['number'], mode: ['manual'] } }),
					]),
				);

				expect(result.match(/@displayOptions/g)).toHaveLength(1);
				expect(result).toContain('@displayOptions.show fieldType=text|number, mode=manual');
			});

			it('should emit a union with a comment for each member when the types differ', () => {
				// Slack's message.post `ephemeral`: a fixedCollection for channels, a boolean for users
				const result = generateTypes.mapPropertyType(
					collectionWith([
						{
							displayName: 'Send as Ephemeral Message',
							name: 'ephemeral',
							type: 'fixedCollection',
							default: {},
							displayOptions: { show: { '/select': ['channel'] } },
							options: [
								{
									displayName: 'Send as Ephemeral Message',
									name: 'ephemeralValues',
									values: [{ displayName: 'User', name: 'user', type: 'string', default: '' }],
								},
							],
						},
						{
							displayName: 'Send as Ephemeral Message',
							name: 'ephemeral',
							type: 'boolean',
							default: true,
							displayOptions: { show: { '/select': ['user'] } },
						},
					]),
				);

				expect(result.match(/\n\s*ephemeral\?:/g)).toHaveLength(1);
				expect(result).toMatch(
					/ephemeral\?:\n\t+\| \{ \/\/ [^\n]*@displayOptions\.show \/select=channel/,
				);
				expect(result).toMatch(/\n\t+\| boolean \/\/ [^\n]*@displayOptions\.show \/select=user/);
				expect(findDuplicateTypeMembers(`type T = ${result};`)).toEqual([]);
			});

			it('should drop a nested value that the combination can never show', () => {
				// Freshdesk contact: `email` under additionalFields is shown only for update
				const prop = collectionWith([
					{ displayName: 'Address', name: 'address', type: 'string', default: '' },
					{
						displayName: 'Email',
						name: 'email',
						type: 'string',
						default: '',
						displayOptions: { show: { '/operation': ['update'] } },
					},
				]);

				const createResult = generateTypes.mapPropertyType(prop, { operation: 'create' });
				expect(createResult).toContain('address?:');
				expect(createResult).not.toContain('email?:');

				const updateResult = generateTypes.mapPropertyType(prop, { operation: 'update' });
				expect(updateResult).toContain('email?:');
				expect(updateResult).not.toContain('@displayOptions');
			});

			it('should drop the conditions when one variant is unconditional', () => {
				const result = generateTypes.mapPropertyType(
					collectionWith([
						{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 10 },
						{
							displayName: 'Timeout',
							name: 'timeout',
							type: 'number',
							default: 10,
							displayOptions: { show: { batching: [true] } },
						},
					]),
				);

				expect(result.match(/timeout\?:/g)).toHaveLength(1);
				expect(result).not.toContain('@displayOptions');
			});

			it('should merge same-named fixedCollection values', () => {
				const prop: NodeProperty = {
					name: 'filters',
					displayName: 'Filters',
					type: 'fixedCollection',
					default: {},
					options: [
						{
							displayName: 'Conditions',
							name: 'conditions',
							values: [
								{
									displayName: 'Condition',
									name: 'condition',
									type: 'options',
									default: 'equals',
									options: [{ name: 'Equals', value: 'equals' }],
									displayOptions: { show: { type: ['text'] } },
								},
								{
									displayName: 'Condition',
									name: 'condition',
									type: 'options',
									default: 'equals',
									options: [{ name: 'Greater Than', value: 'greater_than' }],
									displayOptions: { show: { type: ['number'] } },
								},
							],
						},
					],
				};

				const result = generateTypes.mapPropertyType(prop);

				expect(result.match(/\n\s*condition\?:/g)).toHaveLength(1);
				expect(result).toContain("| 'equals' // @displayOptions.show type=text");
				expect(result).toContain("| 'greater_than' // @displayOptions.show type=number");
				expect(findDuplicateTypeMembers(`type T = ${result};`)).toEqual([]);
			});
		});

		it('should map nested string fields with multipleValues to array types', () => {
			const prop: NodeProperty = {
				name: 'attendeesUi',
				displayName: 'Attendees',
				type: 'fixedCollection',
				default: {},
				options: [
					{
						displayName: 'Values',
						name: 'values',
						values: [
							{
								displayName: 'Attendees',
								name: 'attendees',
								type: 'string',
								default: '',
								typeOptions: {
									multipleValues: true,
								},
							},
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toContain('attendees?: string[]');
		});

		it('should map fixedCollection with multipleValues to array type', () => {
			const prop: NodeProperty = {
				name: 'rule',
				displayName: 'Trigger Rules',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						displayName: 'Trigger Interval',
						name: 'interval',
						values: [
							{
								displayName: 'Trigger Interval',
								name: 'field',
								type: 'options',
								options: [
									{ name: 'Seconds', value: 'seconds' },
									{ name: 'Minutes', value: 'minutes' },
									{ name: 'Hours', value: 'hours' },
								],
								default: 'minutes',
							},
							{
								displayName: 'Seconds Between Triggers',
								name: 'secondsInterval',
								type: 'number',
								default: 30,
							},
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// Should have interval as array since multipleValues is true
			expect(result).toContain('interval?:');
			expect(result).toContain('Array<');
			expect(result).toContain('field?:');
			expect(result).toContain("'seconds'");
			expect(result).toContain("'minutes'");
			expect(result).toContain('secondsInterval?:');
		});

		it('should emit a required group key and @minItems when minRequiredFields is set', () => {
			const prop: NodeProperty = {
				name: 'filters',
				displayName: 'Filters',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, minRequiredFields: 1 },
				default: {},
				options: [
					{
						displayName: 'Conditions',
						name: 'conditions',
						values: [{ displayName: 'Key', name: 'keyName', type: 'string', default: '' }],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toContain('conditions: Array<');
			expect(result).not.toContain('conditions?:');
			// The item type is written once. The tag carries the minimum.
			expect(result.match(/keyName\?:/g)).toHaveLength(1);
			expect(result).toContain('@minItems 1');
		});

		it('should emit @maxItems JSDoc when maxAllowedFields is set', () => {
			const prop: NodeProperty = {
				name: 'filters',
				displayName: 'Filters',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, maxAllowedFields: 3 },
				default: {},
				options: [
					{
						displayName: 'Conditions',
						name: 'conditions',
						values: [{ displayName: 'Key', name: 'keyName', type: 'string', default: '' }],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toContain('@maxItems 3');
			// maxAllowed alone does not force the key to be required
			expect(result).toContain('conditions?:');
		});

		it('should not add tuple or required key when minRequiredFields is 0', () => {
			const prop: NodeProperty = {
				name: 'filters',
				displayName: 'Filters',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, minRequiredFields: 0 },
				default: {},
				options: [
					{
						displayName: 'Conditions',
						name: 'conditions',
						values: [{ displayName: 'Key', name: 'keyName', type: 'string', default: '' }],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toContain('conditions?: Array<');
			expect(result).not.toContain('@minItems');
		});

		it('should map collection type without options to Record<string, unknown>', () => {
			const prop: NodeProperty = {
				name: 'options',
				displayName: 'Options',
				type: 'collection',
				default: {},
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('Record<string, unknown>');
		});

		it('should map collection type with nested options to proper nested interface', () => {
			const prop: NodeProperty = {
				name: 'options',
				displayName: 'Options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'System Message',
						name: 'systemMessage',
						type: 'string',
						default: 'You are a helpful assistant',
						description: 'The message that will be sent to the agent',
					},
					{
						displayName: 'Max Iterations',
						name: 'maxIterations',
						type: 'number',
						default: 10,
						description: 'Maximum number of iterations',
					},
					{
						displayName: 'Return Intermediate Steps',
						name: 'returnIntermediateSteps',
						type: 'boolean',
						default: false,
						description: 'Whether to return intermediate steps',
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// Should generate nested structure with proper types
			expect(result).toContain('systemMessage?: string');
			expect(result).toContain('maxIterations?: number');
			expect(result).toContain('returnIntermediateSteps?: boolean');
			expect(result).not.toContain('Expression<');
		});

		it('should handle options with dynamic loading', () => {
			const prop: NodeProperty = {
				name: 'project',
				displayName: 'Project',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getProjects' },
				default: '',
			};
			const result = generateTypes.mapPropertyType(prop);
			// Dynamic options should fall back to string
			expect(result).toBe('string');
		});

		it('should include builderHint in nested fixedCollection properties', () => {
			const prop: NodeProperty = {
				name: 'rule',
				displayName: 'Trigger Rules',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						displayName: 'Trigger Interval',
						name: 'interval',
						values: [
							{
								displayName: 'Trigger Interval',
								name: 'field',
								type: 'options',
								description: 'Select the interval type',
								builderHint: {
									propertyHint: 'You can add multiple intervals to trigger at different times.',
								},
								options: [
									{ name: 'Seconds', value: 'seconds' },
									{ name: 'Minutes', value: 'minutes' },
								],
								default: 'minutes',
							},
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// Should include @builderHint in the JSDoc for nested property
			expect(result).toContain('@builderHint');
			expect(result).toContain('You can add multiple intervals');
		});

		it('should include builderHint on fixedCollection group level in generated type', () => {
			const prop: NodeProperty = {
				name: 'rule',
				displayName: 'Trigger Rules',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				default: {},
				options: [
					{
						name: 'interval',
						displayName: 'Trigger Interval',
						builderHint: {
							propertyHint: 'You can add multiple intervals to trigger at different times.',
						},
						values: [
							{
								name: 'field',
								displayName: 'Field',
								type: 'string',
								default: 'days',
							},
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// Should include @builderHint in the JSDoc for the group (not just nested property)
			expect(result).toContain('@builderHint You can add multiple intervals');
		});

		// PlaceholderValue is no longer emitted by codegen — these tests guard against regressions.
		it('should NOT include PlaceholderValue in options type', () => {
			const prop: NodeProperty = {
				name: 'method',
				displayName: 'Method',
				type: 'options',
				options: [
					{ name: 'GET', value: 'GET' },
					{ name: 'POST', value: 'POST' },
				],
				default: 'GET',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe("'GET'|'POST'");
			expect(result).not.toContain('PlaceholderValue');
		});

		it('should NOT include PlaceholderValue in json type', () => {
			const prop: NodeProperty = {
				name: 'body',
				displayName: 'Body',
				type: 'json',
				default: '{}',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('object | string');
			expect(result).not.toContain('PlaceholderValue');
		});

		it('should NOT include PlaceholderValue in dateTime type', () => {
			const prop: NodeProperty = {
				name: 'startDate',
				displayName: 'Start Date',
				type: 'dateTime',
				default: '',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string');
			expect(result).not.toContain('PlaceholderValue');
		});

		it('should NOT include PlaceholderValue in color type', () => {
			const prop: NodeProperty = {
				name: 'backgroundColor',
				displayName: 'Background Color',
				type: 'color',
				default: '#ffffff',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string');
			expect(result).not.toContain('PlaceholderValue');
		});

		it('should NOT include PlaceholderValue in resourceLocator type', () => {
			const prop: NodeProperty = {
				name: 'channel',
				displayName: 'Channel',
				type: 'resourceLocator',
				default: {},
				modes: [{ name: 'list' }, { name: 'id' }],
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toContain('__rl: true');
			expect(result).not.toContain('PlaceholderValue');
		});

		describe('noDataExpression', () => {
			it('should return string without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'resource',
					displayName: 'Resource',
					type: 'string',
					default: '',
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('string');
				expect(result).not.toContain('Expression');
				expect(result).not.toContain('PlaceholderValue');
			});

			it('should return number without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'limit',
					displayName: 'Limit',
					type: 'number',
					default: 10,
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('number');
				expect(result).not.toContain('Expression');
			});

			it('should return boolean without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'enabled',
					displayName: 'Enabled',
					type: 'boolean',
					default: false,
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('boolean');
				expect(result).not.toContain('Expression');
			});

			it('should return options literals without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'resource',
					displayName: 'Resource',
					type: 'options',
					options: [
						{ name: 'Contact', value: 'contact' },
						{ name: 'Deal', value: 'deal' },
					],
					default: 'contact',
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe("'contact'|'deal'");
				expect(result).not.toContain('Expression');
			});

			it('should return json type without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'data',
					displayName: 'Data',
					type: 'json',
					default: '',
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('object | string');
				expect(result).not.toContain('Expression');
			});

			it('should return dateTime without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'date',
					displayName: 'Date',
					type: 'dateTime',
					default: '',
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('string');
				expect(result).not.toContain('Expression');
			});

			it('should return color without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'color',
					displayName: 'Color',
					type: 'color',
					default: '#000000',
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('string');
				expect(result).not.toContain('Expression');
			});

			it('should return dynamic options without Expression wrapper when noDataExpression is true', () => {
				const prop: NodeProperty = {
					name: 'field',
					displayName: 'Field',
					type: 'options',
					default: '',
					noDataExpression: true,
					typeOptions: { loadOptionsMethod: 'getFields' },
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe('string');
				expect(result).not.toContain('Expression');
			});

			it('should not affect multiOptions (already has no Expression wrapper)', () => {
				const prop: NodeProperty = {
					name: 'tags',
					displayName: 'Tags',
					type: 'multiOptions',
					options: [
						{ name: 'A', value: 'a' },
						{ name: 'B', value: 'b' },
					],
					default: [],
					noDataExpression: true,
				};
				const result = generateTypes.mapPropertyType(prop);
				expect(result).toBe("Array<'a'|'b'>");
			});

			// Every parameter value may be an expression string, so the type is
			// the same with and without `noDataExpression`.
			it.each([false, undefined])(
				'should not include an Expression wrapper when noDataExpression is %s',
				(noDataExpression) => {
					const prop: NodeProperty = {
						name: 'url',
						displayName: 'URL',
						type: 'string',
						default: '',
						noDataExpression,
					};
					expect(generateTypes.mapPropertyType(prop)).toBe('string');
				},
			);
		});
	});

	// =========================================================================
	// Discriminated Union Generation Tests
	// =========================================================================

	describe('extractDiscriminatorCombinations', () => {
		it('should extract resource/operation combinations from Gmail node', () => {
			const combinations = generateTypes.extractDiscriminatorCombinations(mockGmailNode);

			// Gmail has message and label resources with multiple operations each
			expect(combinations).toContainEqual({ resource: 'message', operation: 'send' });
			expect(combinations).toContainEqual({ resource: 'message', operation: 'get' });
			expect(combinations).toContainEqual({ resource: 'message', operation: 'delete' });
			expect(combinations).toContainEqual({ resource: 'message', operation: 'reply' });
			expect(combinations).toContainEqual({ resource: 'message', operation: 'getAll' });
			expect(combinations).toContainEqual({ resource: 'label', operation: 'create' });
			expect(combinations).toContainEqual({ resource: 'label', operation: 'get' });
			expect(combinations).toContainEqual({ resource: 'label', operation: 'delete' });
			expect(combinations).toContainEqual({ resource: 'label', operation: 'getAll' });
		});

		it('should return empty array for nodes without discriminators', () => {
			const combinations = generateTypes.extractDiscriminatorCombinations(mockHttpRequestNode);
			expect(combinations).toEqual([]);
		});

		it('should NOT split by authentication - treat as regular property', () => {
			// HTTP Request has authentication field but should NOT be split by it
			const nodeWithAuth: NodeTypeDescription = {
				name: 'n8n-nodes-base.httpRequest',
				displayName: 'HTTP Request',
				group: ['transform'],
				version: 4.3,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'Predefined Credential Type', value: 'predefinedCredentialType' },
							{ name: 'Generic Credential Type', value: 'genericCredentialType' },
						],
						default: 'none',
					},
					{
						displayName: 'Credential Type',
						name: 'credentialType',
						type: 'options',
						options: [{ name: 'Basic Auth', value: 'httpBasicAuth' }],
						default: 'httpBasicAuth',
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
					{
						displayName: 'URL',
						name: 'url',
						type: 'string',
						required: true,
						default: '',
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithAuth);
			// Should NOT create combinations based on authentication
			expect(combinations).toEqual([]);
		});

		it('should NOT split by promptType - treat as regular property', () => {
			const nodeWithPromptType: NodeTypeDescription = {
				name: '@n8n/n8n-nodes-langchain.agent',
				displayName: 'AI Agent',
				group: ['transform'],
				version: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Prompt Type',
						name: 'promptType',
						type: 'options',
						options: [
							{ name: 'Auto', value: 'auto' },
							{ name: 'Define', value: 'define' },
						],
						default: 'auto',
					},
					{
						displayName: 'Text',
						name: 'text',
						type: 'string',
						required: true,
						default: '',
						displayOptions: { show: { promptType: ['define'] } },
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithPromptType);
			// Should NOT create combinations based on promptType
			expect(combinations).toEqual([]);
		});

		it('should NOT split by agent - treat as regular property', () => {
			const nodeWithAgent: NodeTypeDescription = {
				name: '@n8n/n8n-nodes-langchain.agent',
				displayName: 'AI Agent',
				group: ['transform'],
				version: 1.5,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Agent',
						name: 'agent',
						type: 'options',
						options: [
							{ name: 'Conversational Agent', value: 'conversationalAgent' },
							{ name: 'Tools Agent', value: 'toolsAgent' },
						],
						default: 'conversationalAgent',
					},
					{
						displayName: 'Max Iterations',
						name: 'maxIterations',
						type: 'number',
						default: 10,
						displayOptions: { show: { agent: ['toolsAgent'] } },
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithAgent);
			// Should NOT create combinations based on agent
			expect(combinations).toEqual([]);
		});

		it('should still split by mode - mode benefits from splitting', () => {
			const nodeWithMode: NodeTypeDescription = {
				name: 'n8n-nodes-base.code',
				displayName: 'Code',
				group: ['transform'],
				version: 2,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Run Once for All Items', value: 'runOnceForAllItems' },
							{ name: 'Run Once for Each Item', value: 'runOnceForEachItem' },
						],
						default: 'runOnceForAllItems',
					},
					{
						displayName: 'JavaScript Code',
						name: 'jsCode',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['runOnceForAllItems', 'runOnceForEachItem'] } },
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithMode);
			// Mode SHOULD create combinations
			expect(combinations).toContainEqual({ mode: 'runOnceForAllItems' });
			expect(combinations).toContainEqual({ mode: 'runOnceForEachItem' });
		});

		it('should NOT split by mode when mode has non-version displayOptions', () => {
			// This simulates ChatTrigger where mode has displayOptions: { show: { public: [true] } }
			// When mode is conditionally shown, splitting by mode creates incorrect combinations
			const nodeWithConditionalMode: NodeTypeDescription = {
				name: 'n8n-nodes-langchain.chatTrigger',
				displayName: 'Chat Trigger',
				group: ['trigger'],
				version: 1,
				inputs: [],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Hosted Chat', value: 'hostedChat' },
							{ name: 'Webhook', value: 'webhook' },
						],
						default: 'hostedChat',
						// This is the key difference - mode has displayOptions
						displayOptions: { show: { public: [true] } },
					},
					{
						displayName: 'Some Property',
						name: 'someProperty',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['hostedChat'] } },
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithConditionalMode);
			// Should NOT create combinations based on mode when mode has displayOptions
			expect(combinations).toEqual([]);
		});

		it('should still split by mode when mode only has @version displayOptions', () => {
			// Version-only displayOptions are fine - version filtering is handled separately
			const nodeWithVersionOnlyMode: NodeTypeDescription = {
				name: 'test.node',
				displayName: 'Test',
				group: ['transform'],
				version: 2,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Option A', value: 'optionA' },
							{ name: 'Option B', value: 'optionB' },
						],
						default: 'optionA',
						// Only @version in displayOptions - this should be allowed
						displayOptions: { show: { '@version': [{ _cnd: { gte: 2 } }] } },
					},
					{
						displayName: 'Some Property',
						name: 'someProperty',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['optionA'] } },
					},
				],
			};

			const combinations = generateTypes.extractDiscriminatorCombinations(nodeWithVersionOnlyMode);
			// Should still split by mode - version displayOptions are allowed
			expect(combinations).toContainEqual({ mode: 'optionA' });
			expect(combinations).toContainEqual({ mode: 'optionB' });
		});
	});

	describe('getPropertiesForCombination', () => {
		it('should return properties applicable to message/send combination', () => {
			const props = generateTypes.getPropertiesForCombination(mockGmailNode, {
				resource: 'message',
				operation: 'send',
			});

			const propNames = props.map((p) => p.name);
			expect(propNames).toContain('to');
			expect(propNames).toContain('subject');
			expect(propNames).toContain('message');
			expect(propNames).toContain('options');
			// Should NOT contain properties for other operations
			expect(propNames).not.toContain('messageId');
			expect(propNames).not.toContain('labelName');
			expect(propNames).not.toContain('labelId');
		});

		it('should return properties applicable to label/create combination', () => {
			const props = generateTypes.getPropertiesForCombination(mockGmailNode, {
				resource: 'label',
				operation: 'create',
			});

			const propNames = props.map((p) => p.name);
			expect(propNames).toContain('labelName');
			// Should NOT contain message properties
			expect(propNames).not.toContain('to');
			expect(propNames).not.toContain('subject');
			expect(propNames).not.toContain('message');
		});
	});

	describe('generateDiscriminatedUnion', () => {
		it('should generate discriminated union types for Gmail node', () => {
			const result = generateTypes.generateDiscriminatedUnion(mockGmailNode);

			// Should contain individual params types
			expect(result).toContain('type MessageSendParams = {');
			expect(result).toContain('type MessageGetParams = {');
			expect(result).toContain('type LabelCreateParams = {');

			// Should contain discriminator fields
			expect(result).toContain("resource: 'message'");
			expect(result).toContain("operation: 'send'");

			// Should NOT contain a params type for all the combinations together
			expect(result).not.toMatch(/^type Params\b/m);
		});

		it('should route node-level extraTypeDefContent variations into matching narrowed types only', () => {
			const vectorStoreLikeNode: NodeTypeDescription & { builderHint?: unknown } = {
				name: 'n8n-nodes-test.vectorStoreLike',
				displayName: 'Vector Store Like',
				group: ['transform'],
				version: 1,
				inputs: ['main'],
				outputs: ['main'],
				builderHint: {
					extraTypeDefContent: [
						{
							displayOptions: { show: { mode: ['insert'] } },
							content: '<patterns>\n<pattern>insert example</pattern>\n</patterns>',
						},
						{
							displayOptions: { show: { mode: ['retrieve-as-tool'] } },
							content: '<patterns>\n<pattern>RAG example</pattern>\n</patterns>',
						},
					],
				},
				properties: [
					{
						displayName: 'Operation Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Insert', value: 'insert' },
							{ name: 'Retrieve as Tool', value: 'retrieve-as-tool' },
						],
						default: 'insert',
					},
					{
						displayName: 'Insert Field',
						name: 'insertField',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['insert'] } },
					},
					{
						displayName: 'Tool Description',
						name: 'toolDescription',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['retrieve-as-tool'] } },
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(vectorStoreLikeNode);

			// Each variation must land in the section of its own narrowed type — no cross-bleed.
			const sections = result.split('\n\n');
			const insertSection = sections.find((s) => s.includes('type InsertParams = {'));
			const retrieveSection = sections.find((s) => s.includes('type RetrieveAsToolParams = {'));
			expect(insertSection).toBeDefined();
			expect(retrieveSection).toBeDefined();

			// The content is in line comments, with its tags verbatim.
			expect(insertSection!).toContain('// <pattern>insert example</pattern>');
			expect(insertSection!).not.toContain('RAG example');

			expect(retrieveSection!).toContain('<pattern>RAG example</pattern>');
			expect(retrieveSection!).not.toContain('insert example');
		});

		it('should not duplicate an unconditional node-level variation across narrowed types (file header only)', () => {
			const node: NodeTypeDescription & { builderHint?: unknown } = {
				name: 'n8n-nodes-test.unconditional',
				displayName: 'Unconditional',
				group: ['transform'],
				version: 1,
				inputs: ['main'],
				outputs: ['main'],
				builderHint: {
					extraTypeDefContent: [{ content: 'unconditional only' }],
				},
				properties: [
					{
						displayName: 'Operation Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Insert', value: 'insert' },
							{ name: 'Retrieve', value: 'retrieve' },
						],
						default: 'insert',
					},
					{
						displayName: 'Insert Field',
						name: 'insertField',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['insert'] } },
					},
				],
			};

			// Unconditional content does NOT appear inside narrowed type bodies —
			// it's reserved for the file-level node header.
			const result = generateTypes.generateDiscriminatedUnion(node);
			expect(result).not.toContain('unconditional only');

			// The header of the run-time definition emits it exactly once.
			const file = generateTypes.generateNodeTypeFile(node);
			expect(file).toContain('// unconditional only');
			expect(file.match(/unconditional only/g)?.length).toBe(1);
		});

		it('should skip variations whose displayOptions do not match the combo', () => {
			const node: NodeTypeDescription & { builderHint?: unknown } = {
				name: 'n8n-nodes-test.partialMatch',
				displayName: 'Partial Match',
				group: ['transform'],
				version: 1,
				inputs: ['main'],
				outputs: ['main'],
				builderHint: {
					extraTypeDefContent: [
						{
							displayOptions: { show: { mode: ['unknownMode'] } },
							content: 'should NOT appear',
						},
					],
				},
				properties: [
					{
						displayName: 'Operation Mode',
						name: 'mode',
						type: 'options',
						options: [
							{ name: 'Insert', value: 'insert' },
							{ name: 'Retrieve', value: 'retrieve' },
						],
						default: 'insert',
					},
					{
						displayName: 'Insert Field',
						name: 'insertField',
						type: 'string',
						default: '',
						displayOptions: { show: { mode: ['insert'] } },
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(node);
			expect(result).not.toContain('should NOT appear');
		});

		it('should generate one params type for HTTP Request (no discriminators)', () => {
			const result = generateTypes.generateDiscriminatedUnion(mockHttpRequestNode);

			// Should have a single params type
			expect(result.match(/^type \w+ = /gm)).toEqual(['type Params = ']);

			// Should include authentication as a regular property (not split by it)
			expect(result).toContain('authentication?:');
			expect(result).toContain("'none'");
			expect(result).toContain("'predefinedCredentialType'");
			expect(result).toContain("'genericCredentialType'");
		});

		it('should include promptType as a regular property in Agent node config', () => {
			const agentNode: NodeTypeDescription = {
				name: '@n8n/n8n-nodes-langchain.agent',
				displayName: 'AI Agent',
				group: ['transform'],
				version: 3.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Prompt Type',
						name: 'promptType',
						type: 'options',
						options: [
							{ name: 'Auto', value: 'auto' },
							{ name: 'Define', value: 'define' },
						],
						default: 'auto',
					},
					{
						displayName: 'Text',
						name: 'text',
						type: 'string',
						required: true,
						default: '',
					},
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						options: [
							{
								displayName: 'System Message',
								name: 'systemMessage',
								type: 'string',
								default: 'You are a helpful assistant',
							},
						],
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(agentNode);

			// Should have a single params type (not split by promptType)
			expect(result.match(/^type \w+ = /gm)).toEqual(['type Params = ']);

			// Should include promptType as a regular property with union type
			expect(result).toContain('promptType?:');
			expect(result).toContain("'auto'");
			expect(result).toContain("'define'");

			// Should include options with nested structure (not Record<string, unknown>)
			expect(result).toContain('options?:');
			expect(result).toContain('systemMessage?:');
		});

		it('should merge duplicate collection properties with different options', () => {
			// This test covers the ChatTrigger scenario where multiple 'options' collections
			// with different displayOptions contain different nested options
			const nodeWithDuplicateOptions: NodeTypeDescription = {
				name: 'n8n-nodes-base.chatTrigger',
				displayName: 'Chat Trigger',
				group: ['trigger'],
				version: 1.4,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						displayName: 'Public',
						name: 'public',
						type: 'boolean',
						default: false,
					},
					// First options collection - only for public: false
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						displayOptions: {
							show: { public: [false] },
						},
						options: [
							{
								displayName: 'Allow File Uploads',
								name: 'allowFileUploads',
								type: 'boolean',
								default: false,
							},
							{
								displayName: 'Response Mode',
								name: 'responseMode',
								type: 'options',
								default: 'lastNode',
								options: [
									{ name: 'Last Node', value: 'lastNode' },
									{ name: 'Response Node', value: 'responseNode' },
								],
							},
						],
					},
					// Second options collection - for public: true, contains loadPreviousSession
					{
						displayName: 'Options',
						name: 'options',
						type: 'collection',
						default: {},
						displayOptions: {
							show: { public: [true] },
						},
						options: [
							{
								displayName: 'Load Previous Session',
								name: 'loadPreviousSession',
								type: 'options',
								default: 'notSupported',
								options: [
									{ name: 'Not Supported', value: 'notSupported' },
									{ name: 'From Memory', value: 'memory' },
								],
							},
							{
								displayName: 'Input Placeholder',
								name: 'inputPlaceholder',
								type: 'string',
								default: 'Type your message...',
							},
						],
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(nodeWithDuplicateOptions);

			// Should have options property
			expect(result).toContain('options?:');

			// Should include options from FIRST collection
			expect(result).toContain('allowFileUploads?:');
			expect(result).toContain('responseMode?:');

			// Should ALSO include options from SECOND collection (the merged ones)
			expect(result).toContain('loadPreviousSession?:');
			expect(result).toContain('inputPlaceholder?:');
		});
	});

	// =========================================================================
	// JSDoc Generation Tests
	// =========================================================================

	describe('generatePropertyComment', () => {
		const commentOf = (prop: NodeProperty): string =>
			generateTypes.generatePropertyComment(prop).join('\n');

		it('should generate a line comment with the description', () => {
			const prop: NodeProperty = {
				name: 'url',
				displayName: 'URL',
				type: 'string',
				description: 'The URL to make the request to',
				default: '',
			};
			const result = commentOf(prop);
			expect(result).toBe('// The URL to make the request to');
		});

		it('should pack the description and the tags into one line', () => {
			const prop: NodeProperty = {
				name: 'method',
				displayName: 'Method',
				type: 'options',
				description: 'The request method to use',
				default: 'GET',
				displayOptions: { show: { sendRequest: [true] } },
			};
			expect(commentOf(prop)).toBe(
				'// The request method to use @displayOptions.show sendRequest=true @default GET',
			);
		});

		it.each([
			['subject', 'Subject', undefined],
			['options', 'Options', undefined],
			['name', 'Name', 'Name'],
			['emailType', 'Email Type', undefined],
			['additionalFields', 'Additional Fields', 'Additional fields to add'],
			['stringValue', 'Value', undefined],
		])(
			'should drop a description that only repeats the name %s',
			(name, displayName, description) => {
				const prop: NodeProperty = { name, displayName, description, type: 'string', default: '' };
				expect(generateTypes.generatePropertyComment(prop)).toEqual([]);
			},
		);

		it('should keep a display name that says more than the name', () => {
			const prop: NodeProperty = {
				name: 'assignments',
				displayName: 'Fields to Set',
				type: 'assignmentCollection',
				default: {},
			};
			expect(commentOf(prop)).toBe('// Fields to Set');
		});

		it('should emit the text once when the builder hint holds the description', () => {
			const prop: NodeProperty = {
				name: 'model',
				displayName: 'Model',
				type: 'string',
				description: 'The model to use.',
				builderHint: { propertyHint: 'The model to use. Keep the default unless the user asks.' },
				default: '',
			};
			expect(commentOf(prop)).toBe(
				'// @builderHint The model to use. Keep the default unless the user asks.',
			);
		});

		it('should emit the text once when the hint repeats the description', () => {
			const prop: NodeProperty = {
				name: 'limit',
				displayName: 'Limit',
				type: 'number',
				description: 'Max number of results to return',
				hint: 'Max number of results to return.',
				default: 50,
			};
			expect(commentOf(prop)).toBe('// @hint Max number of results to return. @default 50');
		});

		it.each([{}, [], { values: [{ name: '', value: '' }] }, '', null])(
			'should leave out the blank default %j',
			(blankDefault) => {
				const prop: NodeProperty = {
					name: 'headers',
					displayName: 'Headers',
					type: 'fixedCollection',
					default: blankDefault,
				};
				expect(generateTypes.generatePropertyComment(prop)).toEqual([]);
			},
		);

		it('should leave out the default of a resource locator without a value', () => {
			const prop: NodeProperty = {
				name: 'channelId',
				displayName: 'Channel',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				modes: [{ name: 'list', typeOptions: { searchListMethod: 'getChannels' } }, { name: 'id' }],
			};
			expect(commentOf(prop)).toBe('// @searchListMethod getChannels');
		});

		it('should include @default annotation', () => {
			const prop: NodeProperty = {
				name: 'timeout',
				displayName: 'Timeout',
				type: 'number',
				description: 'Request timeout',
				default: 10000,
			};
			const result = commentOf(prop);
			expect(result).toContain('@default 10000');
		});

		it('should skip @default annotation for multi-line string defaults', () => {
			const multiLineCSS = `:root {
  /* Colors */
  --chat--color--primary: #e74266;
  --chat--color--secondary: #20b69e;
}`;
			const prop: NodeProperty = {
				name: 'customCss',
				displayName: 'Custom CSS',
				type: 'string',
				description: 'Override default styling',
				default: multiLineCSS,
			};
			const result = commentOf(prop);
			// Should NOT include @default for multi-line strings (they are code, and long)
			expect(result).toBe('// Override default styling');
		});

		it('should include @default for single-line string defaults', () => {
			const prop: NodeProperty = {
				name: 'greeting',
				displayName: 'Greeting',
				type: 'string',
				description: 'Default greeting message',
				default: 'Hello, World!',
			};
			const result = commentOf(prop);
			expect(result).toContain('@default Hello, World!');
		});

		it('should fall back to the display name when there is no description', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Prompt (User Message)',
				type: 'string',
				default: '',
			};
			expect(commentOf(prop)).toBe('// Prompt (User Message)');
		});

		it('should decode HTML entities and strip HTML tags', () => {
			const prop: NodeProperty = {
				name: 'looseTypeValidation',
				displayName: 'Convert types where required',
				type: 'boolean',
				description:
					'E.g. for booleans &lt;code&gt;"false"&lt;/code&gt; or <code>0</code> will be cast to <b>false</b> &amp; kept.<br>Applies to <token> values',
				default: false,
			};
			expect(commentOf(prop)).toBe(
				'// E.g. for booleans "false" or 0 will be cast to false & kept. Applies to <token> values @default false',
			);
		});

		it('should drop the sentence that the editor shows on every dynamic list', () => {
			const prop: NodeProperty = {
				name: 'teamId',
				displayName: 'Team Name or ID',
				type: 'options',
				description:
					'The team to use. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
				typeOptions: { loadOptionsMethod: 'getTeams' },
				default: '',
			};
			expect(commentOf(prop)).toBe('// The team to use. @loadOptionsMethod getTeams');
		});

		it('should include hint in the comment when provided', () => {
			const prop: NodeProperty = {
				name: 'limit',
				displayName: 'Limit',
				type: 'number',
				description: 'Max number of results to return',
				hint: 'If empty, all the records will be returned',
				default: 50,
			};
			const result = commentOf(prop);
			// Should include hint with @hint tag
			expect(result).toContain('@hint If empty, all the records will be returned');
		});

		it('should keep the URL of a link as plain text', () => {
			const prop: NodeProperty = {
				name: 'schema',
				displayName: 'Schema',
				type: 'string',
				description: 'Output schema',
				hint: 'Generate one at <a href="https://example.com">Example</a>',
				default: '',
			};
			const result = commentOf(prop);
			expect(result).toBe('// Output schema @hint Generate one at Example (https://example.com)');
		});

		it('should drop a link to the general n8n documentation', () => {
			const prop: NodeProperty = {
				name: 'jsCode',
				displayName: 'JavaScript',
				type: 'string',
				description:
					'Code to run. Use <a href="https://docs.n8n.io/code/builtin/">built-in methods</a>. <a href="https://docs.n8n.io/nodes/n8n-nodes-base.function">Learn more</a>.',
				default: '',
			};
			expect(commentOf(prop)).toBe('// Code to run. Use built-in methods.');
		});

		it('should include displayOptions.show in the comment when provided', () => {
			const prop: NodeProperty = {
				name: 'jsCode',
				displayName: 'JavaScript Code',
				type: 'string',
				description: 'JavaScript code to execute',
				default: '',
				displayOptions: {
					show: {
						language: ['javaScript'],
						mode: ['runOnceForAllItems'],
					},
				},
			};
			const result = commentOf(prop);
			// Should include @displayOptions.show tag with conditions
			expect(result).toContain('@displayOptions.show language=javaScript, mode=runOnceForAllItems');
		});

		it('should write a condition value that is not a plain word as JSON', () => {
			const prop: NodeProperty = {
				name: 'field',
				displayName: 'Field',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						enabled: [true],
						label: ['true', '', 'two words'],
						count: [{ _cnd: { gte: 2 } }],
					},
				},
			};
			expect(commentOf(prop)).toBe(
				'// @displayOptions.show enabled=true, label="true"|""|"two words", count={"_cnd":{"gte":2}}',
			);
		});

		it('should include displayOptions.hide in the comment when provided', () => {
			const prop: NodeProperty = {
				name: 'advancedField',
				displayName: 'Advanced Field',
				type: 'string',
				description: 'An advanced field',
				default: '',
				displayOptions: {
					hide: {
						mode: ['simple'],
					},
				},
			};
			const result = commentOf(prop);
			// Should include @displayOptions.hide tag with conditions
			expect(result).toContain('@displayOptions.hide mode=simple');
		});

		it('should include both show and hide displayOptions when both provided', () => {
			const prop: NodeProperty = {
				name: 'complexField',
				displayName: 'Complex Field',
				type: 'string',
				description: 'A complex conditional field',
				default: '',
				displayOptions: {
					show: {
						resource: ['contact', 'deal'],
					},
					hide: {
						operation: ['delete'],
					},
				},
			};
			const result = commentOf(prop);
			expect(result).toContain('@displayOptions.show resource=contact|deal');
			expect(result).toContain('@displayOptions.hide operation=delete');
		});

		it('should include builderHint in the comment when provided', () => {
			const prop: NodeProperty = {
				name: 'interval',
				displayName: 'Trigger Interval',
				type: 'fixedCollection',
				description: 'Configure when the workflow triggers',
				builderHint: {
					propertyHint:
						'You can add multiple intervals to trigger at different times. Use Custom (Cron) for more specific scheduling patterns.',
				},
				default: {},
			};
			const result = commentOf(prop);
			// Should include builderHint with @builderHint tag
			expect(result).toContain('@builderHint You can add multiple intervals');
			expect(result).toContain('Use Custom (Cron) for more specific scheduling patterns.');
		});

		it('should strip HTML in builderHint text', () => {
			const prop: NodeProperty = {
				name: 'customCode',
				displayName: 'Custom Code',
				type: 'string',
				description: 'Custom code to execute',
				builderHint: {
					propertyHint: 'See <a href="https://docs.example.com">documentation</a> for examples',
				},
				default: '',
			};
			const result = commentOf(prop);
			expect(result).toContain(
				'@builderHint See documentation (https://docs.example.com) for examples',
			);
		});

		it('should keep the lines of a multi-line builderHint', () => {
			const prop: NodeProperty = {
				name: 'conditions',
				displayName: 'Conditions',
				type: 'filter',
				builderHint: { propertyHint: 'Rules:\n- first rule\n\n- second rule' },
				default: {},
				displayOptions: { show: { mode: ['rules'] } },
			};
			expect(generateTypes.generatePropertyComment(prop)).toEqual([
				'// @builderHint Rules:',
				'// - first rule',
				'// - second rule @displayOptions.show mode=rules',
			]);
		});

		it('should include unconditional extraTypeDefContent variation below @builderHint, preserving line breaks and tags verbatim', () => {
			const prop: NodeProperty = {
				name: 'columns',
				displayName: 'Columns',
				type: 'resourceMapper',
				description: 'Column mapping',
				builderHint: {
					propertyHint: 'Pass the full resourceMapper object',
					extraTypeDefContent: [
						{
							content:
								'<patterns>\n<pattern title="autoMap">\ncolumns: { mappingMode: \'autoMapInputData\' }\n</pattern>\n</patterns>',
						},
					],
				},
				default: {},
			};
			const result = commentOf(prop);
			expect(result).toBe(
				[
					'// Column mapping @builderHint Pass the full resourceMapper object',
					'// <patterns>',
					'// <pattern title="autoMap">',
					"// columns: { mappingMode: 'autoMapInputData' }",
					'// </pattern>',
					'// </patterns>',
				].join('\n'),
			);
			// Angle brackets in variation content must NOT be HTML-escaped — the LLM
			// must see the tags verbatim so it can use them as structural cues.
			expect(result).not.toContain('&lt;patterns&gt;');
			expect(result).not.toContain('&lt;pattern title=');
		});

		it('should keep a closing block-comment sequence inside variation content verbatim', () => {
			const prop: NodeProperty = {
				name: 'foo',
				displayName: 'Foo',
				type: 'string',
				description: 'Foo',
				builderHint: {
					propertyHint: 'msg',
					extraTypeDefContent: [{ content: 'block end */ inside example' }],
				},
				default: '',
			};
			const result = commentOf(prop);
			// A line comment has no end marker, so the content needs no escape.
			expect(result).toContain('// block end */ inside example');
		});

		it('should skip param-level variations whose displayOptions cannot be evaluated at file/property scope', () => {
			// Param-level emission (generatePropertyComment) has
			// no discriminator combo, so any gated variation is dropped — those belong on the
			// node-level builderHint where the codegen can route them per narrowed type.
			const prop: NodeProperty = {
				name: 'foo',
				displayName: 'Foo',
				type: 'string',
				description: 'Foo',
				builderHint: {
					propertyHint: 'msg',
					extraTypeDefContent: [
						{ displayOptions: { show: { mode: ['insert'] } }, content: 'gated content' },
						{ content: 'always shown' },
					],
				},
				default: '',
			};
			const result = commentOf(prop);
			expect(result).toContain('always shown');
			expect(result).not.toContain('gated content');
		});
	});

	describe('generateNodeTypeFile header', () => {
		/** The comment lines above the first type of a definition. */
		const headerOf = (node: NodeTypeDescription): string => {
			const lines = generateTypes.generateNodeTypeFile(node).split('\n');
			const end = lines.findIndex((line) => !line.startsWith('//'));
			return lines.slice(0, end === -1 ? lines.length : end).join('\n');
		};

		it('should start with the display name, the version and the description', () => {
			const result = generateTypes.generateNodeTypeFile(mockGmailNode);
			expect(result.split('\n')[0]).toBe('// Gmail v2.1 — Send and receive emails using Gmail');
		});

		it('should show the compact SDK call with the credential keys on the second line', () => {
			const result = generateTypes.generateNodeTypeFile(mockGmailNode);
			expect(result.split('\n')[1]).toBe(
				"// node('gmail', name, params, { credentials: { gmailOAuth2 } })",
			);
		});

		it('should mark an optional credential and list the alternatives', () => {
			const result = generateTypes.generateNodeTypeFile(mockHttpRequestNode);
			expect(result.split('\n')[1]).toBe(
				"// node('httpRequest', name, params, { credentials: { httpBasicAuth? | httpDigestAuth? | httpHeaderAuth? } })",
			);
		});

		it('should describe the default version when the node has a later opt-in version', () => {
			const node = { ...mockGmailNode, version: [2, 2.1, 3], defaultVersion: 2.1 };
			const [title, usage] = generateTypes.generateNodeTypeFile(node).split('\n');
			expect(title).toBe('// Gmail v2.1 — Send and receive emails using Gmail');
			expect(usage).toBe("// node('gmail', name, params, { credentials: { gmailOAuth2 } })");
		});

		it('should name the version in the call of an entry without the default version', () => {
			const older = { ...mockGmailNode, version: [1], defaultVersion: 2.1 };
			const result = generateTypes.generateNodeTypeFile([older, mockGmailNode]);
			const usages = result.split('\n').filter((line) => line.startsWith("// node('gmail'"));
			expect(usages).toEqual([
				"// node('gmail', name, params, { credentials: { gmailOAuth2 } })",
				"// node('gmail', name, params, { version: 1, credentials: { gmailOAuth2 } })",
			]);
		});

		it('should keep the full node type of a package that has no short form', () => {
			const community = { ...mockHttpRequestNode, name: 'n8n-nodes-acme.acme', credentials: [] };
			expect(generateTypes.generateNodeTypeFile(community).split('\n')[1]).toBe(
				"// node('n8n-nodes-acme.acme', name, params)",
			);
		});

		it.each([
			['n8n-nodes-base.if', 'ifElse(name, params)'],
			['n8n-nodes-base.switch', 'switchCase(name, params)'],
			['n8n-nodes-base.merge', 'merge(name, params)'],
			['n8n-nodes-base.splitInBatches', 'splitInBatches(name, params)'],
		])('should use the factory of its own for %s', (name, usage) => {
			const node = { ...mockHttpRequestNode, name, credentials: [] };
			expect(generateTypes.generateNodeTypeFile(node).split('\n')[1]).toBe(`// ${usage}`);
		});

		it('should show the tool variant of a node that is usable as a tool', () => {
			const result = headerOf({ ...mockGmailNode, usableAsTool: true });
			expect(result.split('\n')[2]).toBe("// As AI tool: tool('gmailTool', ...)");
		});

		it('should emit node-level @builderHint searchHint at the file header', () => {
			const node = {
				...mockGmailNode,
				builderHint: {
					searchHint: 'AI Agent — wire subnodes via the config object',
				},
			};
			const result = headerOf(node);
			expect(result).toContain('// @builderHint AI Agent — wire subnodes via the config object');
		});

		it('should mark a hidden node as deprecated above the call to copy', () => {
			const node = { ...mockGmailNode, hidden: true };

			const result = headerOf(node);

			expect(result).toContain('// @deprecated');
			expect(result).toContain('Do not use it in a new workflow');
			// The reader must meet the marker before the call and the parameters.
			expect(result.indexOf('@deprecated')).toBeLessThan(result.indexOf("node('gmail'"));
		});

		it('should name the replacement node from the builder hint of a hidden node', () => {
			const node = {
				...mockGmailNode,
				hidden: true,
				builderHint: { searchHint: 'Use `n8n-nodes-base.httpRequestTool` instead.' },
			};

			const result = headerOf(node);

			expect(result).toContain('@deprecated');
			expect(result).toContain('@builderHint Use `n8n-nodes-base.httpRequestTool` instead.');
		});

		it('should not mark a visible node as deprecated', () => {
			const result = generateTypes.generateNodeTypeFile(mockGmailNode);

			expect(result).not.toContain('@deprecated');
		});

		it('should emit unconditional extraTypeDefContent variations at the file header but skip gated ones', () => {
			const node = {
				...mockGmailNode,
				builderHint: {
					extraTypeDefContent: [
						{ content: '<patterns>\n<pattern>always</pattern>\n</patterns>' },
						{
							displayOptions: { show: { mode: ['insert'] } },
							content: '<patterns>\n<pattern>insert-only</pattern>\n</patterns>',
						},
					],
				},
			};
			const result = headerOf(node);
			// Unconditional variation lands at file header.
			expect(result).toContain('// <pattern>always</pattern>');
			// Gated variation does NOT — it goes to the section of the combination it matches.
			expect(result).not.toContain('insert-only');
		});
	});

	// =========================================================================
	// Version Handling Tests
	// =========================================================================

	describe('propertyAppliesToVersion', () => {
		it('should return true when property has no displayOptions', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Text',
				type: 'string',
				default: '',
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(true);
		});

		it('should return true when property has simple version array and version is included', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Text',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						'@version': [3, 3.1],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(true);
		});

		it('should return false when property has simple version array and version is not included', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Text',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						'@version': [3],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(false);
		});

		it('should handle gte (greater than or equal) version condition', () => {
			const prop: NodeProperty = {
				name: 'promptType',
				displayName: 'Prompt Type',
				type: 'options',
				default: 'auto',
				displayOptions: {
					show: {
						'@version': [{ _cnd: { gte: 3.1 } }],
					},
				},
			};
			// Version 3.1 should match gte 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(true);
			// Version 3.2 should match gte 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3.2)).toBe(true);
			// Version 3 should NOT match gte 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3)).toBe(false);
		});

		it('should handle lt (less than) version condition', () => {
			const prop: NodeProperty = {
				name: 'promptType',
				displayName: 'Prompt Type',
				type: 'options',
				default: 'auto',
				displayOptions: {
					show: {
						'@version': [{ _cnd: { lt: 3.1 } }],
					},
				},
			};
			// Version 3 should match lt 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3)).toBe(true);
			// Version 2.5 should match lt 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 2.5)).toBe(true);
			// Version 3.1 should NOT match lt 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(false);
			// Version 3.2 should NOT match lt 3.1
			expect(generateTypes.propertyAppliesToVersion(prop, 3.2)).toBe(false);
		});

		it('should handle gt (greater than) version condition', () => {
			const prop: NodeProperty = {
				name: 'newFeature',
				displayName: 'New Feature',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						'@version': [{ _cnd: { gt: 2 } }],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 2.1)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 3)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 2)).toBe(false);
			expect(generateTypes.propertyAppliesToVersion(prop, 1.9)).toBe(false);
		});

		it('should handle lte (less than or equal) version condition', () => {
			const prop: NodeProperty = {
				name: 'legacyFeature',
				displayName: 'Legacy Feature',
				type: 'boolean',
				default: false,
				displayOptions: {
					show: {
						'@version': [{ _cnd: { lte: 2 } }],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 2)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 1.9)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 2.1)).toBe(false);
			expect(generateTypes.propertyAppliesToVersion(prop, 3)).toBe(false);
		});

		it('should handle eq (equal) version condition', () => {
			const prop: NodeProperty = {
				name: 'modelName',
				displayName: 'Model',
				type: 'options',
				default: 'models/gemini-2.5-flash',
				displayOptions: {
					show: {
						'@version': [{ _cnd: { eq: 1 } }],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 1)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 1.1)).toBe(false);
			expect(generateTypes.propertyAppliesToVersion(prop, 2)).toBe(false);
		});

		it('should handle not (not equal) version condition', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Text',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						'@version': [{ _cnd: { not: 2 } }],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 1)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 2)).toBe(false);
			expect(generateTypes.propertyAppliesToVersion(prop, 2.1)).toBe(true);
		});

		it('should handle between version condition', () => {
			const prop: NodeProperty = {
				name: 'text',
				displayName: 'Text',
				type: 'string',
				default: '',
				displayOptions: {
					show: {
						'@version': [{ _cnd: { between: { from: 2, to: 3 } } }],
					},
				},
			};
			expect(generateTypes.propertyAppliesToVersion(prop, 2)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 2.5)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 3)).toBe(true);
			expect(generateTypes.propertyAppliesToVersion(prop, 1.9)).toBe(false);
			expect(generateTypes.propertyAppliesToVersion(prop, 3.1)).toBe(false);
		});
	});

	describe('filterPropertiesForVersion with per-version default overrides', () => {
		// The light-versioning pattern: the same property is declared twice with
		// version-gated defaults (e.g. LmChatGoogleGemini's modelName). An `eq`
		// gate that isn't enforced leaks the old property into newer versions'
		// typedefs, where the emitter keeps the first (old) duplicate.
		const oldDefault: NodeProperty = {
			name: 'modelName',
			displayName: 'Model',
			type: 'options',
			default: 'models/old-model',
			displayOptions: {
				show: {
					'@version': [{ _cnd: { eq: 1 } }],
				},
			},
		};
		const newDefault: NodeProperty = {
			...oldDefault,
			default: 'models/new-model',
			displayOptions: {
				show: {
					'@version': [{ _cnd: { gte: 1.1 } }],
				},
			},
		};

		it('should keep only the matching duplicate for each version', () => {
			const v1 = generateTypes.filterPropertiesForVersion([oldDefault, newDefault], 1);
			expect(v1.map((p) => p.default)).toEqual(['models/old-model']);

			const v11 = generateTypes.filterPropertiesForVersion([oldDefault, newDefault], 1.1);
			expect(v11.map((p) => p.default)).toEqual(['models/new-model']);
		});

		it('should emit the version-correct @default in the generated type file', () => {
			const node: NodeTypeDescription = {
				name: '@n8n/n8n-nodes-langchain.lmChatExample',
				displayName: 'Example Chat Model',
				description: 'Example',
				group: ['transform'],
				version: [1, 1.1],
				inputs: [],
				outputs: ['ai_languageModel'],
				properties: [oldDefault, newDefault],
			};

			const content = generateTypes.generateSingleVersionTypeFile(node, 1.1);
			expect(content).toContain('@default models/new-model');
			expect(content).not.toContain('@default models/old-model');
		});
	});

	describe('filterPropertiesForVersion with nested @version gates', () => {
		const botProfile = (version: unknown, description: string): NodeProperty => ({
			displayName: 'Bot Profile',
			name: 'botProfile',
			type: 'string',
			default: '',
			description,
			displayOptions: { show: { '@version': [version] } },
		});
		const otherOptions: NodeProperty = {
			name: 'otherOptions',
			displayName: 'Options',
			type: 'collection',
			default: {},
			options: [
				{ displayName: 'Link Names', name: 'link_names', type: 'boolean', default: false },
				botProfile({ _cnd: { lte: 2.5 } }, 'old'),
				botProfile({ _cnd: { gte: 2.6 } }, 'new'),
			],
		};
		const formFields: NodeProperty = {
			name: 'formFields',
			displayName: 'Form Fields',
			type: 'fixedCollection',
			default: {},
			options: [
				{
					displayName: 'Values',
					name: 'values',
					values: [
						botProfile({ _cnd: { lt: 2.4 } }, 'old'),
						botProfile({ _cnd: { gte: 2.4 } }, 'new'),
					],
				},
			],
		};

		it('should filter collection options by version', () => {
			const [result] = generateTypes.filterPropertiesForVersion([otherOptions], 2.7);
			expect(result.options?.map((o) => o.description ?? o.name)).toEqual(['link_names', 'new']);
		});

		it('should filter fixedCollection values by version', () => {
			const [result] = generateTypes.filterPropertiesForVersion([formFields], 2.3);
			expect(result.options?.[0].values?.map((v) => v.description)).toEqual(['old']);
		});

		it('should return the same object when nothing is gated', () => {
			const plain: NodeProperty = {
				name: 'options',
				displayName: 'Options',
				type: 'collection',
				default: {},
				options: [{ displayName: 'Timeout', name: 'timeout', type: 'number', default: 10 }],
			};
			const [result] = generateTypes.filterPropertiesForVersion([plain], 1);
			expect(result).toBe(plain);
		});

		it('should emit only the version-correct nested variant in the type file', () => {
			const node: NodeTypeDescription = {
				name: 'n8n-nodes-base.slackLike',
				displayName: 'Slack Like',
				group: ['output'],
				version: [2.5, 2.7],
				inputs: ['main'],
				outputs: ['main'],
				properties: [otherOptions],
			};

			const content = generateTypes.generateSingleVersionTypeFile(node, 2.7);
			expect(content.match(/botProfile\?:/g)).toHaveLength(1);
			expect(content).toContain('botProfile?: string // new');
			expect(content).not.toContain('// old');
		});
	});

	describe('generatePropertyLine with conditional requirements', () => {
		const text: NodeProperty = {
			name: 'text',
			displayName: 'Message Text',
			type: 'string',
			default: '',
			required: true,
			displayOptions: {
				show: { resource: ['message'], operation: ['post'], messageType: ['text'] },
			},
		};

		it('should make a property optional when a residual condition gates it', () => {
			const line = generateTypes.generatePropertyLine(text, false, {
				resource: 'message',
				operation: 'post',
			});
			expect(line).toBe(
				'\ttext?: string // Message Text @displayOptions.show messageType=text @required when shown',
			);
		});

		it('should keep a property required when the combination satisfies every condition', () => {
			const line = generateTypes.generatePropertyLine(text, false, {
				resource: 'message',
				operation: 'post',
				messageType: 'text',
			});
			expect(line).toBe('\ttext: string // Message Text');
		});

		it('should treat a hide on a discriminator the combination does not match as decided', () => {
			// Oracle-style: `table` is hidden for execute, so in the insert file it is unconditional.
			const table: NodeProperty = {
				name: 'table',
				displayName: 'Table',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { hide: { operation: ['execute'] } },
			};
			const line = generateTypes.generatePropertyLine(table, false, { operation: 'insert' });
			expect(line).toBe('\ttable: string');
		});

		it('should keep a property required when only @version gates it', () => {
			const prop: NodeProperty = {
				...text,
				displayOptions: { show: { '@version': [{ _cnd: { gte: 2 } }] } },
			};
			const line = generateTypes.generatePropertyLine(prop, false);
			expect(line).toBe('\ttext: string // Message Text');
		});

		it('should not add the @required tag to an optional property', () => {
			const line = generateTypes.generatePropertyLine({ ...text, required: false }, true);
			expect(line).toMatch(/^\ttext\?: string /);
			expect(line).not.toContain('@required');
		});

		it('should put a comment of several lines above the property', () => {
			const line = generateTypes.generatePropertyLine(
				{ ...text, builderHint: { propertyHint: 'First line\nSecond line' }, displayOptions: {} },
				false,
			);
			expect(line).toBe(
				['\t// Message Text @builderHint First line', '\t// Second line', '\ttext: string'].join(
					'\n',
				),
			);
		});
	});

	describe('groupVersionsByProperties', () => {
		it('should group versions with identical properties', () => {
			// Mock nodes with same properties at different versions
			const nodes: NodeTypeDescription[] = [
				{ ...mockHttpRequestNode, version: 4.1, properties: mockHttpRequestNode.properties },
				{ ...mockHttpRequestNode, version: 4.2, properties: mockHttpRequestNode.properties },
				{
					...mockHttpRequestNode,
					version: 3,
					properties: mockHttpRequestNode.properties.slice(0, 3),
				},
			];

			const groups = generateTypes.groupVersionsByProperties(nodes);

			// Versions 4.1 and 4.2 should be grouped together
			expect(groups.length).toBe(2);
			const v4Group = groups.find((g) => g.versions.includes(4.2));
			expect(v4Group?.versions).toContain(4.1);
			expect(v4Group?.versions).toContain(4.2);
		});
	});

	describe('getHighestVersion', () => {
		it('should return highest version from array', () => {
			expect(generateTypes.getHighestVersion([1, 2, 2.1, 3])).toBe(3);
		});

		it('should handle single version', () => {
			expect(generateTypes.getHighestVersion(1)).toBe(1);
		});

		it('should handle decimal versions', () => {
			expect(generateTypes.getHighestVersion([4, 4.1, 4.2, 4.3])).toBe(4.3);
		});
	});

	describe('getDefaultVersion', () => {
		const entry = (version: number | number[], defaultVersion?: number): NodeTypeDescription => ({
			...mockGmailNode,
			version,
			defaultVersion,
		});

		it('should return defaultVersion when the node has that version', () => {
			expect(generateTypes.getDefaultVersion(entry([3, 3.1, 4], 3.1))).toBe(3.1);
		});

		it('should return the highest version when there is no defaultVersion', () => {
			expect(generateTypes.getDefaultVersion(entry([1, 2, 2.1]))).toBe(2.1);
			expect(generateTypes.getDefaultVersion(entry(1))).toBe(1);
		});

		it('should return the highest version when the node does not have defaultVersion', () => {
			expect(generateTypes.getDefaultVersion(entry([1, 2], 3))).toBe(2);
		});

		it('should use the description that has its own defaultVersion', () => {
			const entries = [entry(1, 2.1), entry([2, 2.1, 3], 2.1)];
			expect(generateTypes.getDefaultVersion(entries)).toBe(2.1);
		});

		it('should return the highest version of all descriptions when none has its defaultVersion', () => {
			expect(generateTypes.getDefaultVersion([entry([1, 1.1]), entry(2)])).toBe(2);
		});
	});

	describe('generateVersionIndexFile', () => {
		it('should re-export every version and name the default version in the header', () => {
			const node = { ...mockGmailNode, version: [2, 2.1, 3], defaultVersion: 2.1 };
			const content = generateTypes.generateVersionIndexFile(node, [2, 2.1, 3]);

			expect(content).toContain("export * from './v21';");
			expect(content).toContain("export * from './v3';");
			expect(content).toContain(' * Default version: 2.1\n');
		});

		it('should name the highest version when the node has no default version', () => {
			const content = generateTypes.generateVersionIndexFile(mockHttpRequestNode, [1, 4.2, 3]);

			expect(content).toContain(' * Default version: 4.2\n');
		});

		it('should use the default version that the caller gives', () => {
			const content = generateTypes.generateVersionIndexFile(
				mockGmailNode,
				[1, 2, 2.1],
				new Set(),
				2,
			);

			expect(content).toContain(' * Default version: 2\n');
		});
	});

	describe('generateIndexFile', () => {
		it('should generate re-exports for all nodes', () => {
			const nodes = [mockHttpRequestNode, mockGmailNode];
			const result = generateTypes.generateIndexFile(nodes);

			// Should re-export all nodes
			expect(result).toContain("export * from './nodes/n8n-nodes-base/httpRequest'");
			expect(result).toContain("export * from './nodes/n8n-nodes-base/gmail'");

			// Should have header
			expect(result).toContain('Generated Node Types');
			expect(result).toContain('Do not edit manually');

			// Should have AllNodeTypes union
			expect(result).toContain('AllNodeTypes');
			expect(result).toContain('HttpRequestNode');
			expect(result).toContain('GmailNode');
		});
	});

	describe('versionToTypeName', () => {
		it('should convert version number to valid identifier', () => {
			expect(generateTypes.versionToTypeName(4.2)).toBe('V42');
			expect(generateTypes.versionToTypeName(1)).toBe('V1');
			expect(generateTypes.versionToTypeName(2.1)).toBe('V21');
		});
	});

	// =========================================================================
	// File Generation Tests
	// =========================================================================

	describe('nodeNameToFileName', () => {
		it('should convert node name to valid file name', () => {
			expect(generateTypes.nodeNameToFileName('n8n-nodes-base.httpRequest')).toBe('httpRequest');
			expect(generateTypes.nodeNameToFileName('n8n-nodes-base.gmail')).toBe('gmail');
			expect(generateTypes.nodeNameToFileName('@n8n/n8n-nodes-langchain.lmChatOpenAi')).toBe(
				'lmChatOpenAi',
			);
		});
	});

	describe('getPackageName', () => {
		it('should extract package name from node type', () => {
			expect(generateTypes.getPackageName('n8n-nodes-base.httpRequest')).toBe('n8n-nodes-base');
			expect(generateTypes.getPackageName('@n8n/n8n-nodes-langchain.agent')).toBe(
				'n8n-nodes-langchain',
			);
		});
	});

	describe('generateNodeTypeFile', () => {
		it('should generate complete type file for Gmail node', () => {
			const result = generateTypes.generateNodeTypeFile(mockGmailNode);

			// Should have header with description
			expect(result).toContain('Gmail');
			expect(result).toContain('Send and receive emails using Gmail');

			// Should NOT have imports or exports: the text is read, not compiled
			expect(result).not.toMatch(/^import /m);
			expect(result).not.toMatch(/^export /m);

			// Should have one params type for each resource/operation, under a comment that names it
			expect(result).toContain(
				'// resource=message, operation=send: Send an email\ntype MessageSendParams = {',
			);
			expect(result).toContain('type LabelCreateParams = {');

			// Should show the node type and the credentials in the call to copy
			expect(result).toContain("// node('gmail', name, params, { credentials: { gmailOAuth2 } })");

			// Should NOT have the wrapper types that only made the file valid TypeScript
			expect(result).not.toContain('NodeConfig<');
			expect(result).not.toContain('CredentialReference');
			expect(result).not.toContain('Expression<');
			expect(result).not.toContain("type: 'n8n-nodes-base.gmail'");
		});

		it('should generate type file for HTTP Request (no discriminators)', () => {
			const result = generateTypes.generateNodeTypeFile(mockHttpRequestNode);

			// Should have one params type
			expect(result.match(/^type \w+ = /gm)).toEqual(['type Params = ']);

			// Should have method options
			expect(result).toContain("'GET'");
			expect(result).toContain("'POST'");
		});

		it('should mark trigger nodes correctly', () => {
			const result = generateTypes.generateNodeTypeFile(mockTriggerNode);

			// Should show the trigger factory in the call to copy
			expect(result.split('\n')[1]).toBe("// trigger('scheduleTrigger', name, params)");
		});

		it('should mark a node of the trigger group as a trigger when its outputs are dynamic', () => {
			const webhookLike = { ...mockTriggerNode, outputs: '={{ $parameter.outputs }}' };
			const result = generateTypes.generateNodeTypeFile(webhookLike);

			expect(result.split('\n')[1]).toBe("// trigger('scheduleTrigger', name, params)");
		});

		it('should not mark a node with dynamic inputs as a trigger', () => {
			// The inputs of AI Agent and Merge are an expression: unknown, not absent.
			const agentLike = {
				...mockHttpRequestNode,
				credentials: [],
				inputs: '={{ $parameter.inputs }}',
			};
			const result = generateTypes.generateNodeTypeFile(agentLike);

			expect(result.split('\n')[1]).toBe("// node('httpRequest', name, params)");
		});

		it('should not mark AI sub-tool nodes as triggers', () => {
			// AI sub-tool nodes (mcpClientTool, *Tool variants, etc.) have no main
			// input — but they emit on `ai_tool`, not `main`. Earlier the heuristic
			// classified them as triggers because it only checked inputs.
			const subToolNode: NodeTypeDescription = {
				name: 'n8n-nodes-langchain.mcpClientTool',
				displayName: 'MCP Client Tool',
				description: 'Use MCP-server tools as agent tools',
				group: ['output'],
				version: 1,
				inputs: [],
				outputs: [{ type: 'ai_tool', displayName: 'Tools' }],
				properties: [],
			};

			const result = generateTypes.generateNodeTypeFile(subToolNode);

			expect(result).not.toContain('trigger(');
			expect(result.split('\n')[1]).toBe(
				"// tool('n8n-nodes-langchain.mcpClientTool', name, params)",
			);
		});

		it('should generate types for constant expression connections (community node pattern)', () => {
			// Community nodes often wrap static connections in an expression
			// (e.g. firecrawl's `={{["main"]}}`); generation must not depend on
			// evaluating it.
			const dynamicNode: NodeTypeDescription = {
				name: 'n8n-nodes-firecrawl.firecrawl',
				displayName: 'Firecrawl',
				description: 'Scrape and crawl websites',
				group: ['transform'],
				version: 1,
				inputs: '={{["main"]}}',
				outputs: '={{["main"]}}',
				properties: [{ name: 'url', displayName: 'URL', type: 'string', default: '' }],
			};

			const result = generateTypes.generateNodeTypeFile(dynamicNode);

			// No ai_* literals in the expression: no subnode slots, not a trigger
			expect(result.split('\n')[1]).toBe("// node('n8n-nodes-firecrawl.firecrawl', name, params)");
			expect(result).toContain('url');
		});

		it('should generate types for dynamic expression inputs (agent pattern)', () => {
			const dynamicAgentNode: NodeTypeDescription = {
				name: 'n8n-nodes-custom.customAgent',
				displayName: 'Custom Agent',
				description: 'Agent with parameter-dependent inputs',
				group: ['transform'],
				version: 1,
				inputs: `={{
					((hasMemory) => {
						const inputs = [{ type: "main" }, { type: "ai_languageModel", required: true }];
						if (hasMemory) inputs.push({ type: "ai_memory" });
						return inputs;
					})($parameter.hasMemory)
				}}`,
				outputs: ['main'],
				properties: [{ name: 'prompt', displayName: 'Prompt', type: 'string', default: '' }],
			};

			// ai_* types are extracted lexically from the expression source.
			// Required status can't be reliably determined from expressions, so
			// all are optional unless declared via builderHint.inputs.
			const usage =
				"// node('n8n-nodes-custom.customAgent', name, params, { subnodes: { model? (one or array), memory? } })";

			// Single-text generator (runtime synthesis path)
			const runtimeResult = generateTypes.generateNodeTypeFile(dynamicAgentNode);
			expect(runtimeResult.split('\n')[1]).toBe(usage);
			expect(runtimeResult).toContain('prompt');

			// Per-version generator (build-time path)
			const versionResult = generateTypes.generateSingleVersionTypeFile(dynamicAgentNode, 1);
			expect(versionResult.split('\n')[1]).toBe(usage);
		});

		it('should emit helper type for resourceMapper properties', () => {
			const sheetsLikeNode: NodeTypeDescription = {
				name: 'n8n-nodes-base.googleSheets',
				displayName: 'Google Sheets',
				description: 'Read and write rows',
				group: ['transform'],
				version: 4.7,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						name: 'columns',
						displayName: 'Columns',
						type: 'resourceMapper',
						noDataExpression: true,
						default: { mappingMode: 'defineBelow', value: null },
						typeOptions: {
							loadOptionsDependsOn: ['sheetName.value'],
						},
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(sheetsLikeNode);

			expect(result).toContain('type ResourceMapperValue = { mappingMode: string;');
			expect(result).toContain('value?: null | Record<string, unknown>;');
			expect(result).toContain('matchingColumns?: string[];');
			expect(result).toContain('schema?: Array<{ id?: string;');
			expect(result).toContain('\tcolumns?: ResourceMapperValue //');
			expect(result).not.toContain('columns?: string');
		});

		it('should emit no helper type that the parameters do not use', () => {
			const result = generateTypes.generateNodeTypeFile(mockHttpRequestNode);

			expect(result.match(/^type \w+/gm)).toEqual(['type Params']);
		});

		it('should describe the filter value in full for a node without the short form', () => {
			const node: NodeTypeDescription = {
				...mockHttpRequestNode,
				name: 'n8n-nodes-acme.router',
				properties: [
					{ name: 'conditions', displayName: 'Conditions', type: 'filter', default: {} },
				],
			};
			const result = generateTypes.generateNodeTypeFile(node);

			expect(result).toContain(
				"type FilterValue = { conditions: FilterCondition[]; combinator: 'and'|'or'; options: {",
			);
			expect(result).not.toContain('FilterCondition[] |');
		});

		it.each([
			['n8n-nodes-base.if', 2.3],
			['n8n-nodes-base.filter', 2.3],
			['n8n-nodes-base.switch', 3.4],
		])('should describe the short filter value as the one to write for %s', (name, version) => {
			const node: NodeTypeDescription = {
				...mockHttpRequestNode,
				name,
				version,
				defaultVersion: version,
				properties: [
					{ name: 'conditions', displayName: 'Conditions', type: 'filter', default: {} },
				],
			};
			const result = generateTypes.generateNodeTypeFile(node);

			expect(result).toContain('// Write the conditions array.');
			expect(result).toContain(
				"type FilterValue = FilterCondition[] | { conditions: FilterCondition[]; combinator?: 'and'|'or'; options?: {",
			);
			expect(result).toContain('rightValue?: unknown');
		});

		it('should describe the short assignments value for Edit Fields (Set) v3.3+ only', () => {
			const setNode = (name: string, version: number): NodeTypeDescription => ({
				...mockHttpRequestNode,
				name,
				version,
				defaultVersion: version,
				properties: [
					{
						name: 'assignments',
						displayName: 'Fields to Set',
						type: 'assignmentCollection',
						default: {},
					},
				],
			});
			const short =
				'type AssignmentCollectionValue = Array<{ name: string; value: unknown; type?: ';
			const full =
				'type AssignmentCollectionValue = { assignments: Array<{ id: string; name: string; value: unknown; type: ';

			const current = generateTypes.generateNodeTypeFile(setNode('n8n-nodes-base.set', 3.4));
			expect(current).toContain('// Write the array of fields. The SDK adds id,');
			expect(current).toContain(short);

			expect(generateTypes.generateNodeTypeFile(setNode('n8n-nodes-base.set', 3.2))).toContain(
				full,
			);
			expect(generateTypes.generateNodeTypeFile(setNode('n8n-nodes-acme.set', 3.4))).toContain(
				full,
			);
		});

		it('should name the resource locator type when the parameters use it several times', () => {
			const locator = (name: string): NodeProperty => ({
				name,
				displayName: name,
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				modes: [{ name: 'list' }, { name: 'id' }],
			});
			const inline = "{ __rl: true; mode: 'list'|'id'; value: string; cachedResultName?: string }";
			const withLocators = (properties: NodeProperty[]): string =>
				generateTypes.generateNodeTypeFile({ ...mockHttpRequestNode, properties });

			const one = withLocators([locator('channelId')]);
			expect(one).toContain(`channelId?: ${inline}`);
			expect(one).not.toContain('ResourceLocator<');

			const two = withLocators([locator('channelId'), locator('userId')]);
			expect(two).toContain(
				'type ResourceLocator<Mode> = { __rl: true; mode: Mode; value: string; cachedResultName?: string }',
			);
			expect(two).toContain("channelId?: ResourceLocator<'list'|'id'>");
			expect(two).toContain("userId?: ResourceLocator<'list'|'id'>");
			expect(two).not.toContain(inline);
		});

		// Regression: required string with default: '' used to emit
		// `fieldToSplitOut?: ...` in the TS type, which dropped the required
		// signal to LLMs consuming the type. Empty defaults don't satisfy
		// required at runtime, so the type must not carry a `?` marker.
		it('marks required string with empty default as non-optional (no "?" in type)', () => {
			const splitOutLike: NodeTypeDescription = {
				name: 'n8n-nodes-base.splitOut',
				displayName: 'Split Out',
				description: 'Turn a list inside item(s) into separate items',
				group: ['transform'],
				version: 1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						name: 'fieldToSplitOut',
						displayName: 'Fields To Split Out',
						type: 'string',
						required: true,
						default: '',
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(splitOutLike);

			expect(result).toMatch(/^\tfieldToSplitOut: string\b/m);
			expect(result).not.toMatch(/fieldToSplitOut\?:/);
		});
	});

	// =========================================================================
	// Integration Tests
	// =========================================================================

	describe('loadNodeTypes', () => {
		const nodesPath = path.resolve(__dirname, '../../../nodes-base/dist/types/nodes.json');
		const hasNodesJson = fs.existsSync(nodesPath);

		it('should load nodes from nodes.json file', async () => {
			if (!hasNodesJson) {
				// Skip test if nodes.json doesn't exist
				expect(true).toBe(true);
				return;
			}

			// Pass package name to prefix node names
			const nodes = await generateTypes.loadNodeTypes(nodesPath, 'n8n-nodes-base');

			expect(Array.isArray(nodes)).toBe(true);
			expect(nodes.length).toBeGreaterThan(100); // Should have 400+ nodes

			// Should have HTTP Request node (with package prefix added)
			const httpNode = nodes.find((n) => n.name === 'n8n-nodes-base.httpRequest');
			expect(httpNode).toBeDefined();
			expect(httpNode?.displayName).toBe('HTTP Request');
		});
	});

	describe('full generation', () => {
		const outputDir = path.resolve(__dirname, '../types/generated');
		const nodesPath = path.resolve(__dirname, '../../../nodes-base/dist/types/nodes.json');
		const hasNodesJson = fs.existsSync(nodesPath);

		it('should generate valid TypeScript files', async () => {
			if (!hasNodesJson) {
				// Skip test if nodes.json doesn't exist
				expect(true).toBe(true);
				return;
			}

			// Run the generator
			await generateTypes.generateTypes();

			// Check that index.ts was created
			const indexPath = path.join(outputDir, 'index.ts');
			expect(fs.existsSync(indexPath)).toBe(true);

			// Check that some node files were created
			const httpRequestPath = path.join(outputDir, 'nodes/n8n-nodes-base/httpRequest.ts');
			expect(fs.existsSync(httpRequestPath)).toBe(true);

			const gmailPath = path.join(outputDir, 'nodes/n8n-nodes-base/gmail.ts');
			expect(fs.existsSync(gmailPath)).toBe(true);
		});

		it('should skip hidden nodes', async () => {
			if (!hasNodesJson) {
				// Skip test if nodes.json doesn't exist
				expect(true).toBe(true);
				return;
			}

			await generateTypes.generateTypes();

			// Hidden nodes should not have generated files
			// (would need to check actual hidden nodes from the JSON)
		});
	});

	describe('generated type members are unique', () => {
		it('findDuplicateTypeMembers should report a repeated member', () => {
			expect(
				findDuplicateTypeMembers('type T = { a?: string; b?: { c?: 1; c?: 2 }; a?: 1 };'),
			).toEqual(['c', 'a']);
		});

		it('findDuplicateTypeMembers should read members that end at the line end', () => {
			const source = [
				'type Params = {',
				"\ta?: 'x' | 'y' // it's a { comment }",
				'\tb?: { // opens a scope',
				'\t\tc?: string',
				'\t\tc?: number',
				'\t}',
				'\ta?: string',
				'}',
			].join('\n');
			expect(findDuplicateTypeMembers(source)).toEqual(['c', 'a']);
		});

		it('findDuplicateTypeMembers should read the members of a grouped declaration', () => {
			expect(
				findDuplicateTypeMembers('type OutputItem = {\n\tid?, name?: string\n\tid?: number\n}'),
			).toEqual(['id']);
		});

		it('should emit no duplicate members for same-named nested declarations', () => {
			const node: NodeTypeDescription = {
				name: 'n8n-nodes-base.slackLike',
				displayName: 'Slack Like',
				group: ['output'],
				version: 2.7,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						name: 'select',
						displayName: 'Send Message To',
						type: 'options',
						default: 'channel',
						options: [
							{ name: 'Channel', value: 'channel' },
							{ name: 'User', value: 'user' },
						],
					},
					{
						name: 'otherOptions',
						displayName: 'Options',
						type: 'collection',
						default: {},
						options: [
							{
								displayName: 'Ephemeral',
								name: 'ephemeral',
								type: 'fixedCollection',
								default: {},
								displayOptions: { show: { '/select': ['channel'] } },
								options: [
									{
										displayName: 'Values',
										name: 'ephemeralValues',
										values: [{ displayName: 'User', name: 'user', type: 'string', default: '' }],
									},
								],
							},
							{
								displayName: 'Ephemeral',
								name: 'ephemeral',
								type: 'boolean',
								default: true,
								displayOptions: { show: { '/select': ['user'] } },
							},
						],
					},
				],
			};

			const content = generateTypes.generateSingleVersionTypeFile(node, 2.7);
			expect(findDuplicateTypeMembers(content)).toEqual([]);
		});

		// Needs a built nodes-base. Skip, rather than pass, when it is absent so
		// the corpus check is visibly unrun.
		const corpusNodesPath = path.resolve(__dirname, '../../../../nodes-base/dist/types/nodes.json');

		it.skipIf(!fs.existsSync(corpusNodesPath))(
			'should emit no duplicate members across the real node corpus',
			async () => {
				const outputDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'n8n-node-defs-'));
				try {
					const nodes = JSON.parse(
						await fs.promises.readFile(corpusNodesPath, 'utf-8'),
					) as NodeTypeDescription[];
					await generateTypes.orchestrateGeneration({ nodes, outputDir });

					const duplicates: string[] = [];
					const walk = async (dir: string): Promise<void> => {
						for (const entry of await fs.promises.readdir(dir, { withFileTypes: true })) {
							const entryPath = path.join(dir, entry.name);
							if (entry.isDirectory()) {
								await walk(entryPath);
							} else if (entry.name.endsWith('.ts')) {
								const source = await fs.promises.readFile(entryPath, 'utf-8');
								for (const name of findDuplicateTypeMembers(source)) {
									duplicates.push(`${path.relative(outputDir, entryPath)}: ${name}`);
								}
							}
						}
					};
					await walk(outputDir);
					expect(duplicates).toEqual([]);
				} finally {
					await fs.promises.rm(outputDir, { recursive: true, force: true });
				}
			},
			120_000,
		);
	});

	// =========================================================================
	// credentialsSelect Type Handling Tests
	// =========================================================================

	describe('credentialsSelect type handling', () => {
		it('should map credentialsSelect type to string', () => {
			const prop: NodeProperty = {
				name: 'nodeCredentialType',
				displayName: 'Credential Type',
				type: 'credentialsSelect',
				default: '',
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string');
		});

		it('should map genericAuthType credentialsSelect to union of known values', () => {
			const prop: NodeProperty = {
				name: 'genericAuthType',
				displayName: 'Generic Auth Type',
				type: 'credentialsSelect',
				default: '',
			};
			const result = generateTypes.mapPropertyType(prop);
			// Should contain all known generic auth types
			expect(result).toContain("'httpBasicAuth'");
			expect(result).toContain("'httpBearerAuth'");
			expect(result).toContain("'httpDigestAuth'");
			expect(result).toContain("'httpHeaderAuth'");
			expect(result).toContain("'httpQueryAuth'");
			expect(result).toContain("'httpCustomAuth'");
			expect(result).toContain("'httpTemplatedCustomAuth'");
			expect(result).toContain("'oAuth1Api'");
			expect(result).toContain("'oAuth2Api'");
			expect(result).not.toContain('Expression<');
		});

		it('should emit a steering comment for genericAuthType', () => {
			const prop: NodeProperty = {
				name: 'genericAuthType',
				displayName: 'Generic Auth Type',
				type: 'credentialsSelect',
				default: '',
			};
			const line = generateTypes.generatePropertyLine(prop, true);
			expect(line).toContain('httpTemplatedCustomAuth');
			expect(line).toContain('do NOT use httpBearerAuth');
		});

		it('should not add the steering comment when the node has a builder hint for genericAuthType', () => {
			const prop: NodeProperty = {
				name: 'genericAuthType',
				displayName: 'Generic Auth Type',
				type: 'credentialsSelect',
				builderHint: { propertyHint: 'Default to httpTemplatedCustomAuth.' },
				default: '',
			};
			const line = generateTypes.generatePropertyLine(prop, true);
			expect(line).toContain('// @builderHint Default to httpTemplatedCustomAuth.');
			expect(line).not.toContain('do NOT use httpBearerAuth');
		});

		it('should NOT skip credentialsSelect properties in type generation', () => {
			// Mock HTTP Request node with credentialsSelect fields
			const nodeWithCredentialsSelect: NodeTypeDescription = {
				name: 'n8n-nodes-base.httpRequest',
				displayName: 'HTTP Request',
				description: 'Makes HTTP requests',
				group: ['transform'],
				version: 4.3,
				inputs: ['main'],
				outputs: ['main'],
				credentials: [{ name: 'httpSslAuth' }],
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'Predefined Credential Type', value: 'predefinedCredentialType' },
							{ name: 'Generic Credential Type', value: 'genericCredentialType' },
						],
						default: 'none',
					},
					{
						displayName: 'Credential Type',
						name: 'nodeCredentialType',
						type: 'credentialsSelect',
						default: '',
						displayOptions: { show: { authentication: ['predefinedCredentialType'] } },
					},
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						displayOptions: { show: { authentication: ['genericCredentialType'] } },
					},
					{
						displayName: 'URL',
						name: 'url',
						type: 'string',
						required: true,
						default: '',
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(nodeWithCredentialsSelect);

			// nodeCredentialType should be included as a property
			expect(result).toContain('nodeCredentialType');

			// genericAuthType should be included with its union type
			expect(result).toContain('genericAuthType');
		});

		it('should include generic auth credentials in the call to copy when genericAuthType is present', () => {
			const nodeWithGenericAuth: NodeTypeDescription = {
				name: 'n8n-nodes-base.httpRequest',
				displayName: 'HTTP Request',
				description: 'Makes HTTP requests',
				group: ['transform'],
				version: 4.3,
				inputs: ['main'],
				outputs: ['main'],
				credentials: [{ name: 'httpSslAuth' }],
				properties: [
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(nodeWithGenericAuth);

			// The credential keys should include the generic auth types. The
			// `genericAuthType` parameter in the same file selects one of them.
			expect(result.split('\n')[1]).toBe(
				"// node('httpRequest', name, params, { credentials: { httpSslAuth? | httpBasicAuth? | httpBearerAuth? | httpDigestAuth? | httpHeaderAuth? | httpQueryAuth? | httpCustomAuth? | httpTemplatedCustomAuth? | oAuth1Api? | oAuth2Api? } })",
			);
		});

		it('should NOT include generic auth credentials when genericAuthType is absent', () => {
			const nodeWithoutGenericAuth: NodeTypeDescription = {
				name: 'n8n-nodes-base.slack',
				displayName: 'Slack',
				description: 'Send messages to Slack',
				group: ['transform'],
				version: 2,
				inputs: ['main'],
				outputs: ['main'],
				credentials: [{ name: 'slackApi', required: true }],
				properties: [
					{
						displayName: 'Channel',
						name: 'channel',
						type: 'string',
						required: true,
						default: '',
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(nodeWithoutGenericAuth);

			// Should have slackApi credential
			expect(result.split('\n')[1]).toBe(
				"// node('slack', name, params, { credentials: { slackApi } })",
			);

			// Should NOT have generic auth credentials
			expect(result).not.toContain('httpBasicAuth');
			expect(result).not.toContain('httpBearerAuth');
			expect(result).not.toContain('oAuth1Api');
		});

		it('should handle credentialsSelect in nested collection types', () => {
			const prop: NodeProperty = {
				name: 'options',
				displayName: 'Options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Credential Type',
						name: 'credentialType',
						type: 'credentialsSelect',
						default: '',
					},
					{
						displayName: 'Timeout',
						name: 'timeout',
						type: 'number',
						default: 5000,
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// credentialsSelect should be mapped to string, not skipped
			expect(result).toContain('credentialType?: string');
			expect(result).toContain('timeout');
		});

		it('should handle credentialsSelect in fixedCollection types', () => {
			const prop: NodeProperty = {
				name: 'authConfig',
				displayName: 'Auth Config',
				type: 'fixedCollection',
				default: {},
				options: [
					{
						displayName: 'Auth',
						name: 'auth',
						values: [
							{
								displayName: 'Credential Type',
								name: 'credentialType',
								type: 'credentialsSelect',
								default: '',
							},
						],
					},
				],
			};
			const result = generateTypes.mapPropertyType(prop);
			// credentialsSelect should be mapped to string, not skipped
			expect(result).toContain('credentialType?: string');
		});

		it('should generate a comment with displayOptions.show even without description', () => {
			const prop: NodeProperty = {
				name: 'genericAuthType',
				displayName: 'Generic Auth Type',
				type: 'credentialsSelect',
				default: '',
				displayOptions: {
					show: {
						authentication: ['genericCredentialType'],
					},
				},
			};
			const result = generateTypes.generatePropertyLine(prop, true);

			// Should have a comment with displayOptions.show
			expect(result).toContain('@displayOptions.show authentication=genericCredentialType');
		});

		it('should include displayOptions.show in generated Config for credentialsSelect properties', () => {
			const nodeWithCredentialsSelect: NodeTypeDescription = {
				name: 'n8n-nodes-base.httpRequest',
				displayName: 'HTTP Request',
				description: 'Makes HTTP requests',
				group: ['transform'],
				version: 4.3,
				inputs: ['main'],
				outputs: ['main'],
				credentials: [{ name: 'httpSslAuth' }],
				properties: [
					{
						displayName: 'Authentication',
						name: 'authentication',
						type: 'options',
						options: [
							{ name: 'None', value: 'none' },
							{ name: 'Generic Credential Type', value: 'genericCredentialType' },
						],
						default: 'none',
					},
					{
						displayName: 'Generic Auth Type',
						name: 'genericAuthType',
						type: 'credentialsSelect',
						default: '',
						displayOptions: {
							show: {
								authentication: ['genericCredentialType'],
							},
						},
					},
				],
			};

			const result = generateTypes.generateDiscriminatedUnion(nodeWithCredentialsSelect);

			// genericAuthType should have displayOptions.show in its comment
			expect(result).toContain('@displayOptions.show authentication=genericCredentialType');
		});
	});

	// =========================================================================
	// UX-fork variant collapse
	// =========================================================================

	describe('tryMergeUxForkVariants', () => {
		it('collapses a clean partition (BigQuery sqlQuery shape) by dropping the constraint', () => {
			// hide: useLegacySql=[true]  ⊕  show: useLegacySql=[true]  ⇒  always visible
			const a = { hide: { useLegacySql: [true] } };
			const b = { show: { useLegacySql: [true] } };
			expect(generateTypes.tryMergeUxForkVariants(a, b)).toEqual({});
			expect(generateTypes.tryMergeUxForkVariants(b, a)).toEqual({});
		});

		it('reduces hide values to the set difference when show is a subset', () => {
			// hide: K=[a,b,c]  ⊕  show: K=[a]  ⇒  hide: K=[b,c]
			const a = { hide: { mode: ['a', 'b', 'c'] } };
			const b = { show: { mode: ['a'] } };
			expect(generateTypes.tryMergeUxForkVariants(a, b)).toEqual({
				hide: { mode: ['b', 'c'] },
			});
		});

		it('preserves shared show/hide entries while collapsing the fork key', () => {
			const a = {
				show: { resource: ['data'] },
				hide: { useLegacySql: [true] },
			};
			const b = {
				show: { resource: ['data'], useLegacySql: [true] },
			};
			expect(generateTypes.tryMergeUxForkVariants(a, b)).toEqual({
				show: { resource: ['data'] },
			});
		});

		it('returns null for a multi-key fork (Cortex-shape)', () => {
			// Two keys differ — too complex to collapse safely.
			const a = { show: { mode: ['a'], extra: ['x'] } };
			const b = { show: { mode: ['b'], extra: ['y'] } };
			expect(generateTypes.tryMergeUxForkVariants(a, b)).toBeNull();
		});

		it('returns null when one side is missing displayOptions', () => {
			expect(generateTypes.tryMergeUxForkVariants(undefined, { show: { mode: ['a'] } })).toBeNull();
			expect(generateTypes.tryMergeUxForkVariants({ show: { mode: ['a'] } }, undefined)).toBeNull();
		});

		it('returns null when the fork key appears in both show clauses (no clean partition)', () => {
			const a = { show: { mode: ['a'] } };
			const b = { show: { mode: ['b'] } };
			expect(generateTypes.tryMergeUxForkVariants(a, b)).toBeNull();
		});

		// End-to-end: the simplifier must be wired into the JSDoc emitter.
		// BigQuery's two `sqlQuery` declarations were the canonical bug — the
		// agent kept reading `@displayOptions.hide { useLegacySql: [true] }`
		// in the .d.ts and concluding the field was unsettable in legacy mode,
		// even after the runtime validator started accepting both modes.
		it('emits a single honest predicate for BigQuery-shape sqlQuery via generateNodeTypeFile', () => {
			const node: NodeTypeDescription = {
				name: 'n8n-nodes-base.googleBigQuery',
				displayName: 'Google BigQuery',
				description: 'Run BigQuery queries',
				group: ['transform'],
				version: 2.1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						name: 'sqlQuery',
						displayName: 'SQL Query',
						type: 'string',
						default: '',
						displayOptions: {
							show: { resource: ['database'], operation: ['executeQuery'] },
							hide: { '/options.useLegacySql': [true] },
						},
					},
					{
						name: 'sqlQuery',
						displayName: 'SQL Query',
						type: 'string',
						default: '',
						displayOptions: {
							show: {
								resource: ['database'],
								operation: ['executeQuery'],
								'/options.useLegacySql': [true],
							},
						},
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(node);

			expect(result).toContain('@displayOptions.show resource=database, operation=executeQuery');
			expect(result).not.toContain('useLegacySql');
		});

		// End-to-end via the discriminator-split codegen path. Pushbullet's `value`
		// declares variant A `hide: target=[default, device_iden]` and variant B
		// `show: target=[device_iden]`. OR-semantics = target ≠ default; the JSDoc
		// must drop `device_iden` from the hide.
		it('emits Pushbullet-shape simplified hide via the discriminator-split path', () => {
			const node: NodeTypeDescription = {
				name: 'n8n-nodes-base.pushbullet',
				displayName: 'Pushbullet',
				description: 'Send pushes',
				group: ['transform'],
				version: 1,
				inputs: ['main'],
				outputs: ['main'],
				properties: [
					{
						name: 'resource',
						displayName: 'Resource',
						type: 'options',
						default: 'push',
						options: [{ name: 'Push', value: 'push' }],
						noDataExpression: true,
					},
					{
						name: 'operation',
						displayName: 'Operation',
						type: 'options',
						default: 'create',
						displayOptions: { show: { resource: ['push'] } },
						options: [{ name: 'Create', value: 'create' }],
						noDataExpression: true,
					},
					{
						name: 'value',
						displayName: 'Value',
						type: 'string',
						required: true,
						default: '',
						displayOptions: {
							show: { resource: ['push'], operation: ['create'] },
							hide: { target: ['default', 'device_iden'] },
						},
					},
					{
						name: 'value',
						displayName: 'Value Name or ID',
						type: 'string',
						required: true,
						default: '',
						displayOptions: {
							show: { resource: ['push'], operation: ['create'], target: ['device_iden'] },
						},
					},
				],
			};

			const result = generateTypes.generateNodeTypeFile(node);

			expect(result).toContain('@displayOptions.hide target=default');
			expect(result).not.toContain('device_iden');
		});
	});

	// =========================================================================
	// Edge Case Tests
	// =========================================================================

	describe('edge cases', () => {
		it('should handle node with version as single number', () => {
			const node: NodeTypeDescription = {
				...mockHttpRequestNode,
				version: 1, // Single number, not array
			};
			const result = generateTypes.generateNodeTypeFile(node);
			expect(result.split('\n')[0]).toMatch(/^\/\/ HTTP Request v1 /);
		});

		it('should handle null defaults', () => {
			const prop: NodeProperty = {
				name: 'optional',
				displayName: 'Optional',
				type: 'string',
				default: null,
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('string');
		});

		it('should handle options with numeric values', () => {
			const prop: NodeProperty = {
				name: 'priority',
				displayName: 'Priority',
				type: 'options',
				options: [
					{ name: 'Low', value: 1 },
					{ name: 'Medium', value: 2 },
					{ name: 'High', value: 3 },
				],
				default: 1,
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('1|2|3');
		});

		it('should handle options with boolean values', () => {
			const prop: NodeProperty = {
				name: 'flag',
				displayName: 'Flag',
				type: 'options',
				options: [
					{ name: 'Yes', value: true },
					{ name: 'No', value: false },
				],
				default: true,
			};
			const result = generateTypes.mapPropertyType(prop);
			expect(result).toBe('true|false');
		});

		it('should handle AI connection types in inputs/outputs', () => {
			const aiNode: NodeTypeDescription = {
				name: '@n8n/n8n-nodes-langchain.agent',
				displayName: 'AI Agent',
				description: 'AI Agent node',
				group: ['transform'],
				version: 1,
				inputs: [
					{ type: 'main' },
					{ type: 'ai_languageModel', displayName: 'Model' },
					{ type: 'ai_memory', displayName: 'Memory' },
					{ type: 'ai_tool', displayName: 'Tool' },
				],
				outputs: ['main'],
				properties: [],
			};
			const result = generateTypes.generateNodeTypeFile(aiNode);
			// Should show the sub-node slots of the AI inputs in the call to copy
			expect(result.split('\n')[1]).toBe(
				"// node('langchain.agent', name, params, { subnodes: { model? (one or array), memory?, tools? (array) } })",
			);
			// A node without parameters has an empty params type
			expect(result).toContain('type Params = {}');
		});

		it('should escape property names that are reserved words', () => {
			const prop: NodeProperty = {
				name: 'default',
				displayName: 'Default',
				type: 'string',
				default: '',
			};
			// Property name 'default' is a reserved word
			const result = generateTypes.generatePropertyLine(prop, false);
			expect(result).toContain("'default'"); // Should be quoted
		});
	});

	// =========================================================================
	// Subnode Union Type Generation Tests
	// =========================================================================

	describe('subnode union type generation', () => {
		// Mock AI subnode definitions
		const mockLanguageModelNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.lmChatOpenAi',
			displayName: 'OpenAI Chat Model',
			description: 'Interact with OpenAI chat models',
			group: ['transform'],
			version: [1, 1.1, 1.2],
			inputs: ['main'],
			outputs: ['ai_languageModel'],
			properties: [
				{
					name: 'model',
					displayName: 'Model',
					type: 'options',
					options: [
						{ name: 'GPT-4', value: 'gpt-4' },
						{ name: 'GPT-3.5 Turbo', value: 'gpt-3.5-turbo' },
					],
					default: 'gpt-4',
				},
			],
		};

		const mockAnthropicModelNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.lmChatAnthropic',
			displayName: 'Anthropic Chat Model',
			description: 'Interact with Anthropic Claude models',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_languageModel'],
			properties: [],
		};

		const mockToolCodeNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.toolCode',
			displayName: 'Code Tool',
			description: 'Execute code as a tool',
			group: ['transform'],
			version: [1, 1.1],
			inputs: ['main'],
			outputs: ['ai_tool'],
			properties: [
				{
					name: 'code',
					displayName: 'Code',
					type: 'string',
					default: '',
				},
			],
		};

		const mockCalculatorToolNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.toolCalculator',
			displayName: 'Calculator Tool',
			description: 'Perform calculations',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_tool'],
			properties: [],
		};

		const mockMemoryNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.memoryBufferWindow',
			displayName: 'Window Buffer Memory',
			description: 'Store conversation history in a buffer',
			group: ['transform'],
			version: [1, 1.1, 1.2],
			inputs: ['main'],
			outputs: ['ai_memory'],
			properties: [
				{
					name: 'contextWindowLength',
					displayName: 'Context Window Length',
					type: 'number',
					default: 5,
				},
			],
		};

		const mockEmbeddingNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.embeddingsOpenAi',
			displayName: 'OpenAI Embeddings',
			description: 'Generate embeddings using OpenAI',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_embedding'],
			properties: [],
		};

		const mockVectorStoreNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.vectorStorePinecone',
			displayName: 'Pinecone Vector Store',
			description: 'Store vectors in Pinecone',
			group: ['transform'],
			version: 1,
			inputs: [{ type: 'main' }, { type: 'ai_embedding', displayName: 'Embedding' }],
			outputs: ['ai_vectorStore'],
			properties: [],
		};

		const mockOutputParserNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.outputParserStructured',
			displayName: 'Structured Output Parser',
			description: 'Parse structured output',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_outputParser'],
			properties: [],
		};

		const mockRetrieverNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.retrieverVectorStore',
			displayName: 'Vector Store Retriever',
			description: 'Retrieve from vector store',
			group: ['transform'],
			version: 1,
			inputs: [{ type: 'main' }, { type: 'ai_vectorStore' }],
			outputs: ['ai_retriever'],
			properties: [],
		};

		const mockDocumentLoaderNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.documentDefaultDataLoader',
			displayName: 'Default Data Loader',
			description: 'Load documents',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_document'],
			properties: [],
		};

		const mockTextSplitterNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.textSplitterRecursiveCharacterTextSplitter',
			displayName: 'Recursive Character Text Splitter',
			description: 'Split text recursively',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['ai_textSplitter'],
			properties: [],
		};

		// Regular node (not a subnode) for comparison
		const mockAgentNode: NodeTypeDescription = {
			name: '@n8n/n8n-nodes-langchain.agent',
			displayName: 'AI Agent',
			description: 'AI Agent that uses tools',
			group: ['transform'],
			version: [1, 1.5, 1.7],
			inputs: [
				{ type: 'main' },
				{ type: 'ai_languageModel', displayName: 'Model' },
				{ type: 'ai_memory', displayName: 'Memory' },
				{ type: 'ai_tool', displayName: 'Tool' },
			],
			outputs: ['main'],
			properties: [],
		};

		describe('extractOutputTypes', () => {
			it('should extract ai_languageModel output from OpenAI model node', () => {
				const outputs = generateTypes.extractOutputTypes(mockLanguageModelNode);
				expect(outputs).toContain('ai_languageModel');
			});

			it('should extract ai_tool output from tool node', () => {
				const outputs = generateTypes.extractOutputTypes(mockToolCodeNode);
				expect(outputs).toContain('ai_tool');
			});

			it('should extract ai_memory output from memory node', () => {
				const outputs = generateTypes.extractOutputTypes(mockMemoryNode);
				expect(outputs).toContain('ai_memory');
			});

			it('should extract main output from agent node (not a subnode)', () => {
				const outputs = generateTypes.extractOutputTypes(mockAgentNode);
				expect(outputs).toContain('main');
				expect(outputs).not.toContain('ai_languageModel');
			});

			it('should handle complex output format with objects', () => {
				const nodeWithObjectOutputs: NodeTypeDescription = {
					...mockLanguageModelNode,
					outputs: [{ type: 'ai_languageModel', displayName: 'Model' }],
				};
				const outputs = generateTypes.extractOutputTypes(nodeWithObjectOutputs);
				expect(outputs).toContain('ai_languageModel');
			});
		});

		describe('groupNodesByOutputType', () => {
			it('should group nodes by their AI output types', () => {
				const nodes = [
					mockLanguageModelNode,
					mockAnthropicModelNode,
					mockToolCodeNode,
					mockCalculatorToolNode,
					mockMemoryNode,
					mockAgentNode,
				];

				const grouped = generateTypes.groupNodesByOutputType(nodes);

				// Language model nodes grouped together
				expect(grouped.ai_languageModel).toContain('@n8n/n8n-nodes-langchain.lmChatOpenAi');
				expect(grouped.ai_languageModel).toContain('@n8n/n8n-nodes-langchain.lmChatAnthropic');
				expect(grouped.ai_languageModel?.length).toBe(2);

				// Tool nodes grouped together
				expect(grouped.ai_tool).toContain('@n8n/n8n-nodes-langchain.toolCode');
				expect(grouped.ai_tool).toContain('@n8n/n8n-nodes-langchain.toolCalculator');
				expect(grouped.ai_tool?.length).toBe(2);

				// Memory nodes
				expect(grouped.ai_memory).toContain('@n8n/n8n-nodes-langchain.memoryBufferWindow');
				expect(grouped.ai_memory?.length).toBe(1);

				// Main output nodes NOT included in AI subnode groups
				expect(grouped.main).toContain('@n8n/n8n-nodes-langchain.agent');
			});

			it('should handle all AI subnode output types', () => {
				const nodes = [
					mockLanguageModelNode,
					mockMemoryNode,
					mockToolCodeNode,
					mockOutputParserNode,
					mockEmbeddingNode,
					mockVectorStoreNode,
					mockRetrieverNode,
					mockDocumentLoaderNode,
					mockTextSplitterNode,
				];

				const grouped = generateTypes.groupNodesByOutputType(nodes);

				expect(grouped.ai_languageModel).toBeDefined();
				expect(grouped.ai_memory).toBeDefined();
				expect(grouped.ai_tool).toBeDefined();
				expect(grouped.ai_outputParser).toBeDefined();
				expect(grouped.ai_embedding).toBeDefined();
				expect(grouped.ai_vectorStore).toBeDefined();
				expect(grouped.ai_retriever).toBeDefined();
				expect(grouped.ai_document).toBeDefined();
				expect(grouped.ai_textSplitter).toBeDefined();
			});
		});

		describe('generateSubnodeUnionTypes', () => {
			it('should generate ValidLanguageModelType union', () => {
				const nodes = [mockLanguageModelNode, mockAnthropicModelNode, mockAgentNode];
				const code = generateTypes.generateSubnodeUnionTypes(nodes);

				expect(code).toContain('export type ValidLanguageModelType =');
				expect(code).toContain("'@n8n/n8n-nodes-langchain.lmChatOpenAi'");
				expect(code).toContain("'@n8n/n8n-nodes-langchain.lmChatAnthropic'");
				// Should NOT include agent (it outputs 'main', not 'ai_languageModel')
				expect(code).not.toContain("'@n8n/n8n-nodes-langchain.agent'");
			});

			it('should generate ValidToolType union', () => {
				const nodes = [mockToolCodeNode, mockCalculatorToolNode, mockAgentNode];
				const code = generateTypes.generateSubnodeUnionTypes(nodes);

				expect(code).toContain('export type ValidToolType =');
				expect(code).toContain("'@n8n/n8n-nodes-langchain.toolCode'");
				expect(code).toContain("'@n8n/n8n-nodes-langchain.toolCalculator'");
			});

			it('should generate all subnode union types', () => {
				const nodes = [
					mockLanguageModelNode,
					mockAnthropicModelNode,
					mockMemoryNode,
					mockToolCodeNode,
					mockCalculatorToolNode,
					mockOutputParserNode,
					mockEmbeddingNode,
					mockVectorStoreNode,
					mockRetrieverNode,
					mockDocumentLoaderNode,
					mockTextSplitterNode,
				];
				const code = generateTypes.generateSubnodeUnionTypes(nodes);

				// All union types should be generated
				expect(code).toContain('export type ValidLanguageModelType =');
				expect(code).toContain('export type ValidMemoryType =');
				expect(code).toContain('export type ValidToolType =');
				expect(code).toContain('export type ValidOutputParserType =');
				expect(code).toContain('export type ValidEmbeddingType =');
				expect(code).toContain('export type ValidVectorStoreType =');
				expect(code).toContain('export type ValidRetrieverType =');
				expect(code).toContain('export type ValidDocumentLoaderType =');
				expect(code).toContain('export type ValidTextSplitterType =');
			});

			it('should include JSDoc comments for union types', () => {
				const nodes = [mockLanguageModelNode, mockToolCodeNode];
				const code = generateTypes.generateSubnodeUnionTypes(nodes);

				// Should have documentation
				expect(code).toContain('/**');
				expect(code).toContain('languageModel()');
				expect(code).toContain('tool()');
			});

			it('should handle empty categories gracefully', () => {
				const nodes = [mockLanguageModelNode]; // Only language model
				const code = generateTypes.generateSubnodeUnionTypes(nodes);

				// Language model should be present
				expect(code).toContain('export type ValidLanguageModelType =');

				// Empty categories should have 'never' type
				expect(code).toContain('export type ValidToolType = never');
				expect(code).toContain('export type ValidMemoryType = never');
			});
		});

		describe('generateNodeTypeFile with the factory of an AI sub-node', () => {
			/** The factory in the call to copy, on the second line of a definition. */
			const factoryOf = (node: NodeTypeDescription): string | undefined =>
				/^\/\/ (\w+)\(/.exec(generateTypes.generateNodeTypeFile(node).split('\n')[1])?.[1];

			it('should show the languageModel factory for language model nodes', () => {
				expect(factoryOf(mockLanguageModelNode)).toBe('languageModel');
			});

			it('should show the tool factory for tool nodes', () => {
				expect(factoryOf(mockToolCodeNode)).toBe('tool');
			});

			it('should show the memory factory for memory nodes', () => {
				expect(factoryOf(mockMemoryNode)).toBe('memory');
			});

			it('should show the node factory for nodes with main output', () => {
				expect(factoryOf(mockAgentNode)).toBe('node');
			});

			it('should show the factory of every AI subnode category', () => {
				expect(factoryOf(mockEmbeddingNode)).toBe('embedding');
				expect(factoryOf(mockVectorStoreNode)).toBe('vectorStore');
				expect(factoryOf(mockRetrieverNode)).toBe('retriever');
				expect(factoryOf(mockDocumentLoaderNode)).toBe('documentLoader');
				expect(factoryOf(mockTextSplitterNode)).toBe('textSplitter');
				expect(factoryOf(mockOutputParserNode)).toBe('outputParser');
				expect(factoryOf({ ...mockOutputParserNode, outputs: ['ai_reranker'] })).toBe('reranker');
			});

			it('should take the factory of a node with dynamic outputs from builderHint.outputs', () => {
				const vectorStore = {
					...mockVectorStoreNode,
					outputs: '={{ $parameter.mode }}',
					builderHint: {
						outputs: {
							main: { displayOptions: { show: { mode: ['insert'] } } },
							ai_vectorStore: { displayOptions: { show: { mode: ['retrieve'] } } },
							ai_tool: { displayOptions: { show: { mode: ['retrieve-as-tool'] } } },
						},
					},
					properties: [],
				};
				const factoryForMode = (mode: string): string | undefined =>
					/^\/\/ (\w+)\(/.exec(
						generateTypes.generateDiscriminatorFile(vectorStore, 1, { mode }, []).split('\n')[1],
					)?.[1];

				expect(factoryForMode('insert')).toBe('node');
				expect(factoryForMode('retrieve')).toBe('vectorStore');
				expect(factoryForMode('retrieve-as-tool')).toBe('tool');
			});
		});

		describe('generateSubnodesFile', () => {
			it('should generate complete subnodes.ts file', () => {
				const nodes = [
					mockLanguageModelNode,
					mockAnthropicModelNode,
					mockToolCodeNode,
					mockMemoryNode,
				];

				const code = generateTypes.generateSubnodesFile(nodes);

				// Should have file header
				expect(code).toContain('Generated Subnode Union Types');
				expect(code).toContain('Do not edit manually');

				// Should have all union types
				expect(code).toContain('ValidLanguageModelType');
				expect(code).toContain('ValidToolType');
				expect(code).toContain('ValidMemoryType');
			});
		});
	});

	// =========================================================================
	// Discriminator Split Type Generation Tests
	// =========================================================================

	describe('discriminator split type generation', () => {
		// Mock node with resource/operation pattern (like Freshservice)
		const mockFreshserviceNode: NodeTypeDescription = {
			name: 'n8n-nodes-base.freshservice',
			displayName: 'Freshservice',
			description: 'Consume Freshservice API',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			credentials: [{ name: 'freshserviceApi', required: true }],
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [
						{ name: 'Ticket', value: 'ticket' },
						{ name: 'Agent', value: 'agent' },
					],
					default: 'ticket',
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['ticket'] } },
					options: [
						{ name: 'Get', value: 'get', description: 'Get a ticket' },
						{ name: 'Create', value: 'create', description: 'Create a ticket' },
						{ name: 'Delete', value: 'delete', description: 'Delete a ticket' },
					],
					default: 'get',
				},
				{
					displayName: 'Operation',
					name: 'operation',
					type: 'options',
					displayOptions: { show: { resource: ['agent'] } },
					options: [
						{ name: 'Get', value: 'get', description: 'Get an agent' },
						{ name: 'Create', value: 'create', description: 'Create an agent' },
					],
					default: 'get',
				},
				{
					displayName: 'Ticket ID',
					name: 'ticketId',
					type: 'string',
					required: true,
					default: '',
					displayOptions: { show: { resource: ['ticket'], operation: ['get', 'delete'] } },
				},
				{
					displayName: 'Subject',
					name: 'subject',
					type: 'string',
					required: true,
					default: '',
					displayOptions: { show: { resource: ['ticket'], operation: ['create'] } },
				},
				{
					displayName: 'Agent ID',
					name: 'agentId',
					type: 'string',
					required: true,
					default: '',
					displayOptions: { show: { resource: ['agent'], operation: ['get'] } },
				},
			],
		};

		// Mock node with mode discriminator (like Code node)
		const mockCodeNode: NodeTypeDescription = {
			name: 'n8n-nodes-base.code',
			displayName: 'Code',
			description: 'Run custom JavaScript code',
			group: ['transform'],
			version: 2,
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Mode',
					name: 'mode',
					type: 'options',
					options: [
						{ name: 'Run Once for All Items', value: 'runOnceForAllItems' },
						{ name: 'Run Once for Each Item', value: 'runOnceForEachItem' },
					],
					default: 'runOnceForAllItems',
				},
				{
					displayName: 'JavaScript Code',
					name: 'jsCode',
					type: 'string',
					default: '',
					displayOptions: { show: { mode: ['runOnceForAllItems', 'runOnceForEachItem'] } },
				},
				{
					displayName: 'Items Per Batch',
					name: 'itemsPerBatch',
					type: 'number',
					default: 100,
					displayOptions: { show: { mode: ['runOnceForAllItems'] } },
				},
			],
		};

		// Mock node without discriminators (like Aggregate)
		const mockAggregateNode: NodeTypeDescription = {
			name: 'n8n-nodes-base.aggregate',
			displayName: 'Aggregate',
			description: 'Aggregate items into a single item',
			group: ['transform'],
			version: 1,
			inputs: ['main'],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Field Name',
					name: 'fieldName',
					type: 'string',
					default: 'data',
				},
			],
		};

		describe('toSnakeCase', () => {
			it('should convert camelCase to snake_case', () => {
				// Note: toSnakeCase may not be exported, test through buildDiscriminatorPath
				const combo = { mode: 'runOnceForAllItems' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('mode_run_once_for_all_items');
			});

			it('should convert simple strings to lowercase', () => {
				const combo = { resource: 'ticket' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toContain('ticket');
			});

			it('should handle PascalCase values', () => {
				const combo = { mode: 'RunOnceForEachItem' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('mode_run_once_for_each_item');
			});
		});

		describe('buildDiscriminatorPath', () => {
			it('should build nested path for resource/operation combo', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('resource_ticket/operation_get');
			});

			it('should build flat path for single discriminator (mode)', () => {
				const combo = { mode: 'runOnceForAllItems' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('mode_run_once_for_all_items');
			});

			it('should handle authentication discriminator', () => {
				const combo = { authentication: 'oauth2' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('authentication_oauth2');
			});

			it('should convert camelCase values to snake_case', () => {
				const combo = { resource: 'agentGroup', operation: 'getAll' };
				const path = generateTypes.buildDiscriminatorPath(combo);
				expect(path).toBe('resource_agent_group/operation_get_all');
			});
		});

		describe('hasDiscriminatorPattern', () => {
			it('should return true for nodes with resource/operation pattern', () => {
				const result = generateTypes.hasDiscriminatorPattern(mockFreshserviceNode);
				expect(result).toBe(true);
			});

			it('should return true for nodes with mode discriminator', () => {
				const result = generateTypes.hasDiscriminatorPattern(mockCodeNode);
				expect(result).toBe(true);
			});

			it('should return false for nodes without discriminators', () => {
				const result = generateTypes.hasDiscriminatorPattern(mockAggregateNode);
				expect(result).toBe(false);
			});

			it('should return false for nodes without discriminators (HTTP Request)', () => {
				const result = generateTypes.hasDiscriminatorPattern(mockHttpRequestNode);
				expect(result).toBe(false);
			});
		});

		describe('generateDiscriminatorFile', () => {
			it('should generate self-contained operation file for resource/operation combo', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const props = generateTypes.getPropertiesForCombination(mockFreshserviceNode, combo);

				const content = generateTypes.generateDiscriminatorFile(
					mockFreshserviceNode,
					1,
					combo,
					props,
				);

				// The whole file: a header of two lines, then the parameters as one type
				expect(content).toBe(
					[
						'// Freshservice v1 — resource=ticket, operation=get: Get a ticket',
						"// node('freshservice', name, params, { credentials: { freshserviceApi } })",
						'type Params = {',
						"\tresource: 'ticket'",
						"\toperation: 'get'",
						'\tticketId: string',
						'}',
					].join('\n'),
				);
			});

			it('should generate self-contained mode file for single discriminator', () => {
				const combo = { mode: 'runOnceForAllItems' };
				const props = generateTypes.getPropertiesForCombination(mockCodeNode, combo);

				const content = generateTypes.generateDiscriminatorFile(mockCodeNode, 2, combo, props);

				expect(content).toBe(
					[
						'// Code v2 — mode=runOnceForAllItems',
						"// node('code', name, params)",
						'type Params = {',
						"\tmode: 'runOnceForAllItems'",
						'\tjsCode?: string // JavaScript Code',
						'\titemsPerBatch?: number // @default 100',
						'}',
					].join('\n'),
				);
			});

			it('should name the version in the call for every version but the default version', () => {
				const combo = { mode: 'runOnceForAllItems' };
				const node = { ...mockCodeNode, version: [1, 2] };

				expect(generateTypes.generateDiscriminatorFile(node, 1, combo, []).split('\n')[1]).toBe(
					"// node('code', name, params, { version: 1 })",
				);
				expect(generateTypes.generateDiscriminatorFile(node, 2, combo, []).split('\n')[1]).toBe(
					"// node('code', name, params)",
				);
				// The caller knows the versions of the other descriptions of the node.
				expect(
					generateTypes
						.generateDiscriminatorFile(node, 2, combo, [], undefined, { defaultVersion: 3 })
						.split('\n')[1],
				).toBe("// node('code', name, params, { version: 2 })");
			});

			it('should name a version that is later than the default version', () => {
				const combo = { mode: 'runOnceForAllItems' };
				const node = { ...mockCodeNode, version: [1, 2, 3], defaultVersion: 2 };

				expect(generateTypes.generateDiscriminatorFile(node, 2, combo, []).split('\n')[1]).toBe(
					"// node('code', name, params)",
				);
				expect(generateTypes.generateDiscriminatorFile(node, 3, combo, []).split('\n')[1]).toBe(
					"// node('code', name, params, { version: 3 })",
				);
			});

			it('should include output type when schema is provided', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const props = generateTypes.getPropertiesForCombination(mockFreshserviceNode, combo);
				const schema = {
					type: 'object',
					properties: {
						id: { type: 'number' },
						subject: { type: 'string' },
					},
				};

				const content = generateTypes.generateDiscriminatorFile(
					mockFreshserviceNode,
					1,
					combo,
					props,
					schema,
				);

				// Should end with the type of one output item
				expect(content.split('\n').at(-1)).toBe(
					'type OutputItem = { id?: number; subject?: string }',
				);
			});

			it('should declare the output fields of one type together', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const schema = {
					type: 'object',
					required: ['id'],
					properties: {
						id: { type: 'string' },
						count: { type: 'number' },
						subject: { type: 'string' },
						'created-at': { type: 'string' },
						tags: { type: 'array', items: { type: 'string' } },
						requester: {
							type: 'object',
							properties: { name: { type: 'string' }, email: { type: 'string' } },
						},
						description_text: { type: 'string' },
						attachments: {
							type: 'array',
							items: {
								type: 'object',
								properties: {
									attachment_url: { type: 'string' },
									content_type: { type: 'string' },
									name: { type: 'string' },
									size: { type: 'number' },
									updated_at: { type: 'string' },
									thumbnail_id: { type: 'number' },
								},
							},
						},
					},
				};

				const content = generateTypes.generateDiscriminatorFile(
					mockFreshserviceNode,
					1,
					combo,
					[],
					schema,
				);

				expect(content.slice(content.indexOf('type OutputItem'))).toBe(
					[
						'type OutputItem = {',
						"\tid, subject?, 'created-at'?, description_text?: string",
						'\tcount?: number',
						'\ttags?: string[]',
						'\trequester?: { name?, email?: string }',
						'\tattachments?: Array<{',
						'\t\tattachment_url?, content_type?, name?, updated_at?: string',
						'\t\tsize?, thumbnail_id?: number',
						'\t}>',
						'}',
					].join('\n'),
				);
			});

			describe('parameter variants', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const plainSchema = { type: 'object', properties: { From: { type: 'string' } } };
				const rawVariant = {
					resource: 'ticket',
					operation: 'get',
					variant: 'simple-false',
					schema: { type: 'object', properties: { text: { type: 'string' } } },
				};
				const nodeWithSimple: NodeTypeDescription = {
					...mockFreshserviceNode,
					properties: [
						...mockFreshserviceNode.properties,
						{
							displayName: 'Simplify',
							name: 'simple',
							type: 'boolean',
							default: true,
							displayOptions: { show: { resource: ['ticket'], operation: ['get'] } },
						},
					],
				};

				const generate = (variants: Array<typeof rawVariant>, node = nodeWithSimple) =>
					generateTypes.generateDiscriminatorFile(
						node,
						1,
						combo,
						generateTypes.getPropertiesForCombination(node, combo),
						plainSchema,
						{ variantSchemas: variants },
					);

				/** The output types of a definition, each with the comment line above it. */
				const outputTypesOf = (content: string): string[] =>
					content.match(/^(?:\/\/ when [^\n]*\n)?type OutputItem\w* = /gm) ?? [];

				it('emits an output type for each variant and keeps the plain one for the default', () => {
					const content = generate([rawVariant]);

					expect(content).toContain('type OutputItem = { From?: string }');
					expect(content).toContain('type OutputItemSimpleFalse = { text?: string }');
				});

				it('names the parameter value of each output type in the comment above it', () => {
					const content = generate([rawVariant]);

					expect(outputTypesOf(content)).toEqual([
						'// when simple=true (default)\ntype OutputItem = ',
						'// when simple=false\ntype OutputItemSimpleFalse = ',
					]);
				});

				it('ignores a variant whose parameter the node does not have', () => {
					const content = generate(
						[{ ...rawVariant, variant: 'unknown-false' }],
						mockFreshserviceNode,
					);

					expect(outputTypesOf(content)).toEqual(['type OutputItem = ']);
				});

				describe('parameters inside a collection', () => {
					const nodeWithCollection = (optionName: string): NodeTypeDescription => ({
						...mockFreshserviceNode,
						properties: [
							...mockFreshserviceNode.properties,
							{
								displayName: 'Options',
								name: 'options',
								type: 'collection',
								default: {},
								options: [
									{
										displayName: 'Simplify Output',
										name: optionName,
										type: 'boolean',
										default: true,
									},
								],
								displayOptions: { show: { resource: ['ticket'], operation: ['get'] } },
							},
						],
					});
					const nestedVariant = { ...rawVariant, variant: 'options.simplifyOutput-false' };

					it('emits an output type for the variant of a collection option', () => {
						const content = generate([nestedVariant], nodeWithCollection('simplifyOutput'));

						expect(content).toContain(
							'type OutputItemOptionsSimplifyOutputFalse = { text?: string }',
						);
					});

					it('names the path of the collection option above each output type', () => {
						const content = generate([nestedVariant], nodeWithCollection('simplifyOutput'));

						expect(outputTypesOf(content)).toEqual([
							'// when options.simplifyOutput=true (default)\ntype OutputItem = ',
							'// when options.simplifyOutput=false\ntype OutputItemOptionsSimplifyOutputFalse = ',
						]);
					});

					it('ignores a variant whose collection does not have the option', () => {
						const content = generate([nestedVariant], nodeWithCollection('somethingElse'));

						expect(outputTypesOf(content)).toEqual(['type OutputItem = ']);
						expect(content).not.toContain('SimplifyOutputFalse');
					});
				});

				describe('options parameters', () => {
					const nodeWithOptions = (
						values: Array<number | string | boolean>,
					): NodeTypeDescription => ({
						...mockFreshserviceNode,
						properties: [
							...mockFreshserviceNode.properties,
							{
								displayName: 'Format',
								name: 'format',
								type: 'options',
								default: values[0],
								options: values.map((value) => ({ name: String(value), value })),
								displayOptions: { show: { resource: ['ticket'], operation: ['get'] } },
							},
						],
					});
					const modeVariant = (value: string) => ({
						...rawVariant,
						variant: `format-${value}`,
					});

					it('keeps the numeric type of numeric option values', () => {
						const content = generate([modeVariant('1')], nodeWithOptions([0, 1]));

						expect(content).toContain('format?: 0|1');
						expect(outputTypesOf(content)).toEqual([
							'// when format=0 (default)\ntype OutputItem = ',
							'// when format=1\ntype OutputItemFormat1 = ',
						]);
					});

					it('names string option values in the comment and in the type name', () => {
						const content = generate([modeVariant('slow')], nodeWithOptions(['fast', 'slow']));

						expect(outputTypesOf(content)).toEqual([
							'// when format=fast (default)\ntype OutputItem = ',
							'// when format=slow\ntype OutputItemFormatSlow = ',
						]);
					});

					it('ignores a variant whose value is not a number for numeric options', () => {
						const content = generate([modeVariant('slow')], nodeWithOptions([0, 1]));

						expect(outputTypesOf(content)).toEqual(['type OutputItem = ']);
					});

					it('ignores a variant whose value would not be a safe type literal', () => {
						const content = generate([modeVariant("x'y")], nodeWithOptions(['fast', "x'y"]));

						expect(outputTypesOf(content)).toEqual(['type OutputItem = ']);
					});

					it('gives negative and positive numeric values different type names', () => {
						const content = generate(
							[modeVariant('-1'), modeVariant('1')],
							nodeWithOptions([0, -1, 1]),
						);

						expect(outputTypesOf(content)).toEqual([
							'// when format=0 (default)\ntype OutputItem = ',
							'// when format=-1\ntype OutputItemFormatMinus1 = ',
							'// when format=1\ntype OutputItemFormat1 = ',
						]);
					});

					it('ignores the variants when two values would get the same type name', () => {
						const content = generate(
							[modeVariant('a-b'), modeVariant('a_b')],
							nodeWithOptions(['fast', 'a-b', 'a_b']),
						);

						expect(outputTypesOf(content)).toEqual(['type OutputItem = ']);
					});

					it('types the variants of a boolean-valued options parameter', () => {
						const content = generate([modeVariant('false')], nodeWithOptions([true, false]));

						expect(outputTypesOf(content)).toEqual([
							'// when format=true (default)\ntype OutputItem = ',
							'// when format=false\ntype OutputItemFormatFalse = ',
						]);
					});
				});
			});

			it('should show the credential keys in the call to copy', () => {
				const combo = { resource: 'ticket', operation: 'get' };
				const props = generateTypes.getPropertiesForCombination(mockFreshserviceNode, combo);

				const content = generateTypes.generateDiscriminatorFile(
					mockFreshserviceNode,
					1,
					combo,
					props,
				);

				// freshserviceApi is marked as required: true in the mock, so no ? mark.
				// Credentials are an option of the call, matching the builder API.
				expect(content.split('\n')[1]).toBe(
					"// node('freshservice', name, params, { credentials: { freshserviceApi } })",
				);
				expect(content).not.toContain('CredentialReference');
			});

			it('should inline helper types when properties need them', () => {
				// Create a mock node with assignmentCollection property
				const mockNodeWithAssignment: NodeTypeDescription = {
					name: 'n8n-nodes-base.set',
					displayName: 'Set',
					group: ['transform'],
					version: 3,
					inputs: ['main'],
					outputs: ['main'],
					properties: [
						{
							displayName: 'Mode',
							name: 'mode',
							type: 'options',
							options: [{ name: 'Manual', value: 'manual' }],
							default: 'manual',
						},
						{
							displayName: 'Fields',
							name: 'assignments',
							type: 'assignmentCollection',
							default: {},
							displayOptions: { show: { mode: ['manual'] } },
						},
					],
				};

				const combo = { mode: 'manual' };
				const props = generateTypes.getPropertiesForCombination(mockNodeWithAssignment, combo);

				const content = generateTypes.generateDiscriminatorFile(
					mockNodeWithAssignment,
					3,
					combo,
					props,
				);

				// Should have inline helper type definition, above the parameters
				expect(content).toContain('type AssignmentCollectionValue');
				expect(content).toContain('assignments: Array<');
				expect(content.indexOf('type AssignmentCollectionValue')).toBeLessThan(
					content.indexOf('type Params'),
				);
			});

			it('should show the sub-node slots of AI nodes with required embeddings', () => {
				// Create a mock vector store node with required ai_embedding input using builderHint
				const mockVectorStoreNodeWithEmbedding: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
					displayName: 'Simple Vector Store',
					group: ['transform'],
					version: 1.3,
					builderHint: {
						inputs: {
							ai_embedding: { required: true },
						},
					},
					inputs: [{ type: 'ai_embedding', required: true }],
					outputs: [{ type: 'ai_tool' }],
					properties: [
						{
							displayName: 'Mode',
							name: 'mode',
							type: 'options',
							options: [
								{ name: 'Retrieve As Tool', value: 'retrieve-as-tool' },
								{ name: 'Insert', value: 'insert' },
							],
							default: 'retrieve-as-tool',
						},
						{
							displayName: 'Description',
							name: 'toolDescription',
							type: 'string',
							default: '',
							displayOptions: { show: { mode: ['retrieve-as-tool'] } },
						},
					],
				};

				const combo = { mode: 'retrieve-as-tool' };
				const props = generateTypes.getPropertiesForCombination(
					mockVectorStoreNodeWithEmbedding,
					combo,
				);

				const content = generateTypes.generateDiscriminatorFile(
					mockVectorStoreNodeWithEmbedding,
					1.3,
					combo,
					props,
				);

				// The call to copy has the embedding slot as required (no ?). The
				// node gives a tool to its parent, so the factory is tool().
				expect(content.split('\n')[1]).toBe(
					"// tool('langchain.vectorStoreInMemory', name, params, { subnodes: { embedding (one or array) } })",
				);

				// Should NOT have the instance types that only made the file valid TypeScript
				expect(content).not.toContain('EmbeddingInstance');
				expect(content).not.toContain('SubnodeConfig');
			});

			it('should mark the sub-node slots that are not required as optional', () => {
				// Create a mock node with builderHint specifying required/optional status
				const mockNodeWithOptionalTool: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					group: ['transform'],
					version: 3.1,
					builderHint: {
						inputs: {
							ai_languageModel: { required: true },
							ai_tool: { required: false },
						},
					},
					inputs: [
						{ type: 'main' },
						{ type: 'ai_languageModel', required: true },
						{ type: 'ai_tool' }, // optional - no required field
					],
					outputs: ['main'],
					properties: [
						{
							displayName: 'Mode',
							name: 'mode',
							type: 'options',
							options: [{ name: 'Chat', value: 'chat' }],
							default: 'chat',
						},
					],
				};

				const combo = { mode: 'chat' };
				const props = generateTypes.getPropertiesForCombination(mockNodeWithOptionalTool, combo);

				const content = generateTypes.generateDiscriminatorFile(
					mockNodeWithOptionalTool,
					3.1,
					combo,
					props,
				);

				// model is required - no ?. tools is optional - has ?
				expect(content.split('\n')[1]).toBe(
					"// node('langchain.agent', name, params, { subnodes: { model (one or array), tools? (array) } })",
				);
			});

			it('should use builderHint.inputs for mode-specific subnode filtering', () => {
				// Create a mock vector store node with builderHint specifying mode-specific subnodes
				const mockVectorStoreWithBuilderHint: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
					displayName: 'Simple Vector Store',
					group: ['transform'],
					version: 1.3,
					builderHint: {
						inputs: {
							ai_embedding: { required: true },
							ai_reranker: {
								required: false,
								displayOptions: {
									show: {
										useReranker: [true],
									},
								},
							},
							ai_document: {
								required: true,
								displayOptions: {
									show: {
										mode: ['insert'],
									},
								},
							},
						},
					},
					inputs: '={{ ... }}' as unknown as string[],
					outputs: [{ type: 'ai_tool' }],
					properties: [
						{
							displayName: 'Mode',
							name: 'mode',
							type: 'options',
							options: [
								{ name: 'Retrieve As Tool', value: 'retrieve-as-tool' },
								{ name: 'Insert', value: 'insert' },
							],
							default: 'retrieve-as-tool',
						},
						{
							displayName: 'Use Reranker',
							name: 'useReranker',
							type: 'boolean',
							default: false,
						},
					],
				};

				// Test for retrieve-as-tool mode - should NOT include ai_document
				const retrieveCombo = { mode: 'retrieve-as-tool' };
				const retrieveProps = generateTypes.getPropertiesForCombination(
					mockVectorStoreWithBuilderHint,
					retrieveCombo,
				);

				const retrieveContent = generateTypes.generateDiscriminatorFile(
					mockVectorStoreWithBuilderHint,
					1.3,
					retrieveCombo,
					retrieveProps,
				);

				// Should have embedding (required) and reranker (optional), and
				// should NOT have documentLoader (mode !== 'insert')
				expect(retrieveContent.split('\n')[1]).toBe(
					"// tool('langchain.vectorStoreInMemory', name, params, { subnodes: { embedding (one or array), reranker? } })",
				);
				// Should say when the node takes the reranker
				expect(retrieveContent.split('\n')[2]).toBe(
					'// subnodes.reranker @displayOptions.show useReranker=true',
				);

				// Test for insert mode - should include ai_document
				const insertCombo = { mode: 'insert' };
				const insertProps = generateTypes.getPropertiesForCombination(
					mockVectorStoreWithBuilderHint,
					insertCombo,
				);

				const insertContent = generateTypes.generateDiscriminatorFile(
					mockVectorStoreWithBuilderHint,
					1.3,
					insertCombo,
					insertProps,
				);

				// Should have embedding, reranker and documentLoader (mode === 'insert')
				expect(insertContent.split('\n')[1]).toBe(
					"// tool('langchain.vectorStoreInMemory', name, params, { subnodes: { embedding (one or array), reranker?, documentLoader (one or array) } })",
				);
			});
		});

		describe('buildDiscriminatorTree', () => {
			it('should build tree for resource/operation pattern', () => {
				const combinations = generateTypes.extractDiscriminatorCombinations(mockFreshserviceNode);
				const tree = generateTypes.buildDiscriminatorTree(combinations);

				expect(tree.type).toBe('resource_operation');
				expect(tree.resources).toBeDefined();
				expect(tree.resources?.get('ticket')).toContain('get');
				expect(tree.resources?.get('ticket')).toContain('create');
				expect(tree.resources?.get('ticket')).toContain('delete');
				expect(tree.resources?.get('agent')).toContain('get');
				expect(tree.resources?.get('agent')).toContain('create');
			});

			it('should build tree for single discriminator pattern', () => {
				const combinations = generateTypes.extractDiscriminatorCombinations(mockCodeNode);
				const tree = generateTypes.buildDiscriminatorTree(combinations);

				expect(tree.type).toBe('single');
				expect(tree.discriminatorName).toBe('mode');
				expect(tree.discriminatorValues).toContain('runOnceForAllItems');
				expect(tree.discriminatorValues).toContain('runOnceForEachItem');
			});
		});

		describe('generateResourceIndexFile', () => {
			it('should generate index for a resource directory', () => {
				const content = generateTypes.generateResourceIndexFile(mockFreshserviceNode, 1, 'ticket', [
					'get',
					'create',
					'delete',
				]);

				// Should re-export operations
				expect(content).toContain("export * from './operation_get'");
				expect(content).toContain("export * from './operation_create'");
				expect(content).toContain("export * from './operation_delete'");

				// Should import node types for union
				expect(content).toContain('FreshserviceV1TicketGetNode');
				expect(content).toContain('FreshserviceV1TicketCreateNode');
				expect(content).toContain('FreshserviceV1TicketDeleteNode');

				// Should have combined resource node type
				expect(content).toContain('FreshserviceV1TicketNode');
			});
		});

		describe('generateSplitVersionIndexFile', () => {
			it('should generate version index for resource/operation pattern without _shared re-export', () => {
				const combinations = generateTypes.extractDiscriminatorCombinations(mockFreshserviceNode);
				const tree = generateTypes.buildDiscriminatorTree(combinations);
				const content = generateTypes.generateSplitVersionIndexFile(mockFreshserviceNode, 1, tree);

				// Should NOT re-export from _shared (removed)
				expect(content).not.toContain("export * from './_shared'");

				// Should re-export resource directories
				expect(content).toContain("export * from './resource_ticket'");
				expect(content).toContain("export * from './resource_agent'");

				// Should have combined node type
				expect(content).toContain('FreshserviceV1Node');
				expect(content).toContain('FreshserviceV1TicketNode');
				expect(content).toContain('FreshserviceV1AgentNode');
			});

			it('should generate version index for single discriminator pattern without _shared re-export', () => {
				const combinations = generateTypes.extractDiscriminatorCombinations(mockCodeNode);
				const tree = generateTypes.buildDiscriminatorTree(combinations);
				const content = generateTypes.generateSplitVersionIndexFile(mockCodeNode, 2, tree);

				// Should NOT re-export from _shared (removed)
				expect(content).not.toContain("export * from './_shared'");

				// Should re-export mode files
				expect(content).toContain("export * from './mode_run_once_for_all_items'");
				expect(content).toContain("export * from './mode_run_once_for_each_item'");

				// Should have combined node type
				expect(content).toContain('CodeV2Node');
			});
		});

		describe('planSplitVersionFiles', () => {
			it('should plan correct file structure for resource/operation node without _shared.ts', () => {
				const plan = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1);

				// Should NOT have _shared.ts (removed)
				expect(plan.has('_shared.ts')).toBe(false);

				// Should have version index without _shared re-export
				expect(plan.has('index.ts')).toBe(true);
				expect(plan.get('index.ts')).not.toContain("export * from './_shared'");

				// Should have resource directories with index files
				expect(plan.has('resource_ticket/index.ts')).toBe(true);
				expect(plan.has('resource_agent/index.ts')).toBe(true);

				// Should have operation files
				expect(plan.has('resource_ticket/operation_get.ts')).toBe(true);
				expect(plan.has('resource_ticket/operation_create.ts')).toBe(true);
				expect(plan.has('resource_ticket/operation_delete.ts')).toBe(true);
				expect(plan.has('resource_agent/operation_get.ts')).toBe(true);
				expect(plan.has('resource_agent/operation_create.ts')).toBe(true);

				// Operation files should have correct content
				const ticketGetContent = plan.get('resource_ticket/operation_get.ts');
				expect(ticketGetContent).toContain("resource: 'ticket'");
				expect(ticketGetContent).toContain("operation: 'get'");
				expect(ticketGetContent).toContain('type Params = {');

				// The description in the header is the one of this resource
				expect(plan.get('resource_agent/operation_get.ts')?.split('\n')[0]).toBe(
					'// Freshservice v1 — resource=agent, operation=get: Get an agent',
				);
			});

			it('should plan correct file structure for single discriminator node (mode) without _shared.ts', () => {
				const plan = generateTypes.planSplitVersionFiles(mockCodeNode, 2);

				// Should NOT have _shared.ts (removed)
				expect(plan.has('_shared.ts')).toBe(false);

				// Should have version index without _shared re-export
				expect(plan.has('index.ts')).toBe(true);
				expect(plan.get('index.ts')).not.toContain("export * from './_shared'");

				// Should have mode files (flat, not nested)
				expect(plan.has('mode_run_once_for_all_items.ts')).toBe(true);
				expect(plan.has('mode_run_once_for_each_item.ts')).toBe(true);

				// Mode files should have correct content
				const allItemsContent = plan.get('mode_run_once_for_all_items.ts');
				expect(allItemsContent).toContain("mode: 'runOnceForAllItems'");
				expect(allItemsContent).toContain('type Params = {');

				// Should NOT have nested resource directories
				expect([...plan.keys()].some((k) => k.startsWith('resource_'))).toBe(false);
			});

			it('should generate self-contained discriminator files without imports (simplified for LLM)', () => {
				const plan = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1);

				// Operation files should NOT have imports (simplified output for LLM)
				const ticketGetContent = plan.get('resource_ticket/operation_get.ts');
				expect(ticketGetContent).not.toMatch(/^import type/m);
				expect(ticketGetContent).not.toContain("from '../_shared'");

				// Mode files should NOT have imports (simplified output for LLM)
				const codePlan = generateTypes.planSplitVersionFiles(mockCodeNode, 2);
				const modeContent = codePlan.get('mode_run_once_for_all_items.ts');
				expect(modeContent).not.toMatch(/^import type/m);
				expect(modeContent).not.toContain("from './_shared'");
			});

			it('should name the version in the call of every definition file of another version', () => {
				const latest = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1);
				const older = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1, {
					defaultVersion: 2,
				});
				const usageOf = (plan: Map<string, string>) =>
					[...plan]
						.filter(([file]) => file.endsWith('.ts') && !file.endsWith('index.ts'))
						.map(([, content]) => content.split('\n')[1]);

				expect(new Set(usageOf(latest))).toEqual(
					new Set(["// node('freshservice', name, params, { credentials: { freshserviceApi } })"]),
				);
				expect(new Set(usageOf(older))).toEqual(
					new Set([
						"// node('freshservice', name, params, { version: 1, credentials: { freshserviceApi } })",
					]),
				);
			});

			it('should generate schema files alongside type files for resource/operation pattern', () => {
				const plan = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1);

				// Should have schema files alongside type files (.schema.js - CommonJS JavaScript)
				expect(plan.has('resource_ticket/operation_get.schema.js')).toBe(true);
				expect(plan.has('resource_ticket/operation_create.schema.js')).toBe(true);
				expect(plan.has('resource_ticket/operation_delete.schema.js')).toBe(true);
				expect(plan.has('resource_agent/operation_get.schema.js')).toBe(true);
				expect(plan.has('resource_agent/operation_create.schema.js')).toBe(true);

				// Should have resource schema index files
				expect(plan.has('resource_ticket/index.schema.js')).toBe(true);
				expect(plan.has('resource_agent/index.schema.js')).toBe(true);

				// Should have version schema index file
				expect(plan.has('index.schema.js')).toBe(true);

				// Operation schema files should export factory function that receives helpers as parameters
				const ticketGetSchemaContent = plan.get('resource_ticket/operation_get.schema.js');
				// Helpers come from parameters, not require()
				expect(ticketGetSchemaContent).toContain(
					'module.exports = function getSchema({ parameters, z,',
				);
				expect(ticketGetSchemaContent).not.toContain("require('zod')");
				expect(ticketGetSchemaContent).not.toContain('base.schema');
				expect(ticketGetSchemaContent).toContain("resource: z.literal('ticket')");
				expect(ticketGetSchemaContent).toContain("operation: z.literal('get')");
			});

			it('should generate schema files alongside type files for single discriminator (mode)', () => {
				const plan = generateTypes.planSplitVersionFiles(mockCodeNode, 2);

				// Should have schema files (.schema.js - CommonJS JavaScript)
				expect(plan.has('mode_run_once_for_all_items.schema.js')).toBe(true);
				expect(plan.has('mode_run_once_for_each_item.schema.js')).toBe(true);

				// Should have version schema index file
				expect(plan.has('index.schema.js')).toBe(true);

				// Mode schema files should export factory function that receives helpers as parameters
				const modeSchemaContent = plan.get('mode_run_once_for_all_items.schema.js');
				// Helpers come from parameters, not require()
				expect(modeSchemaContent).toContain('module.exports = function getSchema({ parameters, z,');
				expect(modeSchemaContent).not.toContain("require('zod')");
				expect(modeSchemaContent).not.toContain('base.schema');
				expect(modeSchemaContent).toContain("mode: z.literal('runOnceForAllItems')");
			});

			it('should generate schema index files with factory functions', () => {
				const plan = generateTypes.planSplitVersionFiles(mockFreshserviceNode, 1);

				// Resource index.schema.js should require operation factories and export factory via module.exports
				const resourceSchemaIndex = plan.get('resource_ticket/index.schema.js');
				expect(resourceSchemaIndex).toContain(
					"const getCreateSchema = require('./operation_create.schema')",
				);
				expect(resourceSchemaIndex).toContain(
					"const getGetSchema = require('./operation_get.schema')",
				);
				expect(resourceSchemaIndex).toContain('module.exports = function getSchema');

				// Version index.schema.js should require resource factories and export factory via module.exports
				const versionSchemaIndex = plan.get('index.schema.js');
				expect(versionSchemaIndex).toContain(
					"const getTicketSchema = require('./resource_ticket/index.schema')",
				);
				expect(versionSchemaIndex).toContain(
					"const getAgentSchema = require('./resource_agent/index.schema')",
				);
				expect(versionSchemaIndex).toContain('module.exports = function getSchema');
			});
		});
	});

	// =========================================================================
	// Narrowed Subnode Config Generation Tests
	// =========================================================================

	describe('narrowed subnode config generation', () => {
		describe('extractAIInputTypes', () => {
			it('should extract AI input types from static array inputs', () => {
				const mockAgentNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'main' },
						{ type: 'ai_languageModel', displayName: 'Model' },
						{ type: 'ai_memory', displayName: 'Memory' },
						{ type: 'ai_tool', displayName: 'Tool' },
						{ type: 'ai_outputParser', displayName: 'Output Parser' },
					],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockAgentNode);
				const types = result.map((r) => r.type);
				expect(types).toContain('ai_languageModel');
				expect(types).toContain('ai_memory');
				expect(types).toContain('ai_tool');
				expect(types).toContain('ai_outputParser');
				expect(types).not.toContain('main');
				expect(types).not.toContain('ai_vectorStore');
			});

			it('should extract AI input types from dynamic expression inputs', () => {
				const mockAgentWithExpressionInputs: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: `={{
						let specialInputs = [
							{ type: "ai_languageModel" },
							{ type: "ai_memory" },
							{ type: "ai_tool" },
						];
						return specialInputs;
					}}` as unknown as string[],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockAgentWithExpressionInputs);
				const types = result.map((r) => r.type);
				expect(types).toContain('ai_languageModel');
				expect(types).toContain('ai_memory');
				expect(types).toContain('ai_tool');
				expect(types).not.toContain('ai_vectorStore');
			});

			it('should return empty array for nodes with no AI inputs', () => {
				const mockHttpNode: NodeTypeDescription = {
					name: 'n8n-nodes-base.httpRequest',
					displayName: 'HTTP Request',
					description: 'Makes HTTP requests',
					group: ['transform'],
					version: 4.2,
					inputs: ['main'],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockHttpNode);
				expect(result).toEqual([]);
			});

			it('should deduplicate AI input types', () => {
				const mockNodeWithDuplicates: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'ai_languageModel', displayName: 'Chat Model' },
						{ type: 'ai_languageModel', displayName: 'Fallback Model' },
						{ type: 'ai_tool' },
					],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockNodeWithDuplicates);
				expect(result.filter((r) => r.type === 'ai_languageModel').length).toBe(1);
			});

			it('should handle string array inputs format', () => {
				const mockNodeWithStringInputs: NodeTypeDescription = {
					name: 'n8n-nodes-base.set',
					displayName: 'Set',
					description: 'Set values',
					group: ['transform'],
					version: 3,
					inputs: ['main'],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockNodeWithStringInputs);
				expect(result).toEqual([]);
			});

			it('should extract required status from AI inputs', () => {
				const mockAgentNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'ai_languageModel', required: true },
						{ type: 'ai_memory' }, // required: undefined = optional
						{ type: 'ai_tool' },
					],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockAgentNode);
				expect(result).toContainEqual({ type: 'ai_languageModel', required: true });
				expect(result).toContainEqual({ type: 'ai_memory', required: false });
				expect(result).toContainEqual({ type: 'ai_tool', required: false });
			});

			it('should mark type as required if ANY input of that type is required', () => {
				const mockNodeWithDuplicates: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'ai_languageModel', displayName: 'Chat Model', required: true },
						{ type: 'ai_languageModel', displayName: 'Fallback Model' }, // not required
						{ type: 'ai_tool' },
					],
					outputs: ['main'],
					properties: [],
				};
				const result = generateTypes.extractAIInputTypes(mockNodeWithDuplicates);
				const modelInput = result.find((r) => r.type === 'ai_languageModel');
				expect(modelInput?.required).toBe(true);
			});
		});

		describe('extractAIInputTypesFromBuilderHint', () => {
			it('should extract inputs from builderHint when present', () => {
				const mockNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
					displayName: 'Simple Vector Store',
					group: ['transform'],
					version: 1.3,
					builderHint: {
						inputs: {
							ai_embedding: { required: true },
							ai_reranker: {
								required: false,
								displayOptions: {
									show: {
										useReranker: [true],
									},
								},
							},
							ai_document: {
								required: true,
								displayOptions: {
									show: {
										mode: ['insert'],
									},
								},
							},
						},
					},
					inputs: '={{ ... }}' as unknown as string[],
					outputs: ['main'],
					properties: [],
				};

				// For retrieve-as-tool mode - ai_document should be excluded
				const result = generateTypes.extractAIInputTypesFromBuilderHint(mockNode, {
					mode: 'retrieve-as-tool',
				});

				expect(result).toContainEqual({ type: 'ai_embedding', required: true });
				expect(result).toContainEqual({
					type: 'ai_reranker',
					required: false,
					displayOptions: {
						show: {
							useReranker: [true],
						},
					},
				});
				// ai_document should NOT be included (mode !== 'insert')
				expect(result.find((r) => r.type === 'ai_document')).toBeUndefined();
			});

			it('should include ai_document for insert mode', () => {
				const mockNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
					displayName: 'Simple Vector Store',
					group: ['transform'],
					version: 1.3,
					builderHint: {
						inputs: {
							ai_embedding: { required: true },
							ai_document: {
								required: true,
								displayOptions: {
									show: {
										mode: ['insert'],
									},
								},
							},
						},
					},
					inputs: '={{ ... }}' as unknown as string[],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.extractAIInputTypesFromBuilderHint(mockNode, {
					mode: 'insert',
				});

				expect(result.find((r) => r.type === 'ai_document')).toBeDefined();
				expect(result.find((r) => r.type === 'ai_document')?.required).toBe(true);
			});

			it('should fall back to extractAIInputTypes when no builderHint and mark all as optional', () => {
				const mockNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					group: ['transform'],
					version: 3.1,
					inputs: [{ type: 'ai_embedding', required: true }], // Even if marked required in inputs
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.extractAIInputTypesFromBuilderHint(mockNode);
				// Should be optional in fallback, regardless of inputs definition
				expect(result).toContainEqual({ type: 'ai_embedding', required: false });
			});

			it('should strip discriminator displayOptions and keep non-discriminator ones', () => {
				const mockNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.vectorStoreInMemory',
					displayName: 'Simple Vector Store',
					group: ['transform'],
					version: 1.3,
					builderHint: {
						inputs: {
							ai_reranker: {
								required: false,
								displayOptions: {
									show: {
										mode: ['retrieve-as-tool', 'load'], // discriminator - should be stripped
										useReranker: [true], // non-discriminator - should be kept
									},
								},
							},
						},
					},
					inputs: '={{ ... }}' as unknown as string[],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.extractAIInputTypesFromBuilderHint(mockNode, {
					mode: 'retrieve-as-tool',
				});

				const reranker = result.find((r) => r.type === 'ai_reranker');
				expect(reranker).toBeDefined();
				// Should only have non-discriminator displayOptions
				expect(reranker?.displayOptions).toEqual({
					show: {
						useReranker: [true],
					},
				});
				// Mode should NOT be in the displayOptions (it was used for filtering)
				expect(reranker?.displayOptions?.show?.mode).toBeUndefined();
			});
		});

		describe('sub-node slots in the call to copy', () => {
			type AiInput = NonNullable<NonNullable<NodeTypeDescription['builderHint']>['inputs']>[string];

			/** The header of a node that declares the given AI inputs. */
			const headerOf = (inputs: Record<string, AiInput>): string[] => {
				const node: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					group: ['transform'],
					version: 3.1,
					builderHint: { inputs },
					inputs: ['main'],
					outputs: ['main'],
					properties: [],
				};
				return generateTypes.generateSingleVersionTypeFile(node, 3.1).split('\n');
			};

			it('should show only the accepted sub-node slots', () => {
				const [, usage] = headerOf({
					ai_languageModel: {},
					ai_memory: {},
					ai_tool: {},
					ai_outputParser: {},
				});

				expect(usage).toBe(
					"// node('langchain.agent', name, params, { subnodes: { model? (one or array), memory?, tools? (array), outputParser? } })",
				);
			});

			it('should show no subnodes option for nodes with no AI inputs', () => {
				const [, usage] = headerOf({});

				expect(usage).toBe("// node('langchain.agent', name, params)");
			});

			it('should say which slots take one sub-node, an array, or both', () => {
				const [, usage] = headerOf({
					ai_languageModel: { required: true },
					ai_memory: { required: true },
					ai_tool: { required: true },
				});

				// model can be single or array, memory is single, tools is array
				expect(usage).toContain('subnodes: { model (one or array), memory, tools (array) }');
			});

			it('should mark only the slots that are not required with "?"', () => {
				const [, usage] = headerOf({
					ai_languageModel: { required: true },
					ai_memory: { required: false },
				});

				expect(usage).toContain('subnodes: { model (one or array), memory? }');
			});

			it('should add a comment line for non-discriminator displayOptions', () => {
				const [, usage, condition, firstType] = headerOf({
					ai_embedding: { required: true },
					ai_reranker: {
						required: false,
						displayOptions: { show: { useReranker: [true] } },
					},
				});

				expect(usage).toContain('subnodes: { embedding (one or array), reranker? }');
				expect(condition).toBe('// subnodes.reranker @displayOptions.show useReranker=true');
				expect(firstType).toBe('type Params = {}');
			});
		});

		describe('generateSingleVersionTypeFile with narrowed subnodes', () => {
			it('should generate narrowed subnode config for AI nodes', () => {
				const mockAgentNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'main' },
						{ type: 'ai_languageModel', displayName: 'Model' },
						{ type: 'ai_memory', displayName: 'Memory' },
						{ type: 'ai_tool', displayName: 'Tool' },
						{ type: 'ai_outputParser', displayName: 'Output Parser' },
					],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.generateSingleVersionTypeFile(mockAgentNode, 3.1);

				// Should have the slots of the AI inputs, and no other slot
				// (no vectorStore, embedding, retriever)
				expect(result.split('\n')[1]).toBe(
					"// node('langchain.agent', name, params, { subnodes: { model? (one or array), memory?, tools? (array), outputParser? } })",
				);
			});

			it('should not generate narrowed subnode config for non-AI nodes', () => {
				const mockHttpNode: NodeTypeDescription = {
					name: 'n8n-nodes-base.httpRequest',
					displayName: 'HTTP Request',
					description: 'Makes HTTP requests',
					group: ['transform'],
					version: 4.2,
					inputs: ['main'],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.generateSingleVersionTypeFile(mockHttpNode, 4.2);

				// Should NOT have a subnodes option
				expect(result).not.toContain('subnodes');
			});

			it('should not use the SDK instance types when AI inputs exist', () => {
				const mockAgentNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					inputs: [
						{ type: 'main' },
						{ type: 'ai_languageModel', displayName: 'Model' },
						{ type: 'ai_tool', displayName: 'Tool' },
					],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.generateSingleVersionTypeFile(mockAgentNode, 3.1);

				// Should NOT have imports (simplified output for LLM)
				expect(result).not.toMatch(/^import type/m);
				// The slot names are enough: each has a factory of the same name in the SDK
				expect(result).toContain('subnodes: { model? (one or array), tools? (array) }');
				expect(result).not.toContain('LanguageModelInstance');
				expect(result).not.toContain('ToolInstance');
			});

			it('should generate non-optional fields for required AI inputs', () => {
				const mockAgentNode: NodeTypeDescription = {
					name: '@n8n/n8n-nodes-langchain.agent',
					displayName: 'AI Agent',
					description: 'AI Agent node',
					group: ['transform'],
					version: 3.1,
					builderHint: {
						inputs: {
							ai_languageModel: { required: true },
							ai_memory: { required: false },
							ai_tool: { required: false },
						},
					},
					inputs: [
						{ type: 'main' },
						{ type: 'ai_languageModel', displayName: 'Model', required: true },
						{ type: 'ai_memory', displayName: 'Memory' },
						{ type: 'ai_tool', displayName: 'Tool' },
					],
					outputs: ['main'],
					properties: [],
				};

				const result = generateTypes.generateSingleVersionTypeFile(mockAgentNode, 3.1);

				// model should be non-optional (required: true). memory and tools
				// should be optional (no required field)
				expect(result).toContain('subnodes: { model (one or array), memory?, tools? (array) }');
			});
		});
	});

	describe('generated definition files should be simplified (no imports, no section dividers)', () => {
		/** The lines of a definition that are neither a comment nor inside a type. */
		const topLevelStatements = (content: string): string[] =>
			content.split('\n').filter((line) => /^[A-Za-z]/.test(line));

		describe('generateDiscriminatorFile', () => {
			it('should NOT contain import type statements', () => {
				const content = generateTypes.generateDiscriminatorFile(
					mockGmailNode,
					2,
					{ resource: 'message', operation: 'send' },
					mockGmailNode.properties.filter((p) =>
						p.displayOptions?.show?.resource?.includes('message'),
					),
				);

				expect(content).not.toMatch(/^import type/m);
			});

			it('should NOT contain section dividers', () => {
				const content = generateTypes.generateDiscriminatorFile(
					mockGmailNode,
					2,
					{ resource: 'message', operation: 'send' },
					mockGmailNode.properties.filter((p) =>
						p.displayOptions?.show?.resource?.includes('message'),
					),
				);

				expect(content).not.toMatch(/^\/\/ =+$/m);
				expect(content).not.toMatch(/^\/\/ Credentials$/m);
				expect(content).not.toMatch(/^\/\/ Config$/m);
				expect(content).not.toMatch(/^\/\/ Node Type$/m);
			});

			it('should contain the params type and no node wrapper type', () => {
				const content = generateTypes.generateDiscriminatorFile(
					mockGmailNode,
					2,
					{ resource: 'message', operation: 'send' },
					mockGmailNode.properties.filter((p) =>
						p.displayOptions?.show?.resource?.includes('message'),
					),
				);

				expect(topLevelStatements(content)).toEqual(['type Params = {']);
				expect(content).not.toContain('NodeConfig<');
				expect(content).not.toContain('interface Credentials');
				// The header carries what the wrapper type carried
				expect(content.split('\n')[1]).toBe(
					"// node('gmail', name, params, { version: 2, credentials: { gmailOAuth2 } })",
				);
			});
		});

		describe('generateSingleVersionTypeFile', () => {
			it('should NOT contain import type statements', () => {
				const content = generateTypes.generateSingleVersionTypeFile(mockGmailNode, 2);

				expect(content).not.toMatch(/^import type/m);
			});

			it('should NOT contain section dividers', () => {
				const content = generateTypes.generateSingleVersionTypeFile(mockGmailNode, 2);

				expect(content).not.toMatch(/^\/\/ =+$/m);
				expect(content).not.toMatch(/^\/\/ Parameters$/m);
				expect(content).not.toMatch(/^\/\/ Credentials$/m);
				expect(content).not.toMatch(/^\/\/ Node Types$/m);
			});

			it('should contain one params type for each combination and no wrapper type', () => {
				const content = generateTypes.generateSingleVersionTypeFile(mockGmailNode, 2);

				// A built nodes-base adds the output types of the real Gmail schemas.
				const statements = topLevelStatements(content);
				expect(statements.filter((line) => /^type \w+Params = \{$/.test(line))).toHaveLength(9);
				expect(
					statements.filter((line) => !/^type \w+(?:Params|OutputItem\w*) = /.test(line)),
				).toEqual([]);
			});
		});

		describe('generateNodeTypeFile', () => {
			it('should NOT contain import type statements', () => {
				const content = generateTypes.generateNodeTypeFile(mockGmailNode);

				expect(content).not.toMatch(/^import type/m);
			});

			it('should NOT contain section dividers', () => {
				const content = generateTypes.generateNodeTypeFile(mockGmailNode);

				expect(content).not.toMatch(/^\/\/ =+$/m);
				expect(content).not.toMatch(/^\/\/ Parameters$/m);
				expect(content).not.toMatch(/^\/\/ Credentials$/m);
				expect(content).not.toMatch(/^\/\/ Node Types$/m);
			});

			it('should contain one params type for each combination and no other statement', () => {
				const content = generateTypes.generateNodeTypeFile(mockGmailNode);

				const statements = topLevelStatements(content);
				expect(statements).toHaveLength(9);
				expect(statements.every((line) => /^type \w+Params = \{$/.test(line))).toBe(true);
			});
		});
	});

	describe('jsonSchemaToTypeScript with additionalProperties', () => {
		it('adds an index signature when an object has properties and an additionalProperties schema', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { id: { type: 'string' } },
				additionalProperties: { type: ['number', 'null'] },
			});

			expect(result).toBe('{ id?: string; [key: string]: number | null | string | undefined }');
		});

		it('keeps the declared property types in the index signature union once', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { id: { type: 'string' }, name: { type: 'string' } },
				additionalProperties: { type: 'string' },
			});

			expect(result).toContain('[key: string]: string | undefined }');
		});

		it('keeps nested object types intact in the index signature union', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { date: { type: 'object', properties: { end: { type: ['string', 'null'] } } } },
				additionalProperties: { type: ['string', 'null'] },
			});

			expect(result).toBe(
				[
					'{',
					'\tdate?: { end?: string | null }',
					'\t[key: string]: string | null | { end?: string | null } | undefined',
					'}',
				].join('\n'),
			);
		});

		it('adds an unknown index signature for additionalProperties: true', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { id: { type: 'string' } },
				additionalProperties: true,
			});

			expect(result).toBe('{ id?: string; [key: string]: unknown }');
		});

		it('adds an unknown index signature to nested open objects', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: {
					fields: {
						type: 'object',
						properties: { Name: { type: 'string' } },
						additionalProperties: true,
					},
				},
			});

			expect(result).toBe('{ fields?: { Name?: string; [key: string]: unknown } }');
		});

		it('does not add an index signature for additionalProperties: false or absent', () => {
			const closed = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { id: { type: 'string' } },
				additionalProperties: false,
			});
			const absent = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				properties: { id: { type: 'string' } },
			});

			expect(closed).not.toContain('[key: string]');
			expect(absent).not.toContain('[key: string]');
		});

		it('still emits a Record when an object has only additionalProperties', () => {
			const result = generateTypes.jsonSchemaToTypeScript({
				type: 'object',
				additionalProperties: { type: 'number' },
			});

			expect(result).toBe('Record<string, number>');
		});
	});

	describe('discoverSchemasForNode', () => {
		// Use real filesystem with temp directories under NODES_BASE_DIST
		const NODES_BASE_DIST = path.resolve(__dirname, '../../../../nodes-base/dist/nodes');

		function createTestSchemaDir(nodeName: string, version: string, files: Record<string, string>) {
			const schemaDir = path.join(NODES_BASE_DIST, nodeName, '__schema__', version);
			fs.mkdirSync(schemaDir, { recursive: true });
			for (const [filePath, content] of Object.entries(files)) {
				const fullPath = path.join(schemaDir, filePath);
				fs.mkdirSync(path.dirname(fullPath), { recursive: true });
				fs.writeFileSync(fullPath, content);
			}
			return path.join(NODES_BASE_DIST, nodeName);
		}

		function cleanupTestDir(nodeName: string) {
			const dir = path.join(NODES_BASE_DIST, nodeName);
			fs.rmSync(dir, { recursive: true, force: true });
		}

		it('discovers JSON files directly in the version directory (no resource/operation)', () => {
			const nodeName = '__TestWebhookRootJson__';
			const mockSchema = {
				type: 'object',
				properties: {
					body: { type: 'object' },
					webhookUrl: { type: 'string' },
				},
				version: 1,
			};

			try {
				createTestSchemaDir(nodeName, 'v2.0.0', {
					'output.json': JSON.stringify(mockSchema),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					2,
					nodeName,
				);

				expect(result).toHaveLength(1);
				expect(result[0]).toEqual({
					resource: '',
					operation: 'output',
					schema: mockSchema,
				});
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('discovers <operation>.<param>-<value>.json files as variants, not as operations', () => {
			const nodeName = '__TestParameterVariants__';
			const plain = { type: 'object', properties: { From: { type: 'string' } } };
			const raw = { type: 'object', properties: { text: { type: 'string' } } };

			try {
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'message/get.json': JSON.stringify(plain),
					'message/get.simple-false.json': JSON.stringify(raw),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					1,
					nodeName,
				);

				expect(result).toHaveLength(2);
				expect(result).toContainEqual({ resource: 'message', operation: 'get', schema: plain });
				expect(result).toContainEqual({
					resource: 'message',
					operation: 'get',
					variant: 'simple-false',
					schema: raw,
				});
				expect(generateTypes.findSchemaForOperation(result, 'message', 'get')?.schema).toEqual(
					plain,
				);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('exact-matches fractional typeVersions against minor-versioned dirs', () => {
			const nodeName = '__TestMinorVersionExact__';
			const schema = { type: 'object', properties: { id: { type: 'string' } } };

			try {
				createTestSchemaDir(nodeName, 'v2.0.0', {
					'contact/get.json': JSON.stringify({ type: 'object', properties: {} }),
				});
				createTestSchemaDir(nodeName, 'v2.3.0', {
					'contact/get.json': JSON.stringify(schema),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					2.3,
					nodeName,
				);

				expect(result).toHaveLength(1);
				expect(result[0].schema).toEqual(schema);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('falls back to the closest LOWER version comparing full X.Y.Z tuples', () => {
			const nodeName = '__TestMinorVersionFallback__';
			const older = { type: 'object', properties: { a: { type: 'string' } } };
			const closest = { type: 'object', properties: { b: { type: 'string' } } };
			const newer = { type: 'object', properties: { c: { type: 'string' } } };

			try {
				createTestSchemaDir(nodeName, 'v2.0.0', { 'contact/get.json': JSON.stringify(older) });
				createTestSchemaDir(nodeName, 'v2.2.0', { 'contact/get.json': JSON.stringify(closest) });
				createTestSchemaDir(nodeName, 'v2.4.0', { 'contact/get.json': JSON.stringify(newer) });

				// 2.3 has no exact dir: must pick v2.2.0 (closest lower), never v2.4.0.
				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					2.3,
					nodeName,
				);

				expect(result).toHaveLength(1);
				expect(result[0].schema).toEqual(closest);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('resolves to a higher same-major minor before dropping to an older major', () => {
			const nodeName = '__TestSameMajorAbove__';
			const v1Schema = { type: 'object', properties: { legacy: { type: 'string' } } };
			const v22Schema = { type: 'object', properties: { current: { type: 'string' } } };

			try {
				// The Notion shape: node versions 2 and 2.1 share the class behind
				// v2.2.0 — falling to v1.0.0 would silently lose their schemas.
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'contact/get.json': JSON.stringify(v1Schema),
				});
				createTestSchemaDir(nodeName, 'v2.2.0', {
					'contact/get.json': JSON.stringify(v22Schema),
				});

				for (const version of [2, 2.1]) {
					const result = generateTypes.discoverSchemasForNode(
						`n8n-nodes-base.${nodeName}`,
						version,
						nodeName,
					);

					expect(result).toHaveLength(1);
					expect(result[0].schema).toEqual(v22Schema);
				}
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('fills gaps per file from lower minors when the exact dir is sparse', () => {
			const nodeName = '__TestPerFileFallback__';
			const searchSchema = { type: 'object', properties: { matches: { type: 'array' } } };
			const postSchema = { type: 'object', properties: { ts: { type: 'string' } } };
			const stalePostSchema = { type: 'object', properties: { old: { type: 'boolean' } } };

			try {
				// The Slack shape: v2.7.0 exists but only holds message/search.json,
				// while v2.3.0 holds message/post.json — post must resolve from v2.3.0.
				createTestSchemaDir(nodeName, 'v2.3.0', {
					'message/post.json': JSON.stringify(postSchema),
					'message/search.json': JSON.stringify(stalePostSchema),
				});
				createTestSchemaDir(nodeName, 'v2.7.0', {
					'message/search.json': JSON.stringify(searchSchema),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					2.7,
					nodeName,
				);

				expect(result).toHaveLength(2);
				expect(result.find((s) => s.operation === 'search')?.schema).toEqual(searchSchema);
				expect(result.find((s) => s.operation === 'post')?.schema).toEqual(postSchema);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('never falls forward to a newer major', () => {
			const nodeName = '__TestNoNewerMajor__';

			try {
				createTestSchemaDir(nodeName, 'v3.0.0', {
					'contact/get.json': JSON.stringify({ type: 'object' }),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					2,
					nodeName,
				);

				expect(result).toHaveLength(0);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('discovers both root-level JSON files and resource subdirectories', () => {
			const nodeName = '__TestMixedNodeBoth__';
			const rootSchema = { type: 'object', properties: { id: { type: 'string' } } };
			const resourceSchema = { type: 'object', properties: { name: { type: 'string' } } };

			try {
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'output.json': JSON.stringify(rootSchema),
					'contact/get.json': JSON.stringify(resourceSchema),
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					1,
					nodeName,
				);

				expect(result).toHaveLength(2);

				const rootEntry = result.find((s) => s.resource === '');
				const resourceEntry = result.find((s) => s.resource === 'contact');

				expect(rootEntry).toEqual({
					resource: '',
					operation: 'output',
					schema: rootSchema,
				});
				expect(resourceEntry).toEqual({
					resource: 'contact',
					operation: 'get',
					schema: resourceSchema,
				});
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('matches schema folders case-insensitively (chainLlm -> ChainLLM)', () => {
			const nodeName = '__testchainllm__';
			const schema = { type: 'object', properties: { text: { type: 'string' } } };

			try {
				createTestSchemaDir('Nested/__TESTCHAINLLM__', 'v1.9.0', {
					'output.json': JSON.stringify(schema),
				});

				const result = generateTypes.discoverSchemasForNode(
					`@n8n/n8n-nodes-langchain.${nodeName}`,
					1.9,
				);

				expect(result).toHaveLength(1);
				expect(result[0].schema).toEqual(schema);
			} finally {
				cleanupTestDir('Nested');
			}
		});

		it('discovers schemas from the current package before falling back to nodes-base', () => {
			const nodeName = '__TestOwnPackageSchema__';
			const ownSchema = { type: 'object', properties: { output: { type: 'object' } } };
			const packageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-root-test-'));
			const originalCwd = process.cwd();

			try {
				const schemaDir = path.join(packageDir, 'dist/nodes/chains', nodeName, '__schema__/v1.2.0');
				fs.mkdirSync(schemaDir, { recursive: true });
				fs.writeFileSync(path.join(schemaDir, 'output.json'), JSON.stringify(ownSchema));

				process.chdir(packageDir);
				const result = generateTypes.discoverSchemasForNode(
					`@n8n/n8n-nodes-langchain.${nodeName}`,
					1.2,
				);

				expect(result).toHaveLength(1);
				expect(result[0]).toEqual({ resource: '', operation: 'output', schema: ownSchema });
			} finally {
				process.chdir(originalCwd);
				fs.rmSync(packageDir, { recursive: true, force: true });
			}
		});

		it('skips invalid JSON files at the root level', () => {
			const nodeName = '__TestInvalidRootJson__';

			try {
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'broken.json': 'not valid json {{{',
				});

				const result = generateTypes.discoverSchemasForNode(
					`n8n-nodes-base.${nodeName}`,
					1,
					nodeName,
				);

				expect(result).toHaveLength(0);
			} finally {
				cleanupTestDir(nodeName);
			}
		});
	});

	describe('generateSingleVersionTypeFile with root-level output schema', () => {
		const NODES_BASE_DIST = path.resolve(__dirname, '../../../../nodes-base/dist/nodes');

		function createTestSchemaDir(nodeName: string, version: string, files: Record<string, string>) {
			const schemaDir = path.join(NODES_BASE_DIST, nodeName, '__schema__', version);
			fs.mkdirSync(schemaDir, { recursive: true });
			for (const [filePath, content] of Object.entries(files)) {
				const fullPath = path.join(schemaDir, filePath);
				fs.mkdirSync(path.dirname(fullPath), { recursive: true });
				fs.writeFileSync(fullPath, content);
			}
		}

		function cleanupTestDir(nodeName: string) {
			const dir = path.join(NODES_BASE_DIST, nodeName);
			fs.rmSync(dir, { recursive: true, force: true });
		}

		it('produces an output type for a node without resource/operation discriminators', () => {
			const nodeName = '__TestWebhookOutput__';
			const mockSchema = {
				type: 'object',
				properties: {
					body: { type: 'object' },
					webhookUrl: { type: 'string' },
				},
			};

			const mockWebhookNode: NodeTypeDescription = {
				name: `n8n-nodes-base.${nodeName}`,
				displayName: 'Test Webhook',
				description: 'Test webhook node',
				group: ['trigger'],
				version: 2,
				inputs: [],
				outputs: ['main'],
				schemaPath: nodeName,
				properties: [
					{
						displayName: 'HTTP Method',
						name: 'httpMethod',
						type: 'options',
						options: [
							{ name: 'GET', value: 'GET' },
							{ name: 'POST', value: 'POST' },
						],
						default: 'GET',
					},
				],
			};

			try {
				createTestSchemaDir(nodeName, 'v2.0.0', {
					'output.json': JSON.stringify(mockSchema),
				});

				const content = generateTypes.generateSingleVersionTypeFile(mockWebhookNode, 2);

				// Should end with an output type derived from the schema, with its properties
				expect(content.split('\n').at(-1)).toBe(
					'type OutputItem = { body?: Record<string, unknown>; webhookUrl?: string }',
				);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		it('keeps user-defined keys open when the output schema allows additional properties', () => {
			const nodeName = '__TestOpenOutputTrigger__';
			const mockSchema = {
				type: 'object',
				properties: { submittedAt: { type: 'string' } },
				additionalProperties: true,
			};
			const mockTriggerNode: NodeTypeDescription = {
				name: `n8n-nodes-base.${nodeName}`,
				displayName: 'Test Open Output Trigger',
				description: 'Test trigger with open output',
				group: ['trigger'],
				version: 1,
				inputs: [],
				outputs: ['main'],
				schemaPath: nodeName,
				properties: [],
			};

			try {
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'output.json': JSON.stringify(mockSchema),
				});

				const content = generateTypes.generateSingleVersionTypeFile(mockTriggerNode, 1);

				expect(content).toContain(
					'type OutputItem = { submittedAt?: string; [key: string]: unknown }',
				);
			} finally {
				cleanupTestDir(nodeName);
			}
		});

		describe('parameter variants of a node without an operation', () => {
			const nodeName = '__TestTriggerVariants__';
			const triggerNode: NodeTypeDescription = {
				name: `n8n-nodes-base.${nodeName}`,
				displayName: 'Test Trigger Variants',
				description: 'Test trigger with a simplify option',
				group: ['trigger'],
				version: 1,
				inputs: [],
				outputs: ['main'],
				schemaPath: nodeName,
				properties: [{ displayName: 'Simplify', name: 'simple', type: 'boolean', default: true }],
			};
			const files = {
				'output.json': JSON.stringify({
					type: 'object',
					properties: { Subject: { type: 'string' } },
				}),
				'output.simple-false.json': JSON.stringify({
					type: 'object',
					properties: { headers: { type: 'object' } },
				}),
			};

			it('emits an output type for the variant and keeps the plain one for the default', () => {
				try {
					createTestSchemaDir(nodeName, 'v1.0.0', files);

					const content = generateTypes.generateSingleVersionTypeFile(triggerNode, 1);

					expect(content).toContain('type OutputItem = { Subject?: string }');
					expect(content).toContain(
						'type OutputItemSimpleFalse = { headers?: Record<string, unknown> }',
					);
				} finally {
					cleanupTestDir(nodeName);
				}
			});

			it('names the parameter value of each output type in the comment above it', () => {
				try {
					createTestSchemaDir(nodeName, 'v1.0.0', files);

					const content = generateTypes.generateSingleVersionTypeFile(triggerNode, 1);

					expect(content).toContain('// when simple=true (default)\ntype OutputItem = ');
					expect(content).toContain('// when simple=false\ntype OutputItemSimpleFalse = ');
				} finally {
					cleanupTestDir(nodeName);
				}
			});

			it('keeps a layout variant such as with-parser out of the parameter variants', () => {
				try {
					createTestSchemaDir(nodeName, 'v1.0.0', {
						'output.json': files['output.json'],
						'output.with-parser.json': JSON.stringify({
							type: 'object',
							properties: { parsed: { type: 'object' } },
						}),
					});

					const content = generateTypes.generateSingleVersionTypeFile(triggerNode, 1);

					expect(content).toContain('Subject?:');
					expect(content).not.toContain('parsed?:');
					expect(content).not.toContain('WithParser');
				} finally {
					cleanupTestDir(nodeName);
				}
			});

			it('still types the parameter variants when a layout variant is next to them', () => {
				try {
					createTestSchemaDir(nodeName, 'v1.0.0', {
						...files,
						'output.with-parser.json': JSON.stringify({
							type: 'object',
							properties: { parsed: { type: 'object' } },
						}),
					});

					const content = generateTypes.generateSingleVersionTypeFile(triggerNode, 1);

					expect(content).toContain('// when simple=false\ntype OutputItemSimpleFalse = {');
					expect(content).not.toContain('parsed?:');
				} finally {
					cleanupTestDir(nodeName);
				}
			});
		});

		it('prefers output.json over a sibling action file in a shared schema folder', () => {
			const nodeName = '__TestSharedFolderTrigger__';
			const triggerNode: NodeTypeDescription = {
				name: `n8n-nodes-base.${nodeName}`,
				displayName: 'Test Shared Trigger',
				description: 'Test trigger that shares its schema folder with an action node',
				group: ['trigger'],
				version: 1,
				inputs: [],
				outputs: ['main'],
				schemaPath: nodeName,
				properties: [{ displayName: 'Event', name: 'event', type: 'string', default: '' }],
			};

			try {
				createTestSchemaDir(nodeName, 'v1.0.0', {
					'aSendLegacy.json': JSON.stringify({
						type: 'object',
						properties: { actionField: { type: 'string' } },
					}),
					'output.json': JSON.stringify({
						type: 'object',
						properties: { triggerField: { type: 'string' } },
					}),
				});

				const content = generateTypes.generateSingleVersionTypeFile(triggerNode, 1);

				expect(content).toContain('triggerField');
				expect(content).not.toContain('actionField');
			} finally {
				cleanupTestDir(nodeName);
			}
		});
	});
});

// =============================================================================
// orchestrateGeneration Tests
// =============================================================================

describe('orchestrateGeneration', () => {
	const outputDir = path.join(os.tmpdir(), `n8n-test-orchestrate-${Date.now()}`);
	let mod: typeof GenerateTypesModule;

	beforeAll(async () => {
		mod = await import('../generate-types/generate-types.js');
		// Cold module compilation can exceed the default 10s hook timeout on a
		// loaded CI runner, so give the import ample headroom.
	}, 30_000);

	afterAll(async () => {
		await fs.promises.rm(outputDir, { recursive: true, force: true });
	});

	it('should generate .ts type files and .schema.js schema files for each node version', async () => {
		const nodes: NodeTypeDescription[] = [
			{
				name: 'n8n-nodes-base.testNode',
				displayName: 'Test Node',
				description: 'A test node',
				group: ['transform'],
				version: 1,
				properties: [
					{
						name: 'operation',
						displayName: 'Operation',
						type: 'string',
						default: 'get',
					},
				] as NodeProperty[],
				inputs: ['main'],
				outputs: ['main'],
			},
		];

		const result = await mod.orchestrateGeneration({ nodes, outputDir });
		expect(result.nodeCount).toBe(1);

		// Verify .ts file exists
		const tsFile = path.join(outputDir, 'nodes', 'n8n-nodes-base', 'testNode', 'v1.ts');
		expect(fs.existsSync(tsFile)).toBe(true);

		// Verify .schema.js file exists alongside each .ts
		const schemaFile = path.join(outputDir, 'nodes', 'n8n-nodes-base', 'testNode', 'v1.schema.js');
		expect(fs.existsSync(schemaFile)).toBe(true);

		// Verify index.ts generated, with the default version in its header
		const indexFile = path.join(outputDir, 'nodes', 'n8n-nodes-base', 'testNode', 'index.ts');
		expect(fs.existsSync(indexFile)).toBe(true);
		expect(fs.readFileSync(indexFile, 'utf-8')).toContain(' * Default version: 1\n');
	});

	it('should skip hidden nodes', async () => {
		const hiddenOutputDir = path.join(outputDir, 'hidden-test');

		const nodes: NodeTypeDescription[] = [
			{
				name: 'n8n-nodes-base.hiddenNode',
				displayName: 'Hidden Node',
				group: ['transform'],
				version: 1,
				properties: [] as NodeProperty[],
				inputs: ['main'],
				outputs: ['main'],
				hidden: true,
			},
		];

		const result = await mod.orchestrateGeneration({ nodes, outputDir: hiddenOutputDir });
		expect(result.nodeCount).toBe(0);
	});

	describe('version in the call of each definition', () => {
		const entry = (version: number | number[], defaultVersion?: number): NodeTypeDescription => ({
			name: 'n8n-nodes-base.nodeB',
			displayName: 'Node B',
			group: ['output'],
			version,
			defaultVersion,
			properties: [] as NodeProperty[],
			inputs: ['main'],
			outputs: ['main'],
		});
		const readNodeFile = (dir: string, file: string) =>
			fs.readFileSync(path.join(dir, 'nodes', 'n8n-nodes-base', 'nodeB', file), 'utf-8');

		it('should name every version but the highest when no description has a default version', async () => {
			const versionOutputDir = path.join(outputDir, 'version-test');

			// The default version comes from all the descriptions of the node together.
			await mod.orchestrateGeneration({
				nodes: [entry([1, 1.1]), entry(2)],
				outputDir: versionOutputDir,
			});

			const usageOf = (file: string) => readNodeFile(versionOutputDir, file).split('\n')[1];
			expect(usageOf('v1.ts')).toBe("// node('nodeB', name, params, { version: 1 })");
			expect(usageOf('v11.ts')).toBe("// node('nodeB', name, params, { version: 1.1 })");
			expect(usageOf('v2.ts')).toBe("// node('nodeB', name, params)");
			expect(readNodeFile(versionOutputDir, 'index.ts')).toContain(' * Default version: 2\n');
		});

		it('should name a later opt-in version and leave out the default version', async () => {
			const versionOutputDir = path.join(outputDir, 'default-version-test');

			await mod.orchestrateGeneration({
				nodes: [entry(1, 1.1), entry([1.1, 2], 1.1)],
				outputDir: versionOutputDir,
			});

			const usageOf = (file: string) => readNodeFile(versionOutputDir, file).split('\n')[1];
			expect(usageOf('v1.ts')).toBe("// node('nodeB', name, params, { version: 1 })");
			expect(usageOf('v11.ts')).toBe("// node('nodeB', name, params)");
			expect(usageOf('v2.ts')).toBe("// node('nodeB', name, params, { version: 2 })");
			expect(readNodeFile(versionOutputDir, 'index.ts')).toContain(' * Default version: 1.1\n');
		});
	});

	it('should generate root index.ts with all node exports', async () => {
		const indexOutputDir = path.join(outputDir, 'index-test');

		const nodes: NodeTypeDescription[] = [
			{
				name: 'n8n-nodes-base.nodeA',
				displayName: 'Node A',
				group: ['transform'],
				version: 1,
				properties: [] as NodeProperty[],
				inputs: ['main'],
				outputs: ['main'],
			},
			{
				name: 'n8n-nodes-base.nodeB',
				displayName: 'Node B',
				group: ['output'],
				version: [1, 2],
				properties: [] as NodeProperty[],
				inputs: ['main'],
				outputs: ['main'],
			},
		];

		await mod.orchestrateGeneration({ nodes, outputDir: indexOutputDir });

		const indexFile = path.join(indexOutputDir, 'index.ts');
		expect(fs.existsSync(indexFile)).toBe(true);

		const content = fs.readFileSync(indexFile, 'utf-8');
		expect(content).toContain('nodeA');
		expect(content).toContain('nodeB');
	});
});
