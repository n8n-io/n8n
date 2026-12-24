import type { z } from 'zod/v3';

export type OpenAICompatibleCredential = { apiKey: string; url: string };

export type ZodObjectAny = z.ZodObject<any, any, any, any>;
