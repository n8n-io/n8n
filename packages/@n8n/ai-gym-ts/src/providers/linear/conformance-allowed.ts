import type { AllowedDifference } from '../../conformance/conformance';

/** Known differences from the golden file of the reference Gym, each with its reason. */
export const LINEAR_ALLOWED: AllowedDifference[] = [
	{
		calls: [
			'GraphQL issueCreate (node)',
			'GraphQL issue (node)',
			'GraphQL issues (node, first 2)',
			'GraphQL issueUpdate (node)',
			'GraphQL issues (literal filter)',
		],
		path: /(\.identifier$|\.issues\.nodes|\.issues\.pageInfo)/,
		reason:
			'Earlier issues: the golden file ran the MCP cases first, and they created issues (two, or five with the seed of the reference Gym). The MCP cases come with the MCP tools, so here the first GraphQL issue is ENG-1 and the lists do not have the others. Every other field matches.',
	},
];
