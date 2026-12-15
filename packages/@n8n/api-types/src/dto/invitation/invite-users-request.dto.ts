import { assignableGlobalRoleSchema } from '@n8n/permissions';
import { z } from 'zod';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

export const invitedUserSchema = z.object({
	email: z.email(),
	role: assignableGlobalRoleSchema.prefault('global:member'),
});

const invitationsSchema = z.array(invitedUserSchema).max(ARRAY_MAX_LENGTH);

export class InviteUsersRequestDto extends Array<z.infer<typeof invitedUserSchema>> {
	static safeParse(data: unknown) {
		return invitationsSchema.safeParse(data);
	}
}
