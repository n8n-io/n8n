// Credentials with no OneDrive of their own: the node asks which drive to act on ("Access As").
export const DRIVE_TARGET_CREDENTIAL_TYPES = [
	'microsoftEntraServicePrincipalApi',
	'microsoftEntraAgentIdApi',
] as const;

export const MICROSOFT_DRIVE_FILE_URL_REGEX =
	'https:\\/\\/onedrive.live.com(?:\\/.*?(?:\\&|\\?)(?:id=|resid=))(.+?)(?:\\&.*)';

export const MICROSOFT_DRIVE_FOLDER_URL_REGEX =
	'https:\\/\\/onedrive.live.com(?:\\/.*id=)(.+)(?:\\&cid.*)';
