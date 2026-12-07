import type { IExecuteFunctions, INodeExecutionData, IDataObject } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import {
	GUID_REGEX,
	isUnquotedKeyLiteral,
	validateFunctionName,
	validateParameterName,
} from '../../helpers/SecurityUtils';
import { formatFunctionLiteral } from '../../helpers/BoundOperations';
import { hasFormatter } from '../../helpers/ODataValueFormatter';
import type { IODataCallable, IOperationParameter } from '../../helpers/QueryBuilder';

import { resolveServicePath } from '../../helpers/ServicePathResolver';
import { validateAndParseJson } from '../../helpers/StrategyHelpers';
import {
	callResultItems,
	etagOption,
	formatSapODataValue,
	metadataDocument,
	sapWrite,
	toUrlLiteral,
	validateEtagHeader,
} from '../helpers';

/**
 * The function import, function or action of that name from the
 * connection's $metadata. Its type, its HTTP method and its parameter
 * types come from there, so the call needs the document. A name without
 * type, or with the FunctionImport prefix of an older selection, is found
 * by its public import name.
 */
async function findCallable(
	context: IExecuteFunctions,
	itemIndex: number,
	name: string,
	type: string,
): Promise<IODataCallable> {
	const node = context.getNode();
	// An answer of SAP, such as 401 or 403, keeps its status and SAP error code
	const {
		lists: { callables },
	} = await metadataDocument(context, itemIndex);
	const typed = type === 'Function' || type === 'Action';
	const callable = callables.find(
		(entry) => entry.name === name && (!typed || entry.type === type),
	);
	if (!callable) {
		throw new NodeOperationError(node, `Function import "${name}" was not found in $metadata`, {
			description: 'Select it from the list, or enter Function::Name or Action::Name',
			itemIndex,
		});
	}
	return callable;
}

/**
 * URL literal of one parameter: by its declared type when $metadata names
 * one (V4 literals as for bound functions, V2 literals with their type
 * prefixes), else by the shape of the value. A literal without quotes
 * must be null, a number, a date, a time, a boolean or a GUID.
 */
function parameterLiteral(
	context: IExecuteFunctions,
	name: string,
	parameter: IOperationParameter | undefined,
	value: unknown,
	odataVersion: 'v2' | 'v4',
): string {
	if (parameter && odataVersion === 'v4') {
		return formatFunctionLiteral(parameter, value, context.getNode());
	}
	const hint = parameter && hasFormatter(parameter.type) ? parameter.type : undefined;
	const doesNotFit = () =>
		new NodeOperationError(
			context.getNode(),
			`Parameter ${name} has a value that does not fit its type${hint ? ` ${hint}` : ''}`,
			{
				description:
					'Enter a number, a date, a time, true, false or null for this parameter, or a text value for a text parameter',
			},
		);
	// As for V4: an array or an object has no literal and would go out as
	// made-up text such as '1,2' or '[object Object]'
	if (
		value !== null &&
		typeof value !== 'string' &&
		typeof value !== 'number' &&
		typeof value !== 'boolean'
	) {
		throw doesNotFit();
	}
	const literal = formatSapODataValue(value, hint, context.getNode(), odataVersion);
	const isQuoted = /^[A-Za-z]*'[\s\S]*'$/.test(literal);
	if (
		!isQuoted &&
		literal !== 'null' &&
		!isUnquotedKeyLiteral(literal) &&
		!GUID_REGEX.test(literal)
	) {
		throw doesNotFit();
	}
	return toUrlLiteral(literal);
}

async function executeFunctionImport(
	context: IExecuteFunctions,
	itemIndex: number,
): Promise<INodeExecutionData[]> {
	// Service path of this item: expressions may differ per item
	const servicePath = resolveServicePath(context, undefined, itemIndex);
	const rawValue = context.getNodeParameter('functionName', itemIndex, '', {
		extractValue: true,
	}) as string;

	// Extract type prefix if present (e.g. "Action::Release" -> type=Action, name=Release)
	let callableType = '';
	let functionName: string;
	if (rawValue.includes('::')) {
		const parts = rawValue.split('::');
		callableType = parts[0];
		functionName = parts.slice(1).join('::');
	} else {
		functionName = rawValue;
	}

	functionName = validateFunctionName(functionName, context.getNode());
	const parametersString = context.getNodeParameter('functionParameters', itemIndex) as string;
	const parameters = validateAndParseJson(parametersString, 'Parameters', context.getNode());

	const callable = await findCallable(context, itemIndex, functionName, callableType);
	// A V2 function import declares its method (POST when it declares none);
	// a V4 function is a GET and a V4 action a POST
	const isV2 = callable.type === 'FunctionImport';
	const httpMethod =
		callable.type === 'Function'
			? 'GET'
			: callable.type === 'Action'
				? 'POST'
				: (callable.httpMethod ?? 'POST');

	let url: string;
	let body: IDataObject = {};

	// V2 function imports: parameters in the query string, also for POST
	// V4 functions: parameters in parentheses
	// V4 actions: parameters in the request body
	const useUrlParams = callable.type !== 'Action';

	if (useUrlParams) {
		const declared = new Map(
			(callable.parameters ?? []).map((parameter) => [parameter.name, parameter]),
		);
		const paramParts: string[] = [];
		for (const [key, value] of Object.entries(parameters)) {
			const name = validateParameterName(key, context.getNode());
			paramParts.push(
				`${name}=${parameterLiteral(context, name, declared.get(name), value, isV2 ? 'v2' : 'v4')}`,
			);
		}

		if (isV2) {
			url = paramParts.length > 0 ? `/${functionName}?${paramParts.join('&')}` : `/${functionName}`;
		} else {
			url =
				paramParts.length > 0 ? `/${functionName}(${paramParts.join(',')})` : `/${functionName}()`;
		}
	} else {
		url = `/${functionName}`;
		body = parameters;
	}

	// Parameters in the URL: the POST carries no body
	const requestOptions: IDataObject =
		useUrlParams && httpMethod === 'POST' ? { emptyBody: 'omit' } : {};
	// Only an ETag the user gave, only on POST; never an implicit If-Match: *
	// (SAP actions with ETag handling answer 428 without it). Validated
	// before the request so a bad value is not reported as a failed call.
	const functionEtag = etagOption(context, itemIndex);
	if (httpMethod === 'POST' && functionEtag) {
		requestOptions.headers = {
			'If-Match': validateEtagHeader(functionEtag, context.getNode(), 'ETag'),
		};
	}

	// An action answered with 204 or an empty object carries no result
	return await callResultItems(
		context,
		itemIndex,
		await sapWrite(context, itemIndex, {
			method: httpMethod,
			resource: url,
			body,
			options: requestOptions,
			servicePath,
			isCall: true,
		}),
		{ functionName },
		httpMethod === 'POST',
	);
}

export async function execute(this: IExecuteFunctions, i: number): Promise<INodeExecutionData[]> {
	return await executeFunctionImport(this, i);
}
