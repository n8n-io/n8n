import { isRecord } from '@n8n/utils/is-record';
import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeProperties,
} from 'n8n-workflow';
import { jsonParse, NodeOperationError, requestPath, updateDisplayOptions } from 'n8n-workflow';

import { apiRequest } from '../../transport';
import { modelRLC } from '../descriptions';

const properties: INodeProperties[] = [
	modelRLC('decisionModelSearch'),
	{
		displayName: 'Input Type',
		name: 'inputType',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Text', value: 'text' },
			{ name: 'Binary File(s)', value: 'binary' },
		],
		default: 'text',
		description: 'The format of the content the questions refer to',
	},
	{
		displayName: 'Input',
		name: 'input',
		type: 'string',
		required: true,
		default: '',
		typeOptions: { rows: 3 },
		placeholder: 'e.g. The blue mug I ordered on Monday arrived cracked.',
		description: 'The content the questions refer to',
		displayOptions: { show: { inputType: ['text'] } },
	},
	{
		displayName: 'Input Data Field Name(s)',
		name: 'binaryPropertyName',
		type: 'string',
		required: true,
		default: 'data',
		placeholder: 'e.g. data',
		hint: 'The name of the input field containing the binary file data to be processed',
		description:
			'Name of the binary field(s) which contain the image, audio, video or PDF files, separate multiple field names with commas',
		displayOptions: { show: { inputType: ['binary'] } },
	},
	{
		displayName: 'Text Input',
		name: 'input',
		type: 'string',
		default: '',
		typeOptions: { rows: 2 },
		description: 'Optional text sent after the files, as more context for the questions',
		displayOptions: { show: { inputType: ['binary'] } },
	},
	{
		displayName: 'Define Questions',
		name: 'defineQuestions',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Using Fields Below', value: 'fields' },
			{ name: 'Using JSON', value: 'json' },
		],
		default: 'fields',
	},
	{
		displayName: 'Questions',
		name: 'questions',
		type: 'fixedCollection',
		required: true,
		typeOptions: { multipleValues: true, sortable: true },
		placeholder: 'Add Question',
		default: {},
		description:
			'The questions to answer about the input. The response has one answer per question.',
		displayOptions: { show: { defineQuestions: ['fields'] } },
		options: [
			{
				displayName: 'Question',
				name: 'values',
				values: [
					{
						displayName: 'Name',
						name: 'name',
						type: 'string',
						required: true,
						default: '',
						placeholder: 'e.g. sentiment',
						description:
							'The key of the answer in the response. Use letters, digits, _ and -, and keep each name unique. The model does not see it.',
					},
					{
						displayName: 'Type',
						name: 'type',
						type: 'options',
						options: [
							{
								name: 'Yes or No',
								value: 'noul',
								description: 'Returns the probability of yes, from 0 to 1, in the noul field',
							},
							{
								name: 'Choice',
								value: 'choice',
								description: 'Picks one of the options you define',
							},
							{
								name: 'Score',
								value: 'score',
								description: 'Rates the input on an ordered rubric',
							},
						],
						default: 'noul',
					},
					{
						displayName: 'Instructions',
						name: 'instructions',
						type: 'string',
						required: true,
						default: '',
						typeOptions: { rows: 2 },
						placeholder: 'e.g. Did the item arrive damaged?',
						description: 'The full question to answer',
					},
					{
						displayName: 'Criteria',
						name: 'criteria',
						type: 'json',
						required: true,
						default: '',
						placeholder:
							'e.g. {"billing": "Payment or refund questions", "replacements": "Damaged items"}',
						description:
							'For Choice, a JSON object that maps each option name to a description of when it applies. For Score, a JSON array of level descriptions, ordered from the lowest level to the highest.',
						displayOptions: { show: { type: ['choice', 'score'] } },
					},
				],
			},
		],
	},
	{
		displayName: 'Questions (JSON)',
		name: 'questionsJson',
		type: 'json',
		required: true,
		default: '',
		placeholder:
			'e.g. {"is_damaged": {"type": "noul", "instructions": "Did the item arrive damaged?"}}',
		description:
			'A JSON object that maps each question name to a question with a type, instructions and, for Choice and Score, criteria',
		displayOptions: { show: { defineQuestions: ['json'] } },
	},
];

const displayOptions = {
	show: {
		operation: ['answerQuestions'],
		resource: ['decision'],
	},
};

export const description = updateDisplayOptions(displayOptions, properties);

interface QuestionFields {
	name: string;
	type: 'noul' | 'choice' | 'score';
	instructions: string;
	criteria?: string | IDataObject | string[];
}

interface DecisionsResponse extends IDataObject {
	prompt_feedback?: { block_reason?: string; block_reason_message?: string };
}

const BLOCK_TYPES: Array<[string, string]> = [
	['image/', 'image'],
	['audio/', 'audio'],
	['video/', 'video'],
	['application/pdf', 'document'],
];

function parseJson(value: unknown): IDataObject {
	return typeof value === 'string' ? jsonParse<IDataObject>(value) : (value as IDataObject);
}

function getQuestions(this: IExecuteFunctions, i: number): IDataObject {
	if (this.getNodeParameter('defineQuestions', i) === 'json') {
		const questions = parseJson(this.getNodeParameter('questionsJson', i));
		if (!isRecord(questions)) {
			throw new NodeOperationError(this.getNode(), 'Questions (JSON) must be an object', {
				itemIndex: i,
				description:
					'Map each question name to a question, e.g. {"is_damaged": {"type": "noul", ...}}',
			});
		}
		return questions;
	}

	const fields = this.getNodeParameter('questions.values', i, []) as QuestionFields[];
	const questions: IDataObject = Object.create(null);
	for (const { name, type, instructions, criteria } of fields) {
		if (name in questions) {
			throw new NodeOperationError(this.getNode(), `Question name "${name}" is used twice`, {
				itemIndex: i,
				description: 'The API returns one answer per question name. Rename the duplicate.',
			});
		}
		questions[name] =
			type === 'noul'
				? { type, instructions }
				: { type, instructions, criteria: parseJson(criteria) };
	}
	return questions;
}

async function getInput(this: IExecuteFunctions, i: number): Promise<string | IDataObject[]> {
	const text = this.getNodeParameter('input', i, '') as string;
	if (this.getNodeParameter('inputType', i) === 'text') return text;

	const binaryPropertyNames = (this.getNodeParameter('binaryPropertyName', i, 'data') as string)
		.split(',')
		.map((name) => name.trim())
		.filter((name) => name);

	const blocks: IDataObject[] = [];
	for (const binaryPropertyName of binaryPropertyNames) {
		const { mimeType } = this.helpers.assertBinaryData(i, binaryPropertyName);
		const type = BLOCK_TYPES.find(([prefix]) => mimeType.startsWith(prefix))?.[1];
		if (!type) {
			throw new NodeOperationError(this.getNode(), `Unsupported file type "${mimeType}"`, {
				itemIndex: i,
				description: 'The Decisions API accepts image, audio, video and PDF files',
			});
		}
		const buffer = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
		blocks.push({ type, mime_type: mimeType, data: buffer.toString('base64') });
	}
	if (text) blocks.push({ type: 'text', text });
	return blocks;
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	const model = this.getNodeParameter('modelId', i, '', { extractValue: true }) as string;
	const questions = getQuestions.call(this, i);
	if (Object.keys(questions).length === 0) {
		throw new NodeOperationError(this.getNode(), 'Add at least one question', { itemIndex: i });
	}

	const body = { model, input: await getInput.call(this, i), questions };
	const response = (await apiRequest.call(this, 'POST', requestPath`/v1beta/decisions`, {
		body,
	})) as DecisionsResponse;

	const blockReason = response.prompt_feedback?.block_reason;
	if (blockReason) {
		throw new NodeOperationError(this.getNode(), `The request was blocked: ${blockReason}`, {
			itemIndex: i,
			description: response.prompt_feedback?.block_reason_message,
		});
	}

	return [{ json: response, pairedItem: { item: i } }];
}
