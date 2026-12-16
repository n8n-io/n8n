import { assignableGlobalRoleSchema } from '@n8n/permissions';
import { z } from 'zod';
import type { DtoParseParams } from '../../zod-class';

export const invitedUserSchema = z.object({
	email: z.email(),
	role: assignableGlobalRoleSchema.prefault('global:member'),
});

const invitationsSchema = z.array(invitedUserSchema);

export class InviteUsersRequestDto extends Array<z.infer<typeof invitedUserSchema>> {
	static safeParse(data: unknown, params?: DtoParseParams) {
		return invitationsSchema.safeParse(data, params);
	}
}
