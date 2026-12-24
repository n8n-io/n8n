import { z } from 'zod';

import { stoppedCountOpenApi, stoppedExecutionFieldDocs } from './stopped-execution-public.openapi';
import { Z } from '../../zod-class';

export const stoppedExecutionPublicSchema = z.object({
	mode: z.string().meta(stoppedExecutionFieldDocs.mode),
	startedAt: z.string().meta(stoppedExecutionFieldDocs.startedAt),
	stoppedAt: z.string().optional().meta(stoppedExecutionFieldDocs.stoppedAt),
	finished: z.boolean().meta(stoppedExecutionFieldDocs.finished),
	status: z.string().meta(stoppedExecutionFieldDocs.status),
});

export class StoppedExecutionPublicDto extends Z.class(stoppedExecutionPublicSchema.shape) {}

export const stoppedExecutionsPublicSchema = z.object({
	stopped: z.number().int().meta(stoppedCountOpenApi),
});

export class StoppedExecutionsPublicDto extends Z.class(stoppedExecutionsPublicSchema.shape) {}
