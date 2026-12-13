import type { IExecuteFunctions, ILoadOptionsFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

type IContextType = IExecuteFunctions | ILoadOptionsFunctions;

/** The Gateway root: lists services, is no service itself */
const DEFAULT_SERVICE_ROOT = '/sap/opu/odata/sap/';

/** The default root, with or without trailing slashes */
function isDefaultServiceRoot(servicePath: string): boolean {
	return servicePath.replace(/\/+$/, '') === '/sap/opu/odata/sap';
}

/**
 * Query, fragment and whitespace syntax never belongs to a service path:
 * query options go into the node options, the client into the credential
 */
function assertPlainServicePath(context: IContextType, servicePath: string, itemIndex: number) {
	if (/[?&#\s]/.test(servicePath)) {
		throw new NodeOperationError(
			context.getNode(),
			'Service path must not contain ?, &, # or whitespace',
			{
				description: `Enter the path of the service only, for example /sap/opu/odata/sap/API_BUSINESS_PARTNER/. Given: ${servicePath}`,
				itemIndex,
			},
		);
	}
}

/**
 * Resource Locator value structure for servicePath
 */
interface IResourceLocatorValue {
	mode: string;
	value: string;
	__rl?: boolean;
}

/**
 * Centralized service path resolver
 * Supports both resourceLocator format and legacy string format
 *
 * @param context - n8n execution context
 * @param customServicePath - Optional custom service path to use instead of node parameters
 * @param itemIndex - Item index for multi-item executions (default: 0)
 * @returns Resolved service path with trailing slash removed
 */
export function resolveServicePath(
	context: IContextType,
	customServicePath?: string,
	itemIndex = 0,
): string {
	// An explicit path wins, including the service root ('/' → '') and the
	// empty path; it gets the same syntax check as a path from the node
	if (customServicePath !== undefined) {
		assertPlainServicePath(context, customServicePath, itemIndex);
		return customServicePath.replace(/\/$/, '');
	}

	// Default service path
	let servicePath = DEFAULT_SERVICE_ROOT;

	try {
		// Both context types have getNodeParameter. The editor pickers read
		// the path themselves and pass it in, so they return above.
		const servicePathParam = context.getNodeParameter('servicePath', itemIndex, null) as
			| string
			| IResourceLocatorValue
			| null;

		if (servicePathParam !== null) {
			// Handle resourceLocator format: { mode: 'list'|'path'|'url', value: '/sap/...' }
			if (typeof servicePathParam === 'object' && servicePathParam !== null) {
				servicePath = servicePathParam.value || '';
			} else {
				// Direct string value (for backwards compatibility)
				servicePath = servicePathParam as string;
			}
		}

		// Validate that a service was actually selected
		if (!servicePath || isDefaultServiceRoot(servicePath)) {
			throw new NodeOperationError(
				context.getNode(),
				'No service selected. Please select a service from the list or enter a path manually.',
				{
					description:
						'Select a service from the dropdown (From List mode) or enter the service path manually (By Path mode). Example: /sap/opu/odata/sap/API_BUSINESS_PARTNER/',
					itemIndex,
				},
			);
		}
	} catch (error) {
		// Re-throw NodeOperationError from validation above
		if (error instanceof NodeOperationError) {
			throw error;
		}
		// If parameter doesn't exist (e.g., old workflows), fallback to default.
		// n8n reports a missing parameter as 'Could not get parameter "…"'
		if (
			error instanceof Error &&
			(error.message.includes('Could not get parameter') || error.message.includes('not found'))
		) {
			servicePath = DEFAULT_SERVICE_ROOT;
		} else {
			throw error;
		}
	}

	assertPlainServicePath(context, servicePath, itemIndex);

	// Remove trailing slash for consistency
	return servicePath.replace(/\/$/, '');
}
