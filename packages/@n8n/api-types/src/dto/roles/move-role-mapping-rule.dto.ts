import { z } from 'zod';

import { moveRoleMappingRuleFieldDocs } from './role-mapping-rule-public.openapi';
import { Z } from '../../zod-class';

export class MoveRoleMappingRuleDto extends Z.class({
	targetIndex: z.number().int().min(0).meta(moveRoleMappingRuleFieldDocs.targetIndex),
}) {}
