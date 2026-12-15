import { z } from 'zod';

import { roleMemberSchema } from './role-member.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export type RoleMember = z.infer<typeof roleMemberSchema>;
export class RoleMembersResponseDto extends Z.class({
	members: z.array(roleMemberSchema).max(ARRAY_MAX_LENGTH),
	total: z.number(),
}) {}
export type RoleMembersResponse = InstanceType<typeof RoleMembersResponseDto>;
