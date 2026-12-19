import { READ_ONLY_ANNOTATIONS, type INodeProperties } from 'n8n-workflow';

import * as answerQuestions from './answerQuestions.operation';

export { answerQuestions };

export const description: INodeProperties[] = [
	{
		displayName: 'Operation',
		name: 'operation',
		type: 'options',
		noDataExpression: true,
		options: [
			{
				name: 'Answer Questions',
				value: 'answerQuestions',
				action: 'Answer questions about content',
				description:
					'Answer yes or no, choice and score questions about text, images, audio, video or PDFs with calibrated probabilities',
				annotations: READ_ONLY_ANNOTATIONS,
			},
		],
		default: 'answerQuestions',
		displayOptions: {
			show: {
				resource: ['decision'],
			},
		},
	},
	...answerQuestions.description,
];
