import { z } from 'zod';

import { roleMemberSchema } from './role-member.schema';
import { Z } from '../../zod-class';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export type RoleProjectMember = z.infer<typeof roleMemberSchema>;

export class RoleProjectMembersResponseDto extends Z.class({
	members: z.array(roleMemberSchema).max(ARRAY_MAX_LENGTH),
}) {}

export type RoleProjectMembersResponse = InstanceType<typeof RoleProjectMembersResponseDto>;
