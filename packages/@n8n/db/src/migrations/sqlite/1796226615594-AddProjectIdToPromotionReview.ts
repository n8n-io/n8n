import { AddProjectIdToPromotionReview1796226615594 as BaseMigration } from '../common/1796226615594-AddProjectIdToPromotionReview';

/** `down()` recreates promotion_review on SQLite. `promotion_run.reviewId` points at it, so keep those links. */
export class AddProjectIdToPromotionReview1796226615594 extends BaseMigration {
	withFKsDisabled = true as const;
}
