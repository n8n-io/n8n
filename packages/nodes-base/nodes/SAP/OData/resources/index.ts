import type { INodeProperties } from 'n8n-workflow';

import {
	advancedOptionsParameter,
	authenticationParameter,
	resourceParameter,
	servicePathParameter,
} from './common/parameters';
import { entityOperations } from './entity/operations';
import { entityParameters } from './entity/parameters';
import { functionImportParameters } from './functionImport/parameters';
import { metadataOperations } from './metadata/operations';
import { metadataParameters } from './metadata/parameters';

export {
	advancedOptionsParameter,
	authenticationParameter,
	resourceParameter,
	servicePathParameter,
	entityOperations,
	entityParameters,
	functionImportParameters,
	metadataOperations,
	metadataParameters,
};

/** All properties of the node: credential choice, resource and operation, then the fields per resource */
export const sapODataProperties: INodeProperties[] = [
	authenticationParameter,
	resourceParameter,
	entityOperations,
	metadataOperations,
	servicePathParameter,
	...entityParameters,
	...metadataParameters,
	...functionImportParameters,
	advancedOptionsParameter,
];
