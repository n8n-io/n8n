import { isChatInstance } from '@n8n/ai-utilities';
import type {
	BrowserScriptAction,
	BrowserScriptHealer,
	BrowserScriptStep,
	BrowserScriptTarget,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { aiExtract, type AiExtractField } from '../shared/ai-extract';
import { connectBrowserCallout, recordBrowserStepsCallout } from '../shared/descriptions';
import { createHealer } from '../shared/healer';
import { firstItemOnly } from '../shared/run-once';

const TARGET_ACTIONS: BrowserScriptAction[] = ['click', 'type', 'select', 'extract', 'exists'];

interface StepOptions {
	expectText?: string;
	expectUrl?: string;
	maxItems?: number;
	ifNotFound?: 'fail' | 'skip';
	waitSeconds?: number;
}

const DEFAULT_MAX_ITEMS = 100;

function describeTarget(target: BrowserScriptTarget | undefined): string {
	if (!target) return 'unknown';
	return target.name ? `${target.role} "${target.name}"` : target.role;
}

export class Browser implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Browser',
		name: 'browser',
		icon: 'fa:globe',
		iconColor: 'blue',
		group: ['transform'],
		version: 1,
		subtitle:
			'={{$parameter["operation"] === "startSession" ? "Start session" : ($parameter["intent"] || $parameter["operation"])}}',
		description:
			'Do a task in your Chrome, one step per node: start a session, open a page, click, type, select, press keys or read text and lists',
		defaults: {
			name: 'Browser',
		},
		// Only Start Session takes the self-healing model. It applies to the steps after it.
		inputs: `={{
			(() => {
				if ($parameter.operation === 'startSession') {
					return [
						{ type: '${NodeConnectionTypes.Main}' },
						{ type: '${NodeConnectionTypes.AiLanguageModel}', displayName: 'Self-Healing Model', maxConnections: 1, required: false },
					];
				}
if ($parameter.operation === 'aiExtract') {
	return [
		{ type: '${NodeConnectionTypes.Main}' },
		{ type: '${NodeConnectionTypes.AiLanguageModel}', displayName: 'Model', maxConnections: 1, required: true },
	];
}
return ['${NodeConnectionTypes.Main}'];
			})()
		}}`,
		outputs: [NodeConnectionTypes.Main],
		properties: [
			connectBrowserCallout,
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				default: 'page',
				// In the order a task uses them. The actions panel shows the groups in this order.
				options: [
					{
						name: 'Session',
						value: 'session',
						description: 'Start the steps, and set self-healing',
					},
					{ name: 'Navigation', value: 'navigation', description: 'Open pages' },
					{ name: 'Page', value: 'page', description: 'Act on elements of the page' },
					{ name: 'Data', value: 'data', description: 'Read from the page' },
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'startSession',
				displayOptions: { show: { resource: ['session'] } },
				options: [
					{
						name: 'Start Session',
						value: 'startSession',
						action: 'Start a browser session',
						description: 'Start the steps that follow. Connect a model here for self-healing.',
					},
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'navigate',
				displayOptions: { show: { resource: ['navigation'] } },
				options: [{ name: 'Navigate', value: 'navigate', action: 'Open a page' }],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'click',
				displayOptions: { show: { resource: ['page'] } },
				options: [
					{ name: 'Click', value: 'click', action: 'Click an element' },
					{ name: 'Press Keys', value: 'press', action: 'Press keys' },
					{ name: 'Select Option', value: 'select', action: 'Select an option' },
					{ name: 'Type', value: 'type', action: 'Type into a field' },
				],
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'extract',
				displayOptions: { show: { resource: ['data'] } },
				options: [
					{
						name: 'Extract',
						value: 'extract',
						action: 'Read text or a list from an element',
					},
					{
						name: 'Element Exists',
						value: 'exists',
						action: 'Check if an element is on the page',
						description:
							'Output true or false for whether the element is on the page. It never fails or heals. Use it with an IF node, for example to detect a sign-in page.',
					},
					{
						name: 'AI Extract',
						value: 'aiExtract',
						action: 'Extract items with a model',
						description:
							'Read the page with one model call, and output items with the fields you ask for. Use it when Extract cannot read the page. It costs one model call on every run.',
					},
				],
			},
			recordBrowserStepsCallout,
			{
				displayName: 'Start URL',
				name: 'startUrl',
				type: 'string',
				default: '',
				placeholder: 'e.g. https://example.com/login',
				description: 'The page to open first. Leave empty to start on the current page.',
				displayOptions: { show: { operation: ['startSession'] } },
			},
			{
				displayName: 'Intent',
				name: 'intent',
				type: 'string',
				default: '',
				placeholder: 'e.g. Save the time entry',
				description:
					'What the step is for. When the page changes, self-healing uses it to find the element again.',
				displayOptions: { hide: { operation: ['startSession'] } },
			},
			{
				displayName: 'URL',
				name: 'url',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. https://example.com',
				displayOptions: { show: { operation: ['navigate'] } },
			},
			{
				displayName: 'Element Role',
				name: 'targetRole',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'e.g. button',
				description: 'The ARIA role of the element, such as button, link, textbox or combobox',
				displayOptions: { show: { operation: TARGET_ACTIONS } },
			},
			{
				displayName: 'Element Role',
				name: 'targetRole',
				type: 'string',
				default: '',
				placeholder: 'e.g. table',
				description:
					'The ARIA role of the element to read, such as table, list or main. Leave empty to read the whole page.',
				displayOptions: { show: { operation: ['aiExtract'] } },
			},
			{
				displayName: 'Element Name',
				name: 'targetName',
				type: 'string',
				default: '',
				placeholder: 'e.g. Save',
				description:
					'The accessible name of the element, usually its label or text. Leave empty when only one element on the page has this role.',
				displayOptions: { show: { operation: [...TARGET_ACTIONS, 'aiExtract'] } },
			},
			{
				displayName: 'Selector',
				name: 'targetSelector',
				type: 'string',
				default: '',
				placeholder: 'e.g. #invoices',
				description:
					'A CSS selector for the element, tried when the role and name find nothing. Use a test ID or an ID that stays the same between visits.',
				displayOptions: { show: { operation: [...TARGET_ACTIONS, 'aiExtract'] } },
			},
			{
				displayName: 'What to Extract',
				name: 'instructions',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				placeholder: 'e.g. The overdue invoices',
				description:
					'Describe the items to extract. Leave empty to get one item for each row or card.',
				displayOptions: { show: { operation: ['aiExtract'] } },
			},
			{
				displayName: 'Fields',
				name: 'fields',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true },
				placeholder: 'Add Field',
				default: { values: [{ name: '', type: 'text', description: '' }] },
				displayOptions: { show: { operation: ['aiExtract'] } },
				options: [
					{
						displayName: 'Field',
						name: 'values',
						values: [
							{ displayName: 'Name', name: 'name', type: 'string', default: '' },
							{
								displayName: 'Type',
								name: 'type',
								type: 'options',
								default: 'text',
								options: [
									{ name: 'Text', value: 'text' },
									{ name: 'Number', value: 'number' },
									{ name: 'True/False', value: 'boolean' },
								],
							},
							{
								displayName: 'Description',
								name: 'description',
								type: 'string',
								default: '',
								description: 'Helps the model find the value, for example the format or the unit',
							},
						],
					},
				],
			},
			{
				displayName: 'Text',
				name: 'text',
				type: 'string',
				default: '',
				description: 'The text to type. It replaces what the field holds.',
				displayOptions: { show: { operation: ['type'] } },
			},
			{
				displayName: 'Option',
				name: 'option',
				type: 'string',
				default: '',
				description: 'The label or value of the option to select',
				displayOptions: { show: { operation: ['select'] } },
			},
			{
				displayName: 'Keys',
				name: 'keys',
				type: 'string',
				default: '',
				placeholder: 'e.g. Enter',
				description: 'A key or a key combination, such as Enter or Control+A',
				displayOptions: { show: { operation: ['press'] } },
			},
			{
				displayName: 'Extract As',
				name: 'extractAs',
				type: 'options',
				default: 'single',
				options: [
					{
						name: 'Single Value',
						value: 'single',
						description: "The element's text, in one field of the input item",
					},
					{
						name: 'List',
						value: 'list',
						description:
							'One item for each row of a table or grid, with fields named from its column headers, or for each list item. Reads the current page only.',
					},
				],
				displayOptions: { show: { operation: ['extract'] } },
			},
			{
				displayName: 'Output Field',
				name: 'outputField',
				type: 'string',
				default: 'text',
				description: 'The field of the output item that gets the text',
				displayOptions: { show: { operation: ['extract'], extractAs: ['single'] } },
			},
			{
				displayName: 'Output Field',
				name: 'outputField',
				type: 'string',
				default: 'exists',
				description: 'The field of the output item that gets true or false',
				displayOptions: { show: { operation: ['exists'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { hide: { operation: ['startSession'] } },
				options: [
					{
						displayName: 'If Element Not Found',
						name: 'ifNotFound',
						type: 'options',
						default: 'fail',
						options: [
							{ name: 'Fail the Step', value: 'fail' },
							{
								name: 'Skip the Step',
								value: 'skip',
								description:
									'Continue without it. Use it for something that shows only sometimes, such as a cookie banner. A skipped step does not call the healing model.',
							},
						],
						displayOptions: { show: { '/operation': ['click', 'type', 'select'] } },
					},
					{
						displayName: 'Wait Up To (Seconds)',
						name: 'waitSeconds',
						type: 'number',
						default: 2,
						typeOptions: { minValue: 0 },
						description: 'How long to wait for the element to show before the answer is false',
						displayOptions: { show: { '/operation': ['exists'] } },
					},
					{
						displayName: 'Max Items',
						name: 'maxItems',
						type: 'number',
						default: DEFAULT_MAX_ITEMS,
						typeOptions: { minValue: 1 },
						description: 'The most items that AI Extract outputs',
						displayOptions: { show: { '/operation': ['aiExtract'] } },
					},
					{
						displayName: 'Expect Text',
						name: 'expectText',
						type: 'string',
						default: '',
						description: 'Text that the page must show after the step',
					},
					{
						displayName: 'Expect URL To Include',
						name: 'expectUrl',
						type: 'string',
						default: '',
						description: 'Text that the page URL must include after the step',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		if (!this.runBrowserScript) {
			throw new NodeOperationError(this.getNode(), 'Browser steps are not available');
		}

		const item = firstItemOnly(this);
		const operation = this.getNodeParameter('operation', 0) as
			| BrowserScriptAction
			| 'startSession'
			| 'aiExtract';
		if (operation === 'startSession') {
			await startSession(this);
			return [[{ json: item.json, pairedItem: { item: 0 } }]];
		}

		const step = readStep(this);

		const result = await this.runBrowserScript([step]);
		const stepResult = result.steps[0];
		if (stepResult?.status === 'skipped') {
			this.addExecutionHints({
				message: `Skipped: ${step.intent || step.action}. The element is not on the page.`,
				type: 'info',
				location: 'outputPane',
			});
			return [[{ json: { ...item.json }, pairedItem: { item: 0 } }]];
		}
		if (result.status === 'failed') {
			if (!this.continueOnFail()) {
				throw new NodeOperationError(this.getNode(), `Step failed: ${step.intent || step.action}`, {
					description: stepResult?.error,
				});
			}
			return [[{ json: { ...item.json, error: stepResult?.error }, pairedItem: { item: 0 } }]];
		}

		if (operation === 'exists') {
			const field = this.getNodeParameter('outputField', 0, 'exists') as string;
			return [
				[
					{
						json: { ...item.json, [field || 'exists']: stepResult?.exists === true },
						pairedItem: { item: 0 },
					},
				],
			];
		}

		if (stepResult?.note) {
			this.addExecutionHints({ message: stepResult.note, type: 'warning', location: 'outputPane' });
		}

		if (stepResult?.status === 'healed' && stepResult.healedTarget) {
			const added = stepResult.addedStepsBefore ?? [];
			const change = `${describeTarget(step.target)} → ${describeTarget(stepResult.healedTarget)}`;
			const message =
				added.length > 0
					? `Healed: added ${added.map((s) => `a click on ${describeTarget(s.target)}`).join(' and ')} before this step; then ${change}. Apply the changes to stop healing it on every run.`
					: `Healed: ${change}. Update the element to stop healing it on every run.`;
			this.addExecutionHints({
				message,
				type: 'warning',
				location: 'outputPane',
				suggestedParameters: {
					targetRole: stepResult.healedTarget.role,
					targetName: stepResult.healedTarget.name,
					targetSelector: stepResult.healedTarget.selector ?? '',
				},
				...(added.length > 0 ? { suggestedNodesBefore: added.map(toClickNodeParameters) } : {}),
			});
		}

		if (operation === 'aiExtract') {
			return await runAiExtract(this, stepResult?.snapshot ?? '');
		}

		if (step.extractAs === 'list') {
			const entries = stepResult?.extractedEntries ?? [];
			if (entries.length === 0) {
				this.addExecutionHints({
					message: 'The element has no rows or list items, so no items were output.',
					type: 'warning',
					location: 'outputPane',
				});
			}
			return [entries.map((entry) => ({ json: { ...entry }, pairedItem: { item: 0 } }))];
		}

		const json: IDataObject = { ...item.json };
		if (step.action === 'extract') {
			const field = this.getNodeParameter('outputField', 0, 'text') as string;
			json[field || 'text'] = stepResult?.extracted ?? '';
		}

		return [[{ json, pairedItem: { item: 0 } }]];
	}
}

/** Registers the session for the steps later in this execution, then opens the start URL. */
async function startSession(ctx: IExecuteFunctions): Promise<void> {
	if (!ctx.startBrowserSession || !ctx.runBrowserScript) {
		throw new NodeOperationError(ctx.getNode(), 'Browser steps are not available');
	}

	const connected: unknown = await ctx.getInputConnectionData(
		NodeConnectionTypes.AiLanguageModel,
		0,
	);
	let heal: BrowserScriptHealer | undefined;
	if (connected !== undefined) {
		if (!isChatInstance(connected)) {
			throw new NodeOperationError(ctx.getNode(), 'Connect a chat model to Self-Healing Model');
		}
		heal = createHealer(connected);
	}
	await ctx.startBrowserSession({ heal });

	const startUrl = ctx.getNodeParameter('startUrl', 0, '') as string;
	if (!startUrl) return;
	const result = await ctx.runBrowserScript([
		{ intent: 'Open the start page', action: 'navigate', value: startUrl },
	]);
	if (result.status === 'failed') {
		throw new NodeOperationError(ctx.getNode(), `Could not open ${startUrl}`, {
			description: result.steps[0]?.error,
		});
	}
}

/** One model call on the page snapshot. Outputs one item for each extracted record. */
async function runAiExtract(
	ctx: IExecuteFunctions,
	snapshot: string,
): Promise<INodeExecutionData[][]> {
	const connected: unknown = await ctx.getInputConnectionData(
		NodeConnectionTypes.AiLanguageModel,
		0,
	);
	if (!isChatInstance(connected)) {
		throw new NodeOperationError(ctx.getNode(), 'Connect a chat model to Model');
	}

	const fields = (
		ctx.getNodeParameter('fields.values', 0, []) as Array<Partial<AiExtractField>>
	).filter((field): field is AiExtractField => Boolean(field.name?.trim()));
	if (fields.length === 0) {
		throw new NodeOperationError(ctx.getNode(), 'Add at least one field to extract');
	}

	const options = ctx.getNodeParameter('options', 0, {}) as StepOptions;
	try {
		const { items, truncated } = await aiExtract(connected, {
			snapshot,
			fields: fields.map((field) => ({ ...field, name: field.name.trim() })),
			instructions: ctx.getNodeParameter('instructions', 0, '') as string,
			maxItems: options.maxItems ?? DEFAULT_MAX_ITEMS,
		});
		if (truncated) {
			ctx.addExecutionHints({
				message:
					'The page is too large for the model, so only the start of it was read. Set an element to read a smaller part of the page.',
				type: 'warning',
				location: 'outputPane',
			});
		}
		if (items.length === 0) {
			ctx.addExecutionHints({
				message: 'The model found no matching items, so no items were output.',
				type: 'warning',
				location: 'outputPane',
			});
		}
		return [items.map((item) => ({ json: item as IDataObject, pairedItem: { item: 0 } }))];
	} catch (error) {
		throw new NodeOperationError(ctx.getNode(), 'AI Extract failed', {
			description: error instanceof Error ? error.message : String(error),
		});
	}
}

/** Builds the step from the node's parameters. Expressions resolve against the first item. */
function readStep(ctx: IExecuteFunctions): BrowserScriptStep {
	const operation = ctx.getNodeParameter('operation', 0) as BrowserScriptAction | 'aiExtract';
	const action: BrowserScriptAction = operation === 'aiExtract' ? 'extract' : operation;
	const step: BrowserScriptStep = {
		intent: ctx.getNodeParameter('intent', 0, '') as string,
		action,
	};

	if (TARGET_ACTIONS.includes(action)) {
		const selector = ctx.getNodeParameter('targetSelector', 0, '') as string;
		const role = ctx.getNodeParameter('targetRole', 0, '') as string;
		// AI Extract reads the whole page when no element is set.
		if (operation !== 'aiExtract' || role || selector) {
			step.target = {
				role,
				name: ctx.getNodeParameter('targetName', 0, '') as string,
				...(selector ? { selector } : {}),
			};
		}
	}

	const valueParameter = valueParameterFor(action);
	if (valueParameter) {
		step.value = ctx.getNodeParameter(valueParameter, 0, '') as string;
	}

	if (operation === 'aiExtract') {
		step.extractAs = 'snapshot';
	} else if (action === 'extract') {
		step.extractAs = ctx.getNodeParameter('extractAs', 0, 'single') === 'list' ? 'list' : 'single';
	}

	const options = ctx.getNodeParameter('options', 0, {}) as StepOptions;
	if (options.ifNotFound === 'skip' && step.target) step.optional = true;
	if (action === 'exists' && typeof options.waitSeconds === 'number') {
		step.waitMs = options.waitSeconds * 1000;
	}
	if (options.expectText || options.expectUrl) {
		step.expect = {
			...(options.expectText ? { textVisible: options.expectText } : {}),
			...(options.expectUrl ? { urlIncludes: options.expectUrl } : {}),
		};
	}

	return step;
}

/** The parameters of a Page → Click node for a step that healing added. */
function toClickNodeParameters(step: BrowserScriptStep): Record<string, string> {
	return {
		resource: 'page',
		operation: 'click',
		intent: step.intent,
		targetRole: step.target?.role ?? '',
		targetName: step.target?.name ?? '',
		targetSelector: step.target?.selector ?? '',
	};
}

/** The parameter that holds the step's value, for the operations that have one. */
function valueParameterFor(action: BrowserScriptAction): string | undefined {
	switch (action) {
		case 'navigate':
			return 'url';
		case 'type':
			return 'text';
		case 'select':
			return 'option';
		case 'press':
			return 'keys';
		default:
			return undefined;
	}
}
