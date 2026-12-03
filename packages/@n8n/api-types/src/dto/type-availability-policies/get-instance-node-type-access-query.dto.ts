import { booleanFromString } from '../../schemas/boolean-from-string';
import { Z } from '../../zod-class';

export class GetInstanceNodeTypeAccessQueryDto extends Z.class({
	/** Adds the verified community nodes that are not installed. Only the instance policy table shows them. */
	includeUninstalledCommunityTypes: booleanFromString.optional().default('false'),
}) {}
