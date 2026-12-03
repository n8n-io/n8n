import { AddProjectIdToPromotionReview1796297197449 as BaseMigration } from '../common/1796297197449-AddProjectIdToPromotionReview';

/** `down()` recreates promotion_review on SQLite. `promotion_run.reviewId` points at it, so keep those links. */
export class AddProjectIdToPromotionReview1796297197449 extends BaseMigration {
	withFKsDisabled = true as const;
}
