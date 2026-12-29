import type {
  ClaudeMetrics,
  ContributorSummary,
  SonarMetrics,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { loadContributorActivity } from "../entities/contributor_activity";
import {
  accumulateContributors,
  aggregateContributorSummaries,
} from "../entities/contributor_aggregation";
import { lastDayOf, toDay } from "../entities/day";
import { DEFAULT_WORKING_TIME_ZONE } from "../entities/ingestion_settings";
import type { RepositorySnapshot } from "../entities/repository_snapshot";
import type { CodeHealthStore } from "../repositories/code_health_store";
import type { CatalogReader } from "../services/catalog_reader";
import type { DirectoryReader } from "../services/identity_resolver";

/** The Sonar measures of each repository that has any, keyed by repository. */
export const sonarByRepository = (
  snapshots: readonly RepositorySnapshot[],
): Map<string, SonarMetrics> =>
  new Map(
    snapshots.flatMap((snapshot) =>
      snapshot.payload.sonarMetrics === null
        ? []
        : [[snapshot.repositoryId, snapshot.payload.sonarMetrics] as const],
    ),
  );

export interface ListContributorSummariesOptions {
  readonly store: CodeHealthStore;
  readonly catalog?: CatalogReader;
  readonly directory?: DirectoryReader;
  /** The time zone a working day starts and ends in, UTC when not named. */
  readonly timeZone?: string;
  /** Where the days that have not happened yet begin. Defaults to the clock. */
  readonly now?: () => Date;
}

export class ListContributorSummaries {
  constructor(private readonly options: ListContributorSummariesOptions) {}

  /**
   * Groups a window's activity by person and names the resulting rows.
   *
   * The grouping itself lives in `contributor_aggregation` and the loading in
   * `contributor_activity`, because the trend route runs both over the same
   * window. Everything this adds is the one catalog lookup, which is bounded by
   * who was active in the window rather than by the size of the directory.
   */
  async run(input: {
    from: Date;
    to: Date;
    repositoryId?: string;
  }): Promise<ContributorSummary[]> {
    const { store, directory, timeZone = DEFAULT_WORKING_TIME_ZONE } = this.options;
    const scoped = input.repositoryId !== undefined;

    const [activity, snapshots, claudeRows] = await Promise.all([
      loadContributorActivity(store, {
        ...input,
        timeZone,
        now: this.options.now?.() ?? new Date(),
      }),
      // The day before `to` when the window ends at midnight — see `lastDayOf`.
      // Snapshots are stored and Claude is reported by the day in UTC, whatever
      // time zone people work in.
      store.listLatestSnapshots({ day: lastDayOf(input.to) }),
      store.listContributorMetrics<ClaudeMetrics>({
        source: "claude",
        from: toDay(input.from),
        to: lastDayOf(input.to),
      }),
    ]);

    const { people, confluence } = activity;
    const { workingTimeOf, ...measures } = activity.between(activity.first, activity.last);
    const byPerson = accumulateContributors({
      ...measures,
      claude: claudeRows,
      confluence,
      people,
      scoped,
    });

    // Only the people on this page are looked up, so the query is bounded by
    // who was active in the window rather than by the size of the directory.
    const users =
      directory === undefined
        ? new Map()
        : await directory.getUsersByRef(
            [...byPerson.keys()].filter((key) => key.startsWith("user:")),
          );

    return aggregateContributorSummaries(byPerson, {
      people,
      users,
      sonarByRepository: sonarByRepository(snapshots),
      ...(scoped ? {} : { workingTimeOf }),
    });
  }
}
