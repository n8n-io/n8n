import { isRecord } from '@n8n/utils/is-record';
import {
	NodeApiError,
	type IExecuteSingleFunctions,
	type IN8nHttpFullResponse,
	type INodeExecutionData,
} from 'n8n-workflow';

export async function throwPullError(
	this: IExecuteSingleFunctions,
	items: INodeExecutionData[],
	{ statusCode, body }: IN8nHttpFullResponse,
): Promise<INodeExecutionData[]> {
	if (this.getNodeParameter('operation') !== 'pullSourceControl') {
		return items;
	}

	if (statusCode === 400 && typeof body === 'string' && body !== '') {
		throw new NodeApiError(this.getNode(), {}, { httpCode: String(statusCode), message: body });
	}

	if (statusCode !== 409 || !Array.isArray(body)) {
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
