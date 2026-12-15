import type { ILoadOptions } from 'n8n-workflow';
import { z } from 'zod';

import { BaseDynamicParametersRequestDto } from './base-dynamic-parameters-request.dto';

const loadOptionsSchema: z.ZodType<ILoadOptions> = z.object({
	routing: z
		.object({
			operations: z.any().optional(),
			output: z.any().optional(),
			request: z.any().optional(),
		})
		.optional(),
});

export class OptionsRequestDto extends BaseDynamicParametersRequestDto.extend({
	loadOptions: loadOptionsSchema.optional(),
}) {}
