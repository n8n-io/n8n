import type {
	BrowserScriptAction,
	BrowserScriptStep,
	BrowserScriptTarget,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { isChatInstance } from '@n8n/ai-utilities';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { createHealer } from './healer';

const TARGET_ACTIONS: BrowserScriptAction[] = ['click', 'type', 'select'];
const VALUE_ACTIONS: BrowserScriptAction[] = ['navigate', 'type', 'select', 'press'];

const connectBrowserCallout: INodeProperties = {
	// A callout is a sentence, not a field label
	// eslint-disable-next-line n8n-nodes-base/node-param-display-name-miscased
	displayName:
		'The steps run in your Chrome, through the n8n Browser Use extension. Run this workflow manually.',
	name: 'connectBrowserCallout',
	type: 'callout',
	typeOptions: {
		calloutAction: { type: 'connectBrowser', label: 'Connect browser', icon: 'globe' },
	},
	default: '',
};

interface StepParameters {
	intent?: string;
	action?: BrowserScriptAction;
	targetRole?: string;
	targetName?: string;
	value?: string;
	expectText?: string;
	expectUrl?: string;
}

export function toBrowserScriptStep(parameters: StepParameters): BrowserScriptStep {
	const action = parameters.action ?? 'click';
	const step: BrowserScriptStep = { intent: parameters.intent ?? '', action };

	if (TARGET_ACTIONS.includes(action)) {
		step.target = { role: parameters.targetRole ?? '', name: parameters.targetName ?? '' };
	}
	if (VALUE_ACTIONS.includes(action)) {
		step.value = parameters.value ?? '';
	}
	if (parameters.expectText || parameters.expectUrl) {
		step.expect = {
			...(parameters.expectText ? { textVisible: parameters.expectText } : {}),
			...(parameters.expectUrl ? { urlIncludes: parameters.expectUrl } : {}),
		};
	}

	return step;
}

function describeTarget(target: BrowserScriptTarget | undefined): string {
	return target ? `${target.role} "${target.name}"` : 'unknown';
}

export class BrowserScript implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Browser Script',
		name: 'browserScript',
		icon: 'fa:globe',
		iconColor: 'blue',
		group: ['transform'],
		version: 1,
		description:
			'Repeat recorded steps in your browser. A model fixes a step when the page changes.',
		defaults: {
			name: 'Browser Script',
		},
		inputs: [
			NodeConnectionTypes.Main,
			{
				displayName: 'Model',
				maxConnections: 1,
				type: NodeConnectionTypes.AiLanguageModel,
				required: false,
			},
		],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			connectBrowserCallout,
			{
				displayName: 'Steps',
				name: 'steps',
				type: 'fixedCollection',
				typeOptions: { multipleValues: true, sortable: true },
				placeholder: 'Add Step',
				default: {},
				options: [
					{
						displayName: 'Step',
						name: 'step',
						values: [
							{
								displayName: 'Intent',
								name: 'intent',
								type: 'string',
								default: '',
								placeholder: 'e.g. Save the time entry',
								description: 'What the step is for',
							},
							{
								displayName: 'Action',
								name: 'action',
								type: 'options',
								default: 'click',
								options: [
									{ name: 'Click', value: 'click' },
									{ name: 'Navigate', value: 'navigate' },
									{ name: 'Press Keys', value: 'press' },
									{ name: 'Select Option', value: 'select' },
									{ name: 'Type', value: 'type' },
								],
							},
							{
								displayName: 'Element Role',
								name: 'targetRole',
								type: 'string',
								default: '',
								placeholder: 'e.g. button',
								description: 'The ARIA role of the element, such as button, link or textbox',
								displayOptions: { show: { action: TARGET_ACTIONS } },
							},
							{
								displayName: 'Element Name',
								name: 'targetName',
								type: 'string',
								default: '',
								placeholder: 'e.g. Save',
								description: 'The accessible name of the element, usually its label or text',
								displayOptions: { show: { action: TARGET_ACTIONS } },
							},
							{
								displayName: 'Value',
								name: 'value',
								type: 'string',
								default: '',
								description:
									'The URL to open, the text to type, the option to select or the keys to press',
								displayOptions: { show: { action: VALUE_ACTIONS } },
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
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		if (!this.runBrowserScript) {
			throw new NodeOperationError(this.getNode(), 'Browser scripts are not available');
		}

		// Without a model, a step whose element is not on the page fails.
		const model: unknown = await this.getInputConnectionData(
			NodeConnectionTypes.AiLanguageModel,
			0,
		);
		if (model !== undefined && !isChatInstance(model)) {
			throw new NodeOperationError(this.getNode(), 'Connect a chat model to heal steps');
		}
		const heal = model ? createHealer(model) : undefined;

		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			const parameters = this.getNodeParameter('steps.step', itemIndex, []) as StepParameters[];
			const steps = parameters.map(toBrowserScriptStep);

			const result = await this.runBrowserScript(steps, { heal });
			if (result.status === 'failed' && !this.continueOnFail()) {
				const failed = result.steps.find((step) => step.status === 'failed');
				throw new NodeOperationError(
					this.getNode(),
					`Step ${(failed?.index ?? 0) + 1} failed: ${failed?.intent ?? ''}`,
					{ itemIndex, description: failed?.error },
				);
			}

			const healed = result.steps.filter((step) => step.status === 'healed');
			for (const step of healed) {
				const before = steps[step.index].target;
				this.addExecutionHints({
					message: `Step ${step.index + 1} healed: ${describeTarget(before)} → ${describeTarget(step.healedTarget)}. Update the step to stop healing it on every run.`,
					type: 'warning',
					location: 'outputPane',
				});
			}

			const json: IDataObject = {
				status: result.status,
				healedSteps: healed.length,
				url: result.url,
				steps: result.steps.map((step) => ({
					...step,
					healedTarget: step.healedTarget ? { ...step.healedTarget } : undefined,
				})),
			};
			returnData.push({ json, pairedItem: { item: itemIndex } });
		}

		return [returnData];
	}
}
