import { scopeSchema } from '@n8n/permissions';
import { z } from 'zod';

import { roleRequestFieldDocs } from './role-public.openapi';
import { Z } from '../../zod-class';

export class CreateRoleDto extends Z.class({
	displayName: z.string().min(2).max(100).meta(roleRequestFieldDocs.displayName),
	description: z.string().max(500).optional().meta(roleRequestFieldDocs.description),
	roleType: z.enum(['project', 'global']).meta(roleRequestFieldDocs.roleType),
	scopes: z.array(scopeSchema).meta(roleRequestFieldDocs.scopes),
}) {}
