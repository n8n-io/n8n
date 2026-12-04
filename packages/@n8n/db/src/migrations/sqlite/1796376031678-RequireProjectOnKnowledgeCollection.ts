import { RequireProjectOnKnowledgeCollection1796376031678 as BaseMigration } from '../common/1796376031678-RequireProjectOnKnowledgeCollection';

/** The rebuilds of `knowledge_collection` must not cascade into the four tables that reference it. */
export class RequireProjectOnKnowledgeCollection1796376031678 extends BaseMigration {
	withFKsDisabled = true as const;
}
