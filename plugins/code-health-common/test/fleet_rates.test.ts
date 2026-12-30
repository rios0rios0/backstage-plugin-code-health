import type { ContributorSummary } from "../src";
import {
  contributorFleetRatesOf,
  describeRateDelta,
  fleetContributorRatesOf,
  rateDeltaDirection,
  rateDeltaOf,
} from "../src/fleet_rates";
import { fleetReferenceOf } from "../src/productivity_score";
import { WakaTimeMetricsBuilder } from "./builders/wakatime_metrics_builder";
import { WorkingTimeBuilder } from "./builders/working_time_builder";

/**
 * A window holding exactly one working day of a row that names none of its own,
 * so a mean per working day reads as the plain mean of the figures.
 */
const ONE_WORKING_DAY = 7 / 5;

const aContributor = (overrides: Partial<ContributorSummary> = {}): ContributorSummary => ({
  key: "vcs:jane",
  displayName: "Jane",
  avatarUrl: null,
  profileUrl: null,
  entityRef: null,
  identities: [{ source: "vcs", sourceKey: "jane", displayName: "Jane" }],
  role: "engineer",
  commits: 10,
  linesAdded: 0,
  linesDeleted: 0,
  linesOfCode: 100,
  changedFiles: 0,
  churnUnit: "lines",
  pullRequestsOpened: 4,
  pullRequestsMerged: 2,
  reviewsGiven: 6,
  reviewsApproved: 0,
  reviewsRejected: 0,
  prApprovalRate: 0,
  pipelineRuns: 20,
  pipelineRunsSucceeded: 0,
  pipelineRunsFailed: 0,
  pipelineSuccessRate: 0,
  repositories: 1,
  sonarMetrics: null,
  wakaTimeMetrics: null,
  jiraMetrics: null,
  confluenceMetrics: null,
  ...overrides,
});

const jira = (issuesResolved: number) => ({
  window: { from: "2026-08-01T00:00:00.000Z", to: "2026-08-11T00:00:00.000Z" },
  issuesCreated: 0,
  issuesResolved,
  interactions: { comments: null, worklogEntries: null, transitions: 0, truncatedIssues: 0 },
  storyPointsEstimated: null,
  storyPointsCompleted: null,
  cycleTime: null,
  leadTime: null,
  resolvedByType: { bug: 0, story: 0, task: 0, epic: 0, other: 0 },
  reopened: 0,
});

describe("contributorFleetRatesOf", () => {
  it("should average Claude consumption only over measured people and UTC report dates", () => {
    // given
    const measured = aContributor({ claudeMetrics: {
      inputTokens: 100, outputTokens: 20, cacheReadTokens: 60, cacheCreationTokens: 10, daily: [],
    } });
    const missing = aContributor();
    // when
    const fleet = contributorFleetRatesOf([measured, missing], 1 / 24, 1);
    // then
    expect(fleet.claudeTokens).toBe(190);
    expect(contributorFleetRatesOf([missing], 1).claudeTokens).toBeNull();
  });
  it("should take the mean of every row per working day, and count the people", () => {
    // given
    // Ten and thirty commits over a fortnight of ten working days each: a mean
    // of twenty, so two a day.
    const rows = [aContributor({ commits: 10 }), aContributor({ commits: 30 })];

    // when
    const fleet = contributorFleetRatesOf(rows, 14);

    // then
    expect(fleet.days).toBe(14);
    expect(fleet.workingDays).toBe(20);
    expect(fleet.people).toBe(2);
    expect(fleet.commits).toBe(2);
    expect(fleet.pullRequestsOpened).toBe(0.4);
    expect(fleet.pullRequestsMerged).toBe(0.2);
    expect(fleet.reviewsGiven).toBe(0.6);
    expect(fleet.pipelineRuns).toBe(2);
  });

  it("should agree with the score's own reference on every figure they share", () => {
    // given
    // The card and the score have to say the same team average, or a reader
    // comparing the two would find the same figure with two values.
    const away = aContributor({ commits: 9, reviewsGiven: 0 });
    const rows = [
      aContributor({ commits: 3 }),
      { ...away, workingTime: WorkingTimeBuilder.of(away).withWeekdays(5).withLeaveDays(2).build() },
    ];

    // when
    const fleet = contributorFleetRatesOf(rows, 7);
    const reference = fleetReferenceOf(rows, 7);

    // then
    expect(fleet.commits).toBe(1.5);
    expect(fleet.commits).toBe(reference.commits);
    expect(fleet.pullRequestsMerged).toBe(reference.pullRequestsMerged);
    expect(fleet.reviewsGiven).toBe(reference.reviewsGiven);
    expect(fleet.linesOfCode).toBe(reference.linesOfCode);
  });

  it("should take the team's output over everybody's working days, not over the window", () => {
    // given
    // Two people at two commits a day, one of whom was away for half of it.
    // Averaging what each did over the window would put the team at one and a
    // half and both of them ahead of it.
    const present = aContributor({ commits: 20, pullRequestsOpened: 10, pipelineRuns: 40 });
    const away = aContributor({ commits: 10, pullRequestsOpened: 5, pipelineRuns: 20 });
    const rows = [
      { ...present, workingTime: WorkingTimeBuilder.of(present).withWeekdays(10).build() },
      { ...away, workingTime: WorkingTimeBuilder.of(away).withWeekdays(10).withLeaveDays(5).build() },
    ];

    // when
    const fleet = contributorFleetRatesOf(rows, 14);

    // then
    expect(fleet.workingDays).toBe(15);
    expect(fleet.commits).toBe(2);
    expect(fleet.pullRequestsOpened).toBe(1);
    expect(fleet.pipelineRuns).toBe(4);
  });

  it("should average the output held against the working days, not everything on the rows", () => {
    // given
    const summary = aContributor({
      pullRequestsOpened: 6,
      pipelineRuns: 9,
      wakaTimeMetrics: WakaTimeMetricsBuilder.aDay().withSeconds(9000).build(),
      jiraMetrics: jira(8),
    });
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(1)
      .withCounted({
        pullRequestsOpened: 5,
        pipelineRuns: 7,
        codingSeconds: 7200,
        issuesResolved: 6,
      })
      .build();

    // when
    const fleet = contributorFleetRatesOf([{ ...summary, workingTime }], 7);

    // then
    expect(fleet.pullRequestsOpened).toBe(5);
    expect(fleet.pipelineRuns).toBe(7);
    expect(fleet.codingSeconds).toBe(7200);
    expect(fleet.issuesResolved).toBe(6);
  });

  it("should leave a figure null when it could be measured on nobody", () => {
    // given
    // A team in which nobody has WakaTime linked has no average coding time;
    // a zero would report a team that never opens an editor.
    const rows = [aContributor(), aContributor()];

    // when
    const fleet = contributorFleetRatesOf(rows, ONE_WORKING_DAY);

    // then
    expect(fleet.codingSeconds).toBeNull();
    expect(fleet.issuesResolved).toBeNull();
    expect(fleet.changedFiles).toBeNull();
    expect(fleet.linesOfCode).toBe(100);
  });

  it("should average an integration over the people it could be measured on", () => {
    // given
    // One person with an hour logged and one with no account: the average is
    // an hour, not half an hour.
    const rows = [
      aContributor({
        wakaTimeMetrics: WakaTimeMetricsBuilder.aDay().withSeconds(3600).build(),
        jiraMetrics: jira(4),
      }),
      aContributor(),
    ];

    // when
    const fleet = contributorFleetRatesOf(rows, 2 * ONE_WORKING_DAY);

    // then
    expect(fleet.codingSeconds).toBe(1800);
    expect(fleet.issuesResolved).toBe(2);
  });

  it("should keep somebody version control never saw out of the version-control averages", () => {
    // given
    // A row known only to Jira carries a zero for every version-control
    // figure, and none of those zeros is a measurement: read as one it lowers
    // the bar every real committer is compared against on the card.
    const rows = [
      aContributor({ commits: 10, pullRequestsOpened: 4, pipelineRuns: 20 }),
      aContributor({
        key: "jira:acct-1",
        identities: [{ source: "jira", sourceKey: "acct-1", displayName: "Only Jira" }],
        commits: 0,
        pullRequestsOpened: 0,
        pullRequestsMerged: 0,
        reviewsGiven: 0,
        pipelineRuns: 0,
        jiraMetrics: jira(4),
      }),
    ];

    // when
    const fleet = contributorFleetRatesOf(rows, ONE_WORKING_DAY);

    // then
    expect(fleet.people).toBe(2);
    expect(fleet.commits).toBe(10);
    expect(fleet.pullRequestsOpened).toBe(4);
    expect(fleet.pipelineRuns).toBe(20);
    expect(fleet.issuesResolved).toBe(4);
  });

  it("should keep churn per unit, so files are never averaged with lines", () => {
    // given
    const rows = [
      aContributor({ churnUnit: "lines", linesOfCode: 50 }),
      aContributor({ churnUnit: "files", changedFiles: 8, linesOfCode: 0 }),
    ];

    // when
    const fleet = contributorFleetRatesOf(rows, ONE_WORKING_DAY);

    // then
    expect(fleet.linesOfCode).toBe(50);
    expect(fleet.changedFiles).toBe(8);
  });

  it("should answer for nobody without dividing by zero", () => {
    // given / when
    const fleet = contributorFleetRatesOf([], 7);

    // then
    expect(fleet.people).toBe(0);
    expect(fleet.commits).toBe(0);
    expect(fleet.codingSeconds).toBeNull();
  });
});

describe("fleetContributorRatesOf", () => {
  const fleet = {
    days: 14,
    workingDays: 27,
    people: 3,
    commits: 1,
    pullRequestsOpened: 0.5,
    pullRequestsMerged: 0.25,
    reviewsGiven: 2,
    linesOfCode: 40,
    changedFiles: 6,
    pipelineRuns: 3,
    codingSeconds: 3600,
    issuesResolved: null,
  };

  it("should scale the daily means to a week and a mean month", () => {
    // given / when
    const rates = fleetContributorRatesOf(fleet, "lines");

    // then
    expect(rates.workingDays).toBe(27);
    expect(rates.daily.commits).toBe(1);
    expect(rates.weekly.commits).toBe(5);
    expect(rates.monthly.commits).toBeCloseTo(21.74, 2);
    expect(rates.weekly.codingSeconds).toBe(18_000);
  });

  it("should bring an older backend's averages to working days", () => {
    // given
    // It divided by every day of the window and says nothing about working
    // days. A week of its team's output is the same week either way.
    const { workingDays: _workingDays, ...older } = fleet;

    // when
    const rates = fleetContributorRatesOf(older, "lines");

    // then
    expect(rates.workingDays).toBe(10);
    expect(rates.daily.commits).toBeCloseTo(1.4, 10);
    expect(rates.weekly.commits).toBeCloseTo(7, 10);
    expect(rates.monthly.commits).toBeCloseTo(30.44, 2);
    expect(rates.daily.issuesResolved).toBeNull();
  });

  it("should read churn in the person's own unit", () => {
    // given / when
    const lines = fleetContributorRatesOf(fleet, "lines");
    const files = fleetContributorRatesOf(fleet, "files");
    const none = fleetContributorRatesOf(fleet, "none");

    // then
    expect(lines.daily.churn).toBe(40);
    expect(files.daily.churn).toBe(6);
    expect(none.daily.churn).toBeNull();
  });

  it("should keep an unmeasured mean null in every period, and documentation always", () => {
    // given / when
    const rates = fleetContributorRatesOf(fleet, "lines");

    // then
    expect(rates.daily.issuesResolved).toBeNull();
    expect(rates.monthly.issuesResolved).toBeNull();
    expect(rates.weekly.documentationContributions).toBeNull();
  });
});

describe("rateDeltaOf", () => {
  it("should say how far a rate sits from the reference as a share of it", () => {
    // given / when / then
    expect(rateDeltaOf(1.25, 1)).toBeCloseTo(0.25, 10);
    expect(rateDeltaOf(0.6, 1)).toBeCloseTo(-0.4, 10);
    expect(rateDeltaOf(0, 2)).toBe(-1);
  });

  it("should refuse to compare against nothing", () => {
    // given
    // Against an average of zero every rate is infinitely above it, and a
    // figure nobody measured has no distance from anything.

    // when / then
    expect(rateDeltaOf(3, 0)).toBeNull();
    expect(rateDeltaOf(3, null)).toBeNull();
    expect(rateDeltaOf(null, 3)).toBeNull();
    expect(rateDeltaOf(Number.NaN, 3)).toBeNull();
  });
});

describe("describeRateDelta", () => {
  it("should say the direction in words, rounded to whole percents", () => {
    // given / when / then
    expect(describeRateDelta(0.254)).toBe("25% above the team");
    expect(describeRateDelta(-0.4, "the fleet")).toBe("40% below the fleet");
    expect(describeRateDelta(2)).toBe("200% above the team");
  });

  it("should group a delta past a thousand percent", () => {
    // given
    // This is the one percentage on the dashboard with no ceiling: a share of
    // the team's average runs well past a thousand percent for anybody far
    // ahead of it, and `38150% above the team` is five digits nobody reads.

    // when / then
    expect(describeRateDelta(381.5)).toBe("38,150% above the team");
    expect(describeRateDelta(11.1)).toBe("1,110% above the team");
  });

  it("should call a difference the rounding removes level", () => {
    // given / when / then
    expect(describeRateDelta(0.004)).toBe("level with the team");
    expect(rateDeltaDirection(-0.004)).toBe("level");
    expect(rateDeltaDirection(0.01)).toBe("above");
    expect(rateDeltaDirection(-0.01)).toBe("below");
  });
});
