import type { ContributorSummary } from "../src";
import {
  contributorRatesOf,
  describeRate,
  describeRatePair,
  formatRate,
  legibleRate,
  windowDaysOf,
  WORKING_RATE_PERIODS,
} from "../src/contributor_rates";
import { WakaTimeMetricsBuilder } from "./builders/wakatime_metrics_builder";
import { WorkingTimeBuilder } from "./builders/working_time_builder";

const aContributor = (overrides: Partial<ContributorSummary> = {}): ContributorSummary => ({
  key: "vcs:jane",
  displayName: "Jane",
  avatarUrl: null,
  profileUrl: null,
  entityRef: null,
  identities: [],
  role: "engineer",
  commits: 70,
  linesAdded: 0,
  linesDeleted: 0,
  linesOfCode: 700,
  changedFiles: 0,
  churnUnit: "lines",
  pullRequestsOpened: 14,
  pullRequestsMerged: 7,
  reviewsGiven: 21,
  reviewsApproved: 0,
  reviewsRejected: 0,
  prApprovalRate: 0,
  pipelineRuns: 35,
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

describe("windowDaysOf", () => {
  it("should count the days a window spans", () => {
    // given / when / then
    expect(
      windowDaysOf({ from: "2026-08-01T00:00:00.000Z", to: "2026-08-08T00:00:00.000Z" }),
    ).toBe(7);
  });

  it("should floor a window at a fraction of a day", () => {
    // given
    // The shortest range the dashboard offers is an hour, and a zero
    // denominator would turn every rate into infinity on exactly the range a
    // freshly installed plugin opens with.

    // when
    const days = windowDaysOf({
      from: "2026-08-01T00:00:00.000Z",
      to: "2026-08-01T00:00:00.000Z",
    });

    // then
    expect(days).toBeCloseTo(1 / 24, 10);
  });

  it("should fall back to a day for a window it cannot read", () => {
    // given / when / then
    expect(windowDaysOf({ from: "not a date", to: "2026-08-08T00:00:00.000Z" })).toBe(1);
  });
});

describe("contributorRatesOf", () => {
  it("should divide every total by the working days of the person", () => {
    // given
    // Seventy commits over a week of five working days is fourteen a day,
    // whatever range was picked.
    const summary = aContributor();

    // when
    const rates = contributorRatesOf(summary, 7);

    // then
    expect(rates?.daily.commits).toBe(14);
    expect(rates?.daily.pullRequestsMerged).toBe(1.4);
    expect(rates?.daily.reviewsGiven).toBe(4.2);
    expect(rates?.daily.pipelineRuns).toBe(7);
    expect(rates?.workingDays).toBe(5);
  });

  it("should scale the same totals into weeks and months", () => {
    // given
    const summary = aContributor();

    // when
    const rates = contributorRatesOf(summary, 7);

    // then
    // A week holds five working days and a mean month just under twenty-two,
    // so somebody who was never away reads their own calendar totals back.
    expect(rates?.weekly.commits).toBe(70);
    expect(rates?.monthly.commits).toBeCloseTo((70 * 365.25) / 12 / 7, 10);
  });

  it("should read the same rate for a full month and for the half of one not spent on leave", () => {
    // given
    const month = aContributor({ commits: 60 });
    const halfMonth = aContributor({ commits: 30 });

    // when
    const present = contributorRatesOf(
      { ...month, workingTime: WorkingTimeBuilder.of(month).withWeekdays(20).build() },
      28,
    );
    const away = contributorRatesOf(
      {
        ...halfMonth,
        workingTime: WorkingTimeBuilder.of(halfMonth).withWeekdays(20).withLeaveDays(10).build(),
      },
      28,
    );

    // then
    expect(away?.daily.commits).toBe(3);
    expect(away?.daily.commits).toBe(present?.daily.commits);
    expect(away?.monthly.commits).toBe(present?.monthly.commits);
  });

  it("should rate the output held against the working days, not everything on the row", () => {
    // given
    // Ten of the commits were made on a Saturday that stood in for a Friday.
    const summary = aContributor({ commits: 70, churnUnit: "files", changedFiles: 90 });
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(5)
      .withCounted({ commits: 60, changedFiles: 80 })
      .build();

    // when
    const rates = contributorRatesOf({ ...summary, workingTime }, 7);

    // then
    expect(rates?.daily.commits).toBe(12);
    expect(rates?.daily.churn).toBe(16);
  });

  it("should have no rate for a window that held no working day", () => {
    // given
    // A zero in every column would say they came in and did nothing.
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary).withWeekdays(5).withLeaveDays(5).build();

    // when / then
    expect(contributorRatesOf({ ...summary, workingTime }, 7)).toBeNull();
  });

  it("should rate documentation over the working days of Confluence's own window", () => {
    // given
    const summary = aContributor({
      confluenceMetrics: {
        window: { from: "2026-05-10", to: "2026-08-08" },
        pagesCreated: 6,
        pagesEdited: 0,
        pageVersionsAuthored: 0,
        blogPostsCreated: 0,
        commentsWritten: 0,
        attachmentsAdded: 0,
        spaceKeys: [],
        wordsAdded: null,
        wordsRemoved: null,
        volumeUnit: "none",
        pagesMeasuredForVolume: 0,
        pageViews: null,
        pagesMeasuredForViews: 0,
        analytics: "not-measured",
      },
    });
    const time = WorkingTimeBuilder.of(summary).withWeekdays(5);

    // when
    const rates = contributorRatesOf(
      { ...summary, workingTime: time.withDocumentationDays(60).build() },
      7,
    );
    const awayThroughout = contributorRatesOf(
      { ...summary, workingTime: time.withDocumentationDays(0).build() },
      7,
    );

    // then
    expect(rates?.daily.documentationContributions).toBe(0.1);
    expect(awayThroughout?.daily.documentationContributions).toBeNull();
  });

  it("should take churn in whatever unit the provider reported", () => {
    // given
    const lines = aContributor({ churnUnit: "lines", linesOfCode: 700 });
    const files = aContributor({ churnUnit: "files", changedFiles: 140, linesOfCode: 0 });

    // when / then
    expect(contributorRatesOf(lines, 7)?.daily.churn).toBe(140);
    expect(contributorRatesOf(files, 7)?.daily.churn).toBe(28);
    expect(contributorRatesOf(lines, 7)?.churnUnit).toBe("lines");
  });

  it("should leave an unmeasured figure null rather than rating it as zero", () => {
    // given
    // A provider that reports no line counts has not reported a churn of
    // nothing, and an account with no WakaTime linked has not logged no hours.
    const summary = aContributor({ churnUnit: "none" });

    // when
    const rates = contributorRatesOf(summary, 7);

    // then
    expect(rates?.daily.churn).toBeNull();
    expect(rates?.daily.codingSeconds).toBeNull();
    expect(rates?.daily.issuesResolved).toBeNull();
    expect(rates?.daily.documentationContributions).toBeNull();
    expect(rates?.monthly.churn).toBeNull();
  });

  it("should rate the integration figures a row does carry", () => {
    // given
    const summary = aContributor({
      wakaTimeMetrics: WakaTimeMetricsBuilder.aDay().withSeconds(7000).build(),
      jiraMetrics: {
        window: { from: "2026-08-01", to: "2026-08-08" },
        issuesCreated: 0,
        issuesResolved: 14,
        interactions: {
          comments: null,
          worklogEntries: null,
          transitions: 0,
          truncatedIssues: 0,
        },
        storyPointsEstimated: null,
        storyPointsCompleted: null,
        cycleTime: null,
        leadTime: null,
        resolvedByType: { bug: 0, story: 0, task: 0, epic: 0, other: 0 },
        reopened: 0,
      },
    });

    // when
    const rates = contributorRatesOf(summary, 7);

    // then
    expect(rates?.daily.codingSeconds).toBe(1400);
    expect(rates?.daily.issuesResolved).toBe(2.8);
  });

  it("should rate coding time and tickets over the days they were read for", () => {
    // given
    // The last twenty-four hours, asked for at noon. One working day has passed,
    // and in the answer are all of yesterday and the half of today.
    const summary = aContributor({ commits: 4 });
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(1)
      .withCodingDays(1.5)
      .withTicketDays(2)
      .withCounted({ codingSeconds: 36_000, issuesResolved: 6 })
      .build();

    // when
    const rates = contributorRatesOf({ ...summary, workingTime }, 1);

    // then
    expect(rates?.daily.commits).toBe(4);
    expect(rates?.daily.codingSeconds).toBe(24_000);
    expect(rates?.daily.issuesResolved).toBe(3);
  });

  it("should give no rate to coding time that was read for no working day", () => {
    // given
    // Monday morning, with the last pass on Sunday: the coding of a weekend.
    const summary = aContributor({ commits: 4 });
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(0.5)
      .withCodingDays(0)
      .withTicketDays(0)
      .withCounted({ codingSeconds: 3600, issuesResolved: 1 })
      .build();

    // when
    const rates = contributorRatesOf({ ...summary, workingTime }, 1);

    // then
    expect(rates?.daily.commits).toBe(8);
    expect(rates?.daily.codingSeconds).toBeNull();
    expect(rates?.monthly.issuesResolved).toBeNull();
  });

  it("should floor the window so a rate is never infinite", () => {
    // given / when
    const rates = contributorRatesOf(aContributor(), 0);

    // then
    expect(Number.isFinite(rates?.daily.commits)).toBe(true);
  });
});

describe("formatRate", () => {
  it("should keep a small rate meaningful and a large one honest", () => {
    // given / when / then
    expect(formatRate(0.07)).toBe("0.07");
    expect(formatRate(41.34)).toBe("41.3");
  });

  it("should strip trailing zeros rather than claim a precision nobody measured", () => {
    // given
    // "5.00 commits a day" reads as a measurement to the hundredth, when it is
    // five commits in one day.

    // when / then
    expect(formatRate(5)).toBe("5");
    expect(formatRate(0.7)).toBe("0.7");
    expect(formatRate(20)).toBe("20");
  });

  it("should group a rate past a thousand", () => {
    // given
    // The monthly column of the Averages card runs into five digits on an
    // active contributor, and `76604.9` is a figure a reader counts.

    // when / then
    expect(formatRate(9313.875)).toBe("9,313.9");
    expect(formatRate(76604.85)).toBe("76,604.9");
    expect(formatRate(2142)).toBe("2,142");
  });

  it("should say zero plainly and refuse a figure that is not one", () => {
    // given / when / then
    expect(formatRate(0)).toBe("0");
    expect(formatRate(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatRate(Number.NaN)).toBe("—");
  });
});

describe("legibleRate", () => {
  it("should leave a rate of one or more a working day alone", () => {
    // given / when / then
    expect(legibleRate(2.5)).toEqual({ value: 2.5, period: "daily" });
    expect(legibleRate(0)).toEqual({ value: 0, period: "daily" });
  });

  it("should promote a rate nobody can picture to the period it reaches one in", () => {
    // given
    // A team merging a pull request each a fortnight has a daily rate of 0.1.

    // when
    const weekly = legibleRate(0.5);
    const monthly = legibleRate(0.1);

    // then
    expect(weekly.period).toBe("weekly");
    expect(weekly.value).toBeCloseTo(2.5, 10);
    expect(monthly.period).toBe("monthly");
    expect(monthly.value).toBeCloseTo(0.1 * WORKING_RATE_PERIODS.monthly.days, 10);
    expect(monthly.value).toBeGreaterThan(1);
  });
});

describe("describeRate", () => {
  it("should say a rate in the period a reader recognises", () => {
    // given / when / then
    expect(describeRate(5, "commit")).toBe("5 commits a working day");
    expect(describeRate(0.5, "review")).toBe("2.5 reviews a week");
    expect(describeRate(0.02, "merged pull request")).toBe(
      "0.43 merged pull requests a month",
    );
  });

  it("should not pluralise exactly one of something", () => {
    // given / when / then
    expect(describeRate(1, "commit")).toBe("1 commit a working day");
  });
});

describe("describeRatePair", () => {
  it("should say both rates in one period even when they straddle one a day", () => {
    // given
    // Twenty reviews over twenty working days against a team average of half a day.
    // Said independently these land in different units, and the sentence then
    // reads as well behind the team beside a score of full marks.

    // when
    const said = describeRatePair(1, 0.5, "review");

    // then
    // Both in weeks, so the sentence reads as the twice-the-team it is.
    expect(said.value).toBe("5 reviews a week");
    expect(said.reference).toBe("2.5 reviews a week");
  });

  it("should let the reference choose the period, not the person", () => {
    // given
    // Otherwise the unit jumps about from row to row as the figure being
    // explained changes, while the thing it is compared against stays put.

    // when
    const busy = describeRatePair(50, 0.5, "commit");
    const quiet = describeRatePair(0.1, 0.5, "commit");

    // then
    expect(busy.value).toBe("250 commits a week");
    expect(busy.reference).toBe("2.5 commits a week");
    expect(quiet.value).toBe("0.5 commits a week");
    expect(quiet.reference).toBe("2.5 commits a week");
  });

  it("should keep both halves daily when the reference is a day or more", () => {
    // given / when
    const said = describeRatePair(4, 2, "commit");

    // then
    expect(said.value).toBe("4 commits a working day");
    expect(said.reference).toBe("2 commits a working day");
  });

  it("should not pluralise exactly one of something", () => {
    // given / when / then
    expect(describeRatePair(1, 3, "commit").value).toBe("1 commit a working day");
  });

  it("should not pluralise what is printed as one", () => {
    // given / when / then
    expect(describeRatePair(0.998, 1.003, "review")).toEqual({
      value: "1 review a working day",
      reference: "1 review a working day",
    });
  });
});
