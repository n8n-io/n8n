import type { INode, INodeProperties } from '../src/interfaces';
import { getNodeParametersIssues } from '../src/node-helpers';
import { resetSafeRegexEngine, setSafeRegexEngine } from '../src/safe-regex';

describe('getNodeParametersIssues when a node-description check throws', () => {
	beforeEach(() => {
		const timeout = () => {
			throw new Error('Regular expression execution timed out');
		};
		setSafeRegexEngine({
			exec: timeout,
			test: timeout,
			replace: timeout,
			matchAll: timeout,
			split: timeout,
		});
	});

	afterEach(() => {
		resetSafeRegexEngine();
	});

	const node: INode = {
		id: 'node-1',
		name: 'OpenAI Chat Model',
		type: 'test.openAiChatModel',
		typeVersion: 1,
		position: [0, 0],
		parameters: {
			model: { __rl: true, mode: 'id', value: 'gpt-5.4' },
			options: { reasoningEffort: 'medium' },
		},
	};

	it('names the parameter whose display conditions threw', () => {
		const properties: INodeProperties[] = [
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'id', value: '' },
				modes: [{ displayName: 'ID', name: 'id', type: 'string' }],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				default: {},
				options: [
					{
						displayName: 'Reasoning Effort',
						name: 'reasoningEffort',
						type: 'string',
						default: 'medium',
						displayOptions: {
							show: { '/model': [{ _cnd: { regex: '(^o1([-\\d]+)?$)|(^o[3-9].*)|(^gpt-5.*)' } }] },
						},
					},
				],
			},
		];

		expect(() => getNodeParametersIssues(properties, node, null)).toThrow(
			'Could not evaluate the display conditions of parameter "reasoningEffort" in the node description: Regular expression execution timed out',
		);
	});

	it('names the parameter whose validation rules threw', () => {
		const properties: INodeProperties[] = [
			{
				displayName: 'Model',
				name: 'model',
				type: 'resourceLocator',
				default: { mode: 'id', value: '' },
				modes: [
					{
						displayName: 'ID',
						name: 'id',
						type: 'string',
						validation: [
							{ type: 'regex', properties: { regex: 'gpt-.*', errorMessage: 'Not a model ID' } },
						],
					},
				],
			},
		];

		expect(() => getNodeParametersIssues(properties, node, null)).toThrow(
			expect.objectContaining({
				message:
					'Could not evaluate the validation rules of parameter "model" in the node description: Regular expression execution timed out',
				level: 'error',
				cause: expect.objectContaining({ message: 'Regular expression execution timed out' }),
			}),
		);
	});
});
