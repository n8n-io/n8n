import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';

import { leadCustomFieldsOnly } from '../../helpers';
import { rawCustomFieldKeysOption } from '../common.description';
import type { ICustomProperties } from '../../transport';
import { pipedriveGetCustomProperties } from '../../transport';

/** "Use Raw Field Keys" for lead create and update. It only changes the output from 2.1 on. */
export const leadRawCustomFieldKeysOption: INodeProperties = {
	...rawCustomFieldKeysOption,
	displayOptions: { show: { '@version': [{ _cnd: { gte: 2.1 } }] } },
};

export interface LeadCustomProperties {
	/** Custom field metadata, or undefined when it is not needed */
	customProperties?: ICustomProperties;
	/** Set when loading failed and the node continues on fail; each item reports it */
	error?: Error;
	/** Whether output custom field keys are resolved to names (version 2.1 and later) */
	resolveOutput: boolean;
}

/**
 * Loads the lead custom field metadata once for all items.
 *
 * Version 2 lead operations did not read the lead fields. They still do not, unless an
 * item sets a custom field. Resolving output keys to names starts with version 2.1, so
 * leads created on version 2 keep the raw Pipedrive keys they returned before.
 * Get and Get Many pass no fields parameter: they only read the lead fields to resolve output.
 */
export async function loadLeadCustomProperties(
	this: IExecuteFunctions,
	fieldsParameter?: 'additionalFields' | 'updateFields',
): Promise<LeadCustomProperties> {
	const resolveOutput = this.getNode().typeVersion >= 2.1;
	const rawKeys = this.getNodeParameter('rawCustomFieldKeys', 0, false) as boolean;
	const parameterName = fieldsParameter;
	const usesCustomFields =
		parameterName !== undefined &&
		this.getInputData().some((_, i) => {
			try {
				const fields = this.getNodeParameter(parameterName, i, {}) as IDataObject | null;
				return fields?.customFields !== undefined;
			} catch {
				// This scan runs before the per-item error handling. An item with a broken
				// parameter reports its error there, so it is skipped here.
				return false;
			}
		});

	if (rawKeys || !(resolveOutput || usesCustomFields)) {
		return { resolveOutput };
	}

	try {
		const customProperties = await pipedriveGetCustomProperties.call(this, 'lead');
		return { customProperties: leadCustomFieldsOnly(customProperties), resolveOutput };
	} catch (error) {
		if (!this.continueOnFail()) throw error;
		return { error: error as Error, resolveOutput };
	}
}
