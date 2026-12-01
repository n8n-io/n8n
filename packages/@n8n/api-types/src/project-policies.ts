import type { ProjectIcon } from './schemas/project.schema';

/**
 * Counts of the types, not rules, that the project policy itself restricts or opts in to. One rule
 * can match many types, for example a package selector.
 */
export type ProjectPolicyRuleCounts = {
	/** Types that the instance policy allows and the project policy blocks. */
	restricted: number;
	/** Types that the instance policy leaves to projects and the project policy allows. */
	optedIn: number;
};

/** Counts of the types a project can use after its policy composes with the instance policy. */
export type ProjectPolicyEffectiveCounts = {
	allowed: number;
	restricted: number;
};

export type ProjectPolicyKindSummary = ProjectPolicyRuleCounts & {
	effective: ProjectPolicyEffectiveCounts;
	/**
	 * Version of the project policy of this kind. `0` when the project has none. `DELETE
	 * /project-policies/:projectId` needs it as the expected version.
	 */
	version: number;
};

/** The policy state of one team project, for node types and credential types together. */
export type ProjectPolicySummary = {
	projectId: string;
	name: string;
	icon: ProjectIcon | null;
	memberCount: number;
	/** `true` when the project has its own policy for at least one kind. */
	hasPolicy: boolean;
	/** The last change to the project policy of either kind. `null` when `hasPolicy` is `false`. */
	updatedAt: string | null;
	node: ProjectPolicyKindSummary;
	credential: ProjectPolicyKindSummary;
};

/** Response of `GET /project-policies`: one entry for each team project, none for personal ones. */
export type ProjectPoliciesResponse = {
	projects: ProjectPolicySummary[];
	/** What a project without its own policy can use, which is what the instance policy gives. */
	instance: {
		node: ProjectPolicyEffectiveCounts;
		credential: ProjectPolicyEffectiveCounts;
	};
};

/** A team project as the per-type project lists show it. */
export type PolicyProject = Pick<ProjectPolicySummary, 'projectId' | 'name' | 'icon'>;

/** The ids of the team projects whose own policy decides one type, in project name order. */
export type TypeProjectPolicies = {
	/**
	 * The project policy alone denies the type, by a rule or by its default action. Unlike
	 * `ProjectPolicyRuleCounts.restricted`, a project also lists when the instance denies the type
	 * too.
	 */
	restrictedBy: string[];
	/**
	 * The instance delegates the type and a project `allow` rule matches it. An allow default
	 * action does not opt in. This is the same opt-in as `ProjectPolicyRuleCounts.optedIn`.
	 */
	optedInBy: string[];
};

/**
 * Response of `GET /node-type-policies/projects` and `GET /credential-type-policies/projects`.
 * Each project is sent once in `projects`, and the type entries refer to it by id.
 */
export type TypeProjectPoliciesResponse = {
	/** Every team project, in name order, keyed by project id. A project can have no type entry. */
	projects: Record<string, PolicyProject>;
	/**
	 * Keyed by type name. Only the types that the instance access route of that kind lists can have
	 * an entry, so a hidden type or a tool variant that follows its base has none. A listed type
	 * without an entry has no team project policy that restricts it or opts in to it.
	 */
	types: Record<string, TypeProjectPolicies>;
};
