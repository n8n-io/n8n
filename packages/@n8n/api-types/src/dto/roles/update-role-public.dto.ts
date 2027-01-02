import { scopeSchema } from '@n8n/permissions';
import { z } from 'zod';

import { roleUpdateFieldDocs } from './role-public.openapi';
import { Z } from '../../zod-class';

export class UpdateRolePublicDto extends Z.class({
	displayName: z.string().min(2).max(100).meta(roleUpdateFieldDocs.displayName),
	description: z.string().max(500).nullable().meta(roleUpdateFieldDocs.description),
	scopes: z.array(scopeSchema).meta(roleUpdateFieldDocs.scopes),
}) {}
