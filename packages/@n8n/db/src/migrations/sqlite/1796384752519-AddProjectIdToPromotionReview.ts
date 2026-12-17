import { AddProjectIdToPromotionReview1796384752519 as BaseMigration } from '../common/1796384752519-AddProjectIdToPromotionReview';

/** `down()` recreates promotion_review on SQLite. `promotion_run.reviewId` points at it, so keep those links. */
export class AddProjectIdToPromotionReview1796384752519 extends BaseMigration {
	withFKsDisabled = true as const;
}
