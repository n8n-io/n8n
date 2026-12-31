import { z } from 'zod';

import {
	roleMappingRuleFieldDocs,
	roleMappingRuleUpdateFieldDocs,
} from './role-mapping-rule-public.openapi';
import { Z } from '../../zod-class';

export class UpdateRoleMappingRulePublicDto extends Z.class({
	expression: z.string().min(1).optional().meta(roleMappingRuleFieldDocs.expression),
	role: z.string().min(1).max(128).optional().meta(roleMappingRuleFieldDocs.role),
	projectIds: z.array(z.string()).optional().meta(roleMappingRuleUpdateFieldDocs.projectIds),
}) {}
