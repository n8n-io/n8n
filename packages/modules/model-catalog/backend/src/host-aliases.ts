/** Other IDs that callers use for a catalog host. Model IDs have no aliases. */
const HOST_ALIASES: Readonly<Record<string, string>> = {
	'amazon-bedrock': 'aws-bedrock',
	azure: 'azure-openai',
	'azure-cognitive-services': 'azure-openai',
};

export function catalogHostId(hostId: string): string {
	return Object.hasOwn(HOST_ALIASES, hostId) ? HOST_ALIASES[hostId] : hostId;
}
