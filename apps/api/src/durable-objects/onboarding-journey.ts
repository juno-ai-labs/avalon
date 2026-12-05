import { OnboardingJourneySchema, StoredOnboardingConnectorSelectionsSchema, UpdateOnboardingJourneySchema, type OnboardingJourney, type UpdateOnboardingJourney } from '@rally/contracts';
import { z } from 'zod';

export const ONBOARDING_JOURNEY_SQL = `CREATE TABLE onboarding_journeys (
  user_id TEXT PRIMARY KEY,
  path TEXT NOT NULL CHECK (path IN ('creator', 'member')),
  stage TEXT NOT NULL CHECK (stage IN ('connectors', 'people', 'profile', 'complete')),
  revision INTEGER NOT NULL DEFAULT 0,
  connector_ids TEXT NOT NULL DEFAULT '[]'
) STRICT`;

/**
 * Why `update` refused: the caller's revision is stale, or the stage cannot
 * follow the current one. Kept apart so the API names which, rather than
 * reporting a disallowed move as another session's edit.
 */
export type OnboardingJourneyRefusal = 'revision_conflict' | 'stage_not_allowed';

/** All calls run synchronously inside the owning workspace object. */
export class OnboardingJourneyStore {
  constructor(private readonly sql: SqlStorage) {}

  get(userId: string, path: 'creator' | 'member'): OnboardingJourney {
    z.string().uuid().parse(userId);
    this.sql.exec(`INSERT INTO onboarding_journeys(user_id, path, stage)
      VALUES (?, ?, 'profile') ON CONFLICT(user_id) DO NOTHING`, userId, path);
    const row = this.sql.exec<{ path: string; stage: string; revision: number; connector_ids: string }>(
      'SELECT * FROM onboarding_journeys WHERE user_id = ?', userId).one();
    return OnboardingJourneySchema.parse({ path: row.path, stage: row.stage, revision: row.revision,
      connectorIds: StoredOnboardingConnectorSelectionsSchema.parse(JSON.parse(row.connector_ids)) });
  }

  update(userId: string, path: 'creator' | 'member', raw: UpdateOnboardingJourney): OnboardingJourney | OnboardingJourneyRefusal {
    const input = UpdateOnboardingJourneySchema.parse(raw);
    const current = this.get(userId, path);
    if (current.stage === input.stage) return current;
    if (current.revision !== input.expectedRevision) return 'revision_conflict';
    // Personal setup leads to adding teammates (a creator) or to the end (a
    // member). `connectors` was the Gmail and Google Drive step between them:
    // current clients go straight past it, and desktop builds that still draw
    // it ask for it, so it stays a stage a journey may pass through.
    const after = path === 'creator' ? 'people' : 'complete';
    const next: Record<OnboardingJourney['stage'], OnboardingJourney['stage'][]> = {
      profile: ['connectors', after], connectors: [after], people: path === 'creator' ? ['complete'] : [],
      complete: [],
    };
    if (!next[current.stage].includes(input.stage)) return 'stage_not_allowed';
    this.sql.exec('UPDATE onboarding_journeys SET stage = ?, revision = revision + 1 WHERE user_id = ?', input.stage, userId);
    return this.get(userId, path);
  }

}
