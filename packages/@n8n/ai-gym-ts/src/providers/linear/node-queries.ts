/**
 * The GraphQL documents of the n8n Linear node (`packages/nodes-base/nodes/Linear/Queries.ts`), as
 * data. The conformance cases send them as the node does. A test in `packages/cli` checks that each
 * document still matches the node, white space aside.
 */
export const LINEAR_NODE_QUERIES = {
	getUsers: `query Users ($first: Int, $after: String){
			users (first: $first, after: $after){
				nodes {
					id
					name
				},
				pageInfo {
					hasNextPage
					endCursor
			}
		}}`,
	getTeams: `query Teams ($first: Int, $after: String){
				teams (first: $first, after: $after){
					nodes {
						id
						name
					}
					pageInfo {
						hasNextPage
						endCursor
					}
			}}`,
	getStates: `query States ($first: Int, $after: String, $filter: WorkflowStateFilter){
				workflowStates (first: $first, after: $after, filter: $filter){
					nodes {
						id
						name
					},
					pageInfo {
						hasNextPage
						endCursor
				}
			}}`,
	createIssue: `mutation IssueCreate (
			$title: String!,
			$teamId: String!,
			$description: String,
			$assigneeId: String,
			$priorityId: Int,
			$stateId: String){
			issueCreate(
				input: {
					title: $title
					description: $description
					teamId: $teamId
					assigneeId: $assigneeId
					priority: $priorityId
					stateId: $stateId
				}
			) {
				success
					issue {
						id,
						identifier,
						title,
						priority
						archivedAt
						assignee {
							id
							displayName
							email
						}
						state {
							id
							name
						}
						createdAt
						creator {
							id
							displayName
							email
						}
						team {
							id
							name
						}
						description
						dueDate
						cycle {
							id
							name
						}
					}
				}
			}`,
	deleteIssue: `mutation IssueDelete ($issueId: String!) {
					issueDelete(id: $issueId) {
						success
					}
				}`,
	getIssue: `query Issue($issueId: String!) {
			issue(id: $issueId) {
				id,
				identifier,
				title,
				priority,
				archivedAt,
				assignee {
					id,
					displayName,
					email
				}
				state {
					id
					name
				}
				createdAt
				creator {
					id
					displayName
					email
				}
				team {
					id
					name
				}
				description
				dueDate
				cycle {
					id
					name
				}
			}
		}`,
	getIssueTeam: `query Issue($issueId: String!) {
			issue(id: $issueId) {
				team {
					id
				}
			}
		}`,
	getIssues: `query Issue ($first: Int, $after: String){
					issues (first: $first, after: $after){
						nodes {
						id,
						identifier,
						title,
						priority
						archivedAt
						assignee {
							id
							displayName
							email
						}
						state {
							id
							name
						}
						createdAt
						creator {
							id
							displayName
							email
						}
						team {
							id
							name
						}
						description
						dueDate
						cycle {
							id
							name
						}
					}
					pageInfo {
						hasNextPage
						endCursor
					}
				}
			}`,
	updateIssue: `mutation IssueUpdate (
		$issueId: String!,
		$title: String,
		$teamId: String,
		$description: String,
		$assigneeId: String,
		$priorityId: Int,
		$stateId: String){
		issueUpdate(
			id: $issueId,
			input: {
				title: $title
				description: $description
				teamId: $teamId
				assigneeId: $assigneeId
				priority: $priorityId
				stateId: $stateId
			}
		) {
			success
				issue {
					id,
					identifier,
					title,
					priority
					archivedAt
					assignee {
						id
						displayName
						email
					}
					state {
						id
						name
					}
					createdAt
					creator {
						id
						displayName
						email
					}
					team {
						id
						name
					}
					description
					dueDate
					cycle {
						id
						name
					}
				}
			}
		}`,
	addComment: `mutation CommentCreate ($issueId: String!, $body: String!, $parentId: String) {
			commentCreate(input: {issueId: $issueId, body: $body, parentId: $parentId}) {
				success
				comment {
					id
				}
			}
		}`,
	addIssueLink: `mutation AttachmentLinkURL($url: String!, $issueId: String!) {
			attachmentLinkURL(url: $url, issueId: $issueId) {
				success
			}
		}`,
} as const;
