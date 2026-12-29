import { AgentJsonConfigBaseSchema } from '@n8n/api-types';

export const skillIdSchema = AgentJsonConfigBaseSchema.shape.skills.unwrap().element.shape.id;

/** Derived from the package layout or the loose-package import policy. Loose project Skills have no source project ID. */
export type SkillPlacement = { scope: 'project' | 'instance'; sourceProjectId?: string };
