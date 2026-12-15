import '../openapi-extend';
import validator from 'validator';
import { z } from 'zod';

import { executionLimitPolicyIdSchema } from './execution-limit-settings.schema';
import { promotionDirectionSchema } from '../dto/promotions/promotion-environment.dto';

/**
 * Runtime: the id stays a string, because the services these routes call expect a string.
 * Docs: `.openapi({ type })` overrides them, so they show `integer`.
 */
const numericIdParamSchema = (description: string) =>
	z
		.string()
		.regex(/^(?!0+$)\d+$/, 'must be a positive integer')
		.openapi({ type: 'integer', minimum: 1, param: { description } });

const stringIdParamSchema = (description: string) => z.string().openapi({ param: { description } });

const NANOID_REGEX = /^[A-Za-z0-9]{16}$/;

const MAX_V1_EXECUTION_ID = 2 ** 31 - 1;
const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const executionIdParamSchema = numericIdParamSchema('The ID of the execution');

/** Accepts either a bounded v1 integer execution ID or a v2 UUIDv7 execution ID. */
export const executionTagsExecutionIdParamSchema = z
	.string()
	.refine(
		(value) =>
			(/^(?!0+$)\d+$/.test(value) && Number(value) <= MAX_V1_EXECUTION_ID) ||
			UUID_V7_REGEX.test(value),
		{
			message: 'must be a valid positive 32-bit integer or a UUIDv7 execution ID',
		},
	)
	.openapi({ type: 'string', param: { description: 'The ID of the execution' } });

export const workflowIdParamSchema = stringIdParamSchema('The ID of the workflow');
export const agentIdParamSchema = stringIdParamSchema('The ID of the agent.');
export const agentExecutionIdParamSchema = stringIdParamSchema('The ID of the agent execution.');
export const agentVersionIdParamSchema = stringIdParamSchema('The ID of the agent version.');
export const skillIdParamSchema = stringIdParamSchema('The ID of the skill.');
export const workflowVersionIdParamSchema = stringIdParamSchema('The ID of the workflow version');
export const testRunIdParamSchema = stringIdParamSchema('The ID of the test run.');
export const projectIdParamSchema = stringIdParamSchema('The ID of the project');
export const tagIdParamSchema = stringIdParamSchema('The ID of the tag');
export const folderIdParamSchema = stringIdParamSchema('The ID of the folder');
export const userIdParamSchema = stringIdParamSchema('The ID of the user');
export const userIdentifierParamSchema = z
	.string()
	.refine((value) => validator.isUUID(value) || validator.isEmail(value), {
		message: 'must be a valid ID or email',
	})
	.openapi({ param: { description: 'The ID or email of the user' } });
export const userUuidParamSchema = z
	.string()
	.refine((value) => validator.isUUID(value), { message: 'must be a valid ID' })
	.openapi({ param: { description: 'The ID of the user.' } });
export const aiPreferenceIdParamSchema = z
	.string()
	.refine((value) => validator.isUUID(value), { message: 'must be a valid ID' })
	.openapi({ format: 'uuid', param: { description: 'The ID of the AI preference.' } });
export const roleSlugParamSchema = stringIdParamSchema('The slug of the role.');
export const roleMappingRuleIdParamSchema = stringIdParamSchema('The ID of the role mapping rule.');
export const promotionEnvironmentIdParamSchema = z
	.string()
	.refine((value) => validator.isUUID(value), { message: 'must be a valid ID' })
	.openapi({ format: 'uuid', param: { description: 'The ID of the promotion environment.' } });
export const promotionReviewIdParamSchema = z
	.string()
	.refine((value) => validator.isUUID(value), { message: 'must be a valid ID' })
	.openapi({ format: 'uuid', param: { description: 'The ID of the promotion review.' } });
export const promotionProviderIdParamSchema = stringIdParamSchema(
	'The ID of the promotion provider.',
);

export const promotionDirectionParamSchema = z.string().openapi({
	enum: [...promotionDirectionSchema.options],
	param: { description: 'The direction of the promotion: apply or promote.' },
});
export const credentialIdParamSchema = stringIdParamSchema('The ID of the credential');
export const credentialTypeNameParamSchema = stringIdParamSchema(
	'The credential type name that you want to get the schema for',
);
export const communityPackageNameParamSchema = z
	.string()
	.openapi({ param: { description: 'npm package name' } });

export const dataTableIdParamSchema = z
	.string()
	.regex(NANOID_REGEX, 'must match format "nanoid"')
	.openapi({ format: 'nanoid', param: { description: 'The ID of the data table' } });
export const columnIdParamSchema = z
	.string()
	.regex(NANOID_REGEX, 'must match format "nanoid"')
	.openapi({ format: 'nanoid', param: { description: 'The ID of the column' } });
export const variableIdParamSchema = stringIdParamSchema('The ID of the variable');
export const logStreamingDestinationIdParamSchema = stringIdParamSchema(
	'The id of the log streaming destination.',
);
export const nodeTypePolicyIdParamSchema = stringIdParamSchema(
	'The ID of the node type policy document.',
);
export const nodeTypePolicyScopeIdParamSchema = stringIdParamSchema(
	'The ID of the node type policy scope.',
);
export const credentialTypePolicyIdParamSchema = stringIdParamSchema(
	'The ID of the credential type policy document.',
);
export const credentialTypePolicyScopeIdParamSchema = stringIdParamSchema(
	'The ID of the credential type policy scope.',
);
export const executionLimitPolicyIdParamSchema = executionLimitPolicyIdSchema.openapi({
	format: 'uuid',
	param: { description: 'The ID of the execution limit policy.' },
});
export const executionLimitPolicyScopeParamSchema = z
	.enum(['newProjects', 'personalProjects'])
	.openapi({
		param: {
			description:
				'The scope of the policy. `newProjects` holds the policy of new team projects. `personalProjects` holds the policy of all personal projects.',
		},
	});
export type ExecutionLimitPolicyAssignableScope = z.infer<
	typeof executionLimitPolicyScopeParamSchema
>;
