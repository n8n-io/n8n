import { RequireProjectOnKnowledgeCollection1796632411386 as BaseMigration } from '../common/1796632411386-RequireProjectOnKnowledgeCollection';

/** The rebuilds of `knowledge_collection` must not cascade into the four tables that reference it. */
export class RequireProjectOnKnowledgeCollection1796632411386 extends BaseMigration {
	withFKsDisabled = true as const;
}
