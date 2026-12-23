import { AgentJsonConfigBaseSchema } from '@n8n/api-types';

export const skillIdSchema = AgentJsonConfigBaseSchema.shape.skills.unwrap().element.shape.id;
