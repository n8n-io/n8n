import { isRecord } from '@n8n/utils/is-record';
import {
	NodeApiError,
	type IExecuteSingleFunctions,
	type IN8nHttpFullResponse,
	type INodeExecutionData,
} from 'n8n-workflow';

export async function throwPullConflictError(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	{ statusCode, body }: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	if (
		statusCode !== 409 ||
		!Array.isArray(body) ||
		this.getNodeParameter('operation') !== 'pullSourceControl'
	) {
		return items;
	}

	const names = body.flatMap((file) =>
		isRecord(file) && (file.conflict === true || file.status === 'modified')
			? [String(file.name)]
			: [],
	);

	throw new NodeApiError(
		this.getNode(),
		{},
		{
			httpCode: String(statusCode),
			message: 'The pull would overwrite local changes',
			description: `Affected files: ${names.join(', ')}. To discard the local changes, add the Force option and turn it on.`,
		},
	);
}
