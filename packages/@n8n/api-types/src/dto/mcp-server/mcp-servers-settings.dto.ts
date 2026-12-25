import { z } from 'zod';

import { Z } from '../../zod-class';

export class McpServersSettingsDto extends Z.class(
	{
		enabled: z.boolean(),
	},
	{ strict: true },
) {}
