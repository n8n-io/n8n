import '../../openapi-extend';

import { booleanFromString } from '../../schemas/boolean-from-string';
import { Z } from '../../zod-class';

export class GetExecutionQueryDto extends Z.class({
	includeData: booleanFromString
		.optional()
		.default('false')
		.openapi({ description: "Whether to include the execution's detailed data" }),
	ignoreDataSizeLimit: booleanFromString
		.optional()
		.default('false')
		.openapi({
			description:
				'Whether to return the full execution data even if it exceeds the configured size limit ' +
				'(EXECUTIONS_DATA_MAX_DISPLAY_SIZE). Oversized executions are otherwise returned without ' +
				'their data.',
		}),
	redactExecutionData: booleanFromString.optional().openapi({
		description:
			'Whether to redact the execution output data. ' +
			'When `false`, the request asks for unredacted (revealed) data and needs the `execution:reveal` scope. ' +
			'When omitted, the workflow redaction policy applies.',
	}),
}) {}
