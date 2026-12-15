import { z } from 'zod';

import { Z } from '../../zod-class';

export class ChangeUserLocalePublicDto extends Z.class(
	{
		locale: z.string().min(1).nullable(),
	},
	{ strict: true },
) {}
