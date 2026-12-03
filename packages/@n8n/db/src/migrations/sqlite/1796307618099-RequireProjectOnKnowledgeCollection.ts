import { RequireProjectOnKnowledgeCollection1796307618099 as BaseMigration } from '../common/1796307618099-RequireProjectOnKnowledgeCollection';

/**
 * SQLite variant: the CHECK and NOT NULL changes recreate the
 * `knowledge_collection` table, and four tables reference it with CASCADE, so
 * foreign keys stay off.
 */
export class RequireProjectOnKnowledgeCollection1796307618099 extends BaseMigration {
	withFKsDisabled = true as const;
}
