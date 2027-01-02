import {
	requestPath,
	type IExecuteFunctions,
	type IExecuteSingleFunctions,
	type ILoadOptionsFunctions,
	type IPollFunctions,
	type RequestPath,
} from 'n8n-workflow';
import { microsoftApiRequest } from '../transport';

/**
 * Microsoft Outlook supports permanent deletions,
 * by skipping `Deleted Items` folder and placing items
 * directly into the `Purges` folder in the user's mailbox.
 */
export async function executeDeletion(
	this: IExecuteFunctions | IExecuteSingleFunctions | ILoadOptionsFunctions | IPollFunctions,
	itemIndex: number,
	resource: RequestPath,
) {
	const options = this.getNodeParameter('options', itemIndex, {}) as {
		permanentDelete?: boolean;
	};
	const isPermanentDelete = options?.permanentDelete ?? false;

	return await microsoftApiRequest.call(
		this,
		isPermanentDelete ? 'POST' : 'DELETE',
		isPermanentDelete ? requestPath`${resource}/permanentDelete` : resource,
		itemIndex,
	);
}
