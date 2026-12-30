import type {
  ClaudeMetrics,
  ContributorFleetRates,
  ContributorSummary,
  ContributorTrendPoint,
  IntegrationCapabilities,
  ProductivityScore,
  ProductivityWeightsByRole,
  SonarMetrics,
  TimeSeriesBucket,
} from "@rios0rios0/backstage-plugin-code-health-common";
import {
  claudeWindowDays,
  computeProductivityScore,
  contributorFleetRatesOf,
  DEFAULT_PRODUCTIVITY_WEIGHTS,
  fleetReferenceOf,
  NO_INTEGRATIONS,
  windowDaysOf,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { bucketEnd, bucketsInWindow } from "../entities/bucket";
import { loadContributorActivity } from "../entities/contributor_activity";
import {
  accumulateContributors,
  aggregateContributorSummaries,
  zeroContributorSummary,
} from "../entities/contributor_aggregation";
import { daysBetween, lastDayOf, toDay, type Day } from "../entities/day";
import { DEFAULT_WORKING_TIME_ZONE } from "../entities/ingestion_settings";
import type { RepositorySnapshot } from "../entities/repository_snapshot";
import type { CodeHealthStore } from "../repositories/code_health_store";
import type { DirectoryReader } from "../services/identity_resolver";
import { sonarByRepository } from "./list_contributor_summaries";

export interface ContributorTrend {
  readonly summary: ContributorSummary | null;
  readonly score: ProductivityScore | null;
  /**
   * The team's mean rates over the whole window: the same reference the score
   * above was read against, so the Averages card can put each of the person's
   * rates beside it. Taken over everybody the window measured, whether or not
   * the person asked about is among them.
   */
  readonly fleet: ContributorFleetRates;
  readonly points: readonly ContributorTrendPoint[];
}

/**
 * The Sonar measures each repository carried on each day of the window.
 *
 * Snapshots are taken daily but a run can be missed, and a repository with no
 * Sonar project never gets one at all, so a day with nothing recorded inherits
 * the most recent snapshot before it — the baseline where that is older than
 * the window. Filling forward is what stops a chart from showing a repository's
 * quality gate blinking out on the days its snapshot task did not run.
 */
const sonarTimeline = (
  baseline: readonly RepositorySnapshot[],
  range: readonly RepositorySnapshot[],
): { at: (day: Day) => ReadonlyMap<string, SonarMetrics> } => {
  // Ascending, so a walk can stop at the first day past the one being asked
  // about rather than scanning the whole window for every bucket.
  const ascending = [...range].sort((left, right) => left.day.localeCompare(right.day));

  return {
    at: (day) => {
      const latest = new Map(baseline.map((snapshot) => [snapshot.repositoryId, snapshot]));
      for (const snapshot of ascending) {
        if (snapshot.day > day) break;
        latest.set(snapshot.repositoryId, snapshot);
      }
      return sonarByRepository([...latest.values()]);
    },
  };
};

/** Where the weights each role is scored on come from. */
export interface ProductivityWeightsReader {
  run(): Promise<ProductivityWeightsByRole>;
}

export interface GetContributorTrendOptions {
  readonly store: CodeHealthStore;
  readonly directory?: DirectoryReader;
  /**
   * Which integrations this backend was configured with, deciding which
   * components the productivity score is built from.
   *
   * Passed in rather than inferred from the rows, for the same reason the
   * dashboard's columns are: a row carrying no coding time could be an account
   * nobody linked, an integration switched off, or one switched on that has not
   * collected yet, and only the configuration can tell the three apart.
   */
  readonly capabilities?: IntegrationCapabilities;
  /**
   * The weights each role is scored on, as an administrator set them.
   *
   * Read per request, like everything else here, so a change to a role's
   * weights shows on the next request. Without a reader the defaults apply,
   * which is what the contributors table in the browser falls back to when the
   * backend sends nothing — so the two never disagree about an install nobody
   * has customised.
   */
  readonly weights?: ProductivityWeightsReader;
  /** The time zone a working day starts and ends in, UTC when not named. */
  readonly timeZone?: string;
  /** Where the days that have not happened yet begin. Defaults to the clock. */
  readonly now?: () => Date;
}

export class GetContributorTrend {
  constructor(private readonly options: GetContributorTrendOptions) {}

  /**
   * One person's history, bucketed, beside the same row the table shows.
   *
   * Everything is loaded once for the whole window and sliced in memory. The
   * alternative — running the contributors query per bucket — is one round of
   * a dozen queries per point on the chart, which is what turns a six-month
   * weekly trend into twenty-six of them.
   *
   * Every bucket is scored against the fleet *in that bucket*, not against the
   * whole window: a score is a rate against the team's mean rate over the same
   * period, and comparing a quiet week against a six-month average would
   * report a normal week as a collapse. It is also why the whole fleet has to
   * be aggregated per bucket rather than only the person being asked about.
   *
   * The fleet in a bucket is the window's people, though, not whoever happened
   * to be active in it. Somebody quiet for a fortnight at work is a measured
   * zero for that fortnight — exactly what the person the page is about is
   * given below when they were the quiet one — rather than a row that was never
   * asked. Dropping the quiet ones would put every bucket's mean above the
   * headline's, and the "Score over time" line would sit under the number it
   * claims to be. Somebody *away* for that fortnight adds neither output nor
   * working days to the mean, which is what their working time says.
   *
   * The buckets are days and weeks of the time zone people work in, and not of
   * UTC like a repository's: what a bucket shows here is somebody's working
   * day, and an evening's work belongs to the day that evening ended.
   */
  async run(input: {
    key: string;
    from: Date;
    to: Date;
    bucket: TimeSeriesBucket;
  }): Promise<ContributorTrend> {
    const { store, directory, timeZone = DEFAULT_WORKING_TIME_ZONE } = this.options;
    const capabilities = this.options.capabilities ?? NO_INTEGRATIONS;
    const first = toDay(input.from, timeZone);
    // The day before `to` when the window ends at midnight, so a month does not
    // read the first snapshot and the first day of measures of the month after.
    const last = lastDayOf(input.to, timeZone);
    // Snapshots are stored and Claude is reported by the day in UTC, whatever
    // time zone people work in.
    const firstDate = toDay(input.from);
    const lastDate = lastDayOf(input.to);

    const [activity, baseline, rangeSnapshots, weights, claudeRows] = await Promise.all([
      loadContributorActivity(store, {
        from: input.from,
        to: input.to,
        timeZone,
        now: this.options.now?.() ?? new Date(),
      }),
      store.listLatestSnapshots({ day: firstDate }),
      store.listSnapshots({ from: firstDate, to: lastDate }),
      this.options.weights?.run() ?? DEFAULT_PRODUCTIVITY_WEIGHTS,
      store.listContributorMetrics<ClaudeMetrics>({
        source: "claude",
        from: firstDate,
        to: lastDate,
      }),
    ]);

    const { people } = activity;
    const sonar = sonarTimeline(baseline, rangeSnapshots);
    const whole = activity.between(first, last);

    // Confluence measures a trailing window rather than a day, so it enriches
    // the whole-window row and no bucket. Repeating one trailing figure on
    // every point would draw a flat line nobody could act on and call it a
    // series.
    const wholeWindow = accumulateContributors({
      ...whole,
      claude: claudeRows,
      confluence: activity.confluence,
      people,
    });

    // One lookup, for the one person the page is about. The other rows are only
    // ever used to work out the fleet's mean rates, and a name is not one.
    const users =
      directory === undefined || !input.key.startsWith("user:")
        ? new Map()
        : await directory.getUsersByRef([input.key]);

    const context = { people, users };
    const windowRows = aggregateContributorSummaries(wholeWindow, {
      ...context,
      sonarByRepository: sonar.at(lastDate),
      workingTimeOf: whole.workingTimeOf,
    });
    const summary = windowRows.find((row) => row.key === input.key) ?? null;
    const windowDays = windowDaysOf({
      from: input.from.toISOString(),
      to: input.to.toISOString(),
    });
    const score =
      summary === null
        ? null
        : computeProductivityScore(
            summary,
            fleetReferenceOf(windowRows, windowDays),
            capabilities,
            weights,
          );
    // Everything the score reads is over working days, which the rows carry.
    // Claude's consumption is no part of it and goes on over UTC report dates,
    // because the provider cannot slice a day into hours.
    const fleet = contributorFleetRatesOf(
      windowRows,
      windowDays,
      claudeWindowDays({ from: input.from.toISOString(), to: input.to.toISOString() }),
    );

    const points = bucketsInWindow(input.from, input.to, input.bucket, timeZone).map((start) => {
      const end = bucketEnd(start, input.bucket, last);
      // Both ends are days and the last one is inclusive, so a bucket that
      // starts and ends on the same day spans one day rather than none.
      const bucketDays = daysBetween(start, end) + 1;
      const slice = activity.between(start, end);
      // The window's edges can touch a UTC date that no day of the window is
      // named after. The bucket at that edge takes it, so the points add up to
      // the row above them.
      const fromDate = start <= first ? firstDate : start;
      const toDate = end >= last ? lastDate : end;
      const active = new Map(
        aggregateContributorSummaries(
          accumulateContributors({
            ...slice,
            claude: claudeRows.filter(({ day }) => day >= fromDate && day <= toDate),
            confluence: new Map(),
            people,
          }),
          {
            ...context,
            sonarByRepository: sonar.at(toDate),
            workingTimeOf: slice.workingTimeOf,
          },
        ).map((candidate) => [candidate.key, candidate] as const),
      );

      // The bucket's fleet is the window's: everybody the window measured, with
      // a zero row for anyone quiet in this bucket. A zero row keeps its churn
      // and integration figures null, so it is a measured nothing for commits,
      // pull requests and reviews and stays out of every mean nothing was
      // recorded for.
      const rows = windowRows.map(
        (windowRow) =>
          active.get(windowRow.key) ??
          zeroContributorSummary(windowRow.key, windowRow, slice.workingTimeOf(windowRow.key)),
      );

      // A bucket the person was quiet in is still a point, carrying the name
      // the whole window already resolved. Its working time says whether it was
      // a working day at all, and the chart leaves out the ones that were not:
      // a fortnight off is no more a trough than a shorter, busier month.
      const row =
        rows.find((candidate) => candidate.key === input.key) ??
        zeroContributorSummary(
          input.key,
          summary ?? undefined,
          slice.workingTimeOf(input.key),
        );

      return {
        day: start,
        summary: row,
        // Confluence is switched off for a bucket's score on purpose. Its
        // figures describe a trailing window and enrich no bucket (see the
        // read above), so with it on the component would be unmeasured on
        // every point while measured on the headline — and a line folded from
        // one component fewer than the card above it would sit below that
        // card for the whole window, claiming to be the same quantity.
        // The bucket's own length, not the window's: a rate is only comparable
        // against a mean taken over the same period, and the last bucket of a
        // weekly series is routinely a part week.
        score: computeProductivityScore(
          row,
          fleetReferenceOf(rows, bucketDays),
          { ...capabilities, confluence: false },
          weights,
        ),
      };
    });

    return { summary, score, fleet, points };
  }
}
