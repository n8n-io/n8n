import { z } from 'zod';

import { roleMappingRuleFieldDocs } from './role-mapping-rule-public.openapi';
import { Z } from '../../zod-class';

export class CreateRoleMappingRuleDto extends Z.class({
	type: z.enum(['instance', 'project']).meta(roleMappingRuleFieldDocs.type),
	expression: z.string().min(1).meta(roleMappingRuleFieldDocs.expression),
	role: z.string().min(1).max(128).meta(roleMappingRuleFieldDocs.role),
	projectIds: z.array(z.string()).optional().meta(roleMappingRuleFieldDocs.projectIds),
	order: z.number().int().min(0).optional().meta(roleMappingRuleFieldDocs.order),
}) {}
