import { RequireProjectOnKnowledgeCollection1796307618099 as BaseMigration } from '../common/1796307618099-RequireProjectOnKnowledgeCollection';

/** The rebuilds of `knowledge_collection` must not cascade into the four tables that reference it. */
export class RequireProjectOnKnowledgeCollection1796307618099 extends BaseMigration {
	withFKsDisabled = true as const;
}
