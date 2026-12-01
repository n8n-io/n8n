import { AddProjectIdToPromotionReview1796119248748 as BaseMigration } from '../common/1796119248748-AddProjectIdToPromotionReview';

/** `down()` recreates promotion_review on SQLite. `promotion_run.reviewId` points at it, so keep those links. */
export class AddProjectIdToPromotionReview1796119248748 extends BaseMigration {
	withFKsDisabled = true as const;
}
