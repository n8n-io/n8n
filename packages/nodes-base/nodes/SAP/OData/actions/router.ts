import type { IDataObject, IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { toSafeErrorPayload } from '../helpers/HttpStatus';
import { sanitizeErrorMessage } from '../helpers/SecurityUtils';
import * as entity from './entity/Entity.resource';
import * as functionImport from './functionImport/FunctionImport.resource';
import { clearConnectionCaches, errorViewDescription, toErrorItem } from './helpers';
import * as metadata from './metadata/Metadata.resource';

type OperationModule = {
	execute: (this: IExecuteFunctions, i: number) => Promise<INodeExecutionData[]>;
};
type ResourceModule = Record<string, OperationModule>;

const resources: Record<string, ResourceModule> = { entity, functionImport, metadata };

/**
 * n8n adds a "Custom API Call" option to the resource and operation of every
 * node whose credential has `authenticate` or extends an OAuth base type,
 * which both SAP credentials do. This node cannot route it.
 */
const CUSTOM_API_CALL = '__CUSTOM_API_CALL__';

export async function router(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
	const items = this.getInputData();
	const returnData: INodeExecutionData[] = [];
	const resource = this.getNodeParameter('resource', 0) as string;

	if (
		resource === CUSTOM_API_CALL ||
		(this.getNodeParameter('operation', 0, '') as string) === CUSTOM_API_CALL
	) {
		const message = 'Custom API Call is not supported by this node';
		// A throw before the item loop would make n8n pass the input through
		// unchanged under Continue; return one error item per input instead
		if (this.continueOnFail()) {
			return [items.map((_, i) => toErrorItem(this, i, message, `Item ${i}: customApiCall`))];
		}
		throw new NodeOperationError(this.getNode(), message, {
			description:
				'Use the dedicated Entity or Function Import operations, or the HTTP Request node with your SAP OData credential for arbitrary calls.',
		});
	}

	const advancedOptions = this.getNodeParameter('advancedOptions', 0, {}) as IDataObject;
	if (advancedOptions.clearCache === true) {
		await clearConnectionCaches(this, items.length);
	}

	for (let i = 0; i < items.length; i++) {
		try {
			const operation = this.getNodeParameter('operation', i) as string;
			const operationModule = resources[resource]?.[operation];
			if (!operationModule) {
				throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`);
			}
			const result = await operationModule.execute.call(this, i);
			// A loop, not push(...result): the spread passes every row as an
			// argument, and Return All on a large entity set exceeds the call
			// stack at about 125,000 rows
			for (const entry of result) returnData.push(entry);
		} catch (error) {
			const rawErrorMessage = error instanceof Error ? error.message : String(error);
			const errorMessage = sanitizeErrorMessage(rawErrorMessage);
			const operation = this.getNodeParameter('operation', i, 'unknown') as string;
			const contextMessage = `Item ${i}: ${resource}/${operation}`;

			if (this.continueOnFail()) {
				const httpStatusCode = (error as Record<string, unknown>)?.httpStatusCode || null;
				const sapErrorCode = (error as Record<string, unknown>)?.sapErrorCode || null;
				const sapMessages = (error as Record<string, unknown>)?.sapMessages;

				returnData.push(
					toErrorItem(
						this,
						i,
						errorMessage,
						contextMessage,
						httpStatusCode,
						sapErrorCode,
						sapMessages,
					),
				);
				continue;
			}

			// Input problems stay NodeOperationError; everything the SAP request
			// answered or failed with is a NodeApiError
			if (error instanceof NodeOperationError) {
				throw new NodeOperationError(this.getNode(), `${contextMessage} - ${errorMessage}`, {
					description: errorViewDescription(error, errorMessage),
					itemIndex: i,
				});
			}
			// The message is passed explicitly: n8n would otherwise replace it
			// with its generic HTTP status title when the error carries httpCode
			throw new NodeApiError(
				this.getNode(),
				{
					...toSafeErrorPayload(error),
					message: `${contextMessage} - ${errorMessage}`,
					description: errorViewDescription(error, errorMessage),
				},
				{
					message: `${contextMessage} - ${errorMessage}`,
					itemIndex: i,
				},
			);
		}
	}

	return [returnData];
}
