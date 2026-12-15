import type { ApiKeyScope } from '@n8n/permissions';
import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from './array-limits';

export const scopesSchema = z
	.array(
		z
			.string()
			.regex(
				/^[a-zA-Z]+:[a-zA-Z]+$/,
				"Each scope must follow the format '{resource}:{scope}' with only letters (e.g., 'workflow:create')",
			),
	)
	.max(ARRAY_MAX_LENGTH)
	.min(1)
	.transform((scopes) => {
		return scopes as ApiKeyScope[];
	});
