import type { ICredentialType, INodeProperties } from 'n8n-workflow';
import { DOMAIN_RESTRICTION_FIELDS } from 'n8n-workflow';

export class GitPassword implements ICredentialType {
	name = 'gitPassword';

	displayName = 'Git';

	documentationUrl = 'git';

	properties: INodeProperties[] = [
		{
			displayName: 'Username',
			name: 'username',
			type: 'string',
			default: '',
			description: 'The username to authenticate with',
		},
		{
			displayName: 'Password',
			name: 'password',
			type: 'string',
			typeOptions: {
				password: true,
			},
			default: '',
			description: 'The password to use in combination with the user',
		},
		// The credential has no `authenticate` block, so the fields are not added automatically
		...DOMAIN_RESTRICTION_FIELDS,
	];
}
