import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import type { Binding } from '../../helpers/BoundOperations';
import {
	boundOperationsFor,
	functionCallArguments,
	resolveBoundOperation,
} from '../../helpers/BoundOperations';
import { resolveServicePath } from '../../helpers/ServicePathResolver';
import {
	getEntitySet,
	getEntityKey,
	declaredKeyTypes,
	validateAndFormatKey,
	validateAndParseJson,
	buildResourcePath,
} from '../../helpers/StrategyHelpers';
import { callResultItems, ifMatchHeader, metadataDocument, sapWrite } from '../helpers';

/**
 * Call a bound V4 action or function on one entity or on the entity
 * set. $metadata is required: it names the overload, the parameter types
 * and the return type, and confirms the service is V4.
 */
export async function executeBoundOperation(
	context: IExecuteFunctions,
	itemIndex: number,
	binding: Binding,
): Promise<INodeExecutionData[]> {
	const node = context.getNode();
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const entitySet = await getEntitySet(context, itemIndex);
	const operationRef = String(
		context.getNodeParameter('boundOperation', itemIndex, '', { extractValue: true }) ?? '',
	);
	if (!operationRef.trim()) throw new NodeOperationError(node, 'Select a bound action or function');
	const parameters = validateAndParseJson(
		context.getNodeParameter('operationParameters', itemIndex, '{}') as string,
		'Parameters',
		node,
	);

	// An answer of SAP, such as 401 or 403, keeps its status and SAP error code
	const document = await metadataDocument(context, itemIndex);
	if (document.lists.odataVersion !== 'v4') {
		throw new NodeOperationError(node, 'Bound actions and functions exist in OData V4 only', {
			description: 'Use the Function Import resource for OData V2 services',
		});
	}
	const candidates = boundOperationsFor(
		document.schema,
		document.lists.boundOperations,
		entitySet,
		binding,
	);
	const operation = resolveBoundOperation(
		candidates,
		operationRef,
		parameters,
		entitySet,
		binding,
		node,
	);
	// The kind is known only now: an action writes, so its entity set URL gets the write checks
	if (operation.kind === 'Action') await getEntitySet(context, itemIndex, true);

	let resource = buildResourcePath(entitySet);
	if (binding === 'entity') {
		// An action writes, a function reads
		const entityKey = await getEntityKey(
			context,
			itemIndex,
			entitySet,
			operation.kind === 'Action',
		);
		const keyTypes = await declaredKeyTypes(context, itemIndex, entitySet, entityKey);
		resource = buildResourcePath(entitySet, validateAndFormatKey(entityKey, node, 'v4', keyTypes));
	}
	resource += `/${operation.qualifiedName}`;

	let method: 'GET' | 'POST';
	let body: IDataObject = {};
	const requestOptions: IDataObject = {};
	if (operation.kind === 'Function') {
		method = 'GET';
		resource += functionCallArguments(operation, parameters, node);
	} else {
		method = 'POST';
		body = parameters;
		// The ETag option, else the ETag of the input item; never an implicit If-Match: *
		if (binding === 'entity') {
			Object.assign(requestOptions, ifMatchHeader(context, itemIndex));
		}
	}

	// Without a declared return type an action answers 204; the transport
	// hands that over as an empty body
	return await callResultItems(
		context,
		itemIndex,
		await sapWrite(context, itemIndex, {
			method,
			resource,
			body,
			options: requestOptions,
			servicePath,
			isCall: true,
		}),
		{ returnTypeRef: operation.returnType },
		!operation.returnType,
	);
}
