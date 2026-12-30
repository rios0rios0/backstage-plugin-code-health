import type { ContributorSummary } from "../src";
import { EMPTY_JIRA_INTERACTIONS, EMPTY_JIRA_ISSUE_TYPES } from "../src";
import {
  countedOutputOf,
  describeExtraDays,
  describeWorkingDays,
  codingDaysOf,
  documentationDaysOf,
  ticketDaysOf,
  workingDaysOf,
} from "../src/working_time";
import { WakaTimeMetricsBuilder } from "./builders/wakatime_metrics_builder";
import { WorkingTimeBuilder } from "./builders/working_time_builder";

const aContributor = (overrides: Partial<ContributorSummary> = {}): ContributorSummary => ({
  key: "vcs:jane",
  displayName: "Jane",
  avatarUrl: null,
  profileUrl: null,
  entityRef: null,
  identities: [{ source: "vcs", sourceKey: "jane", displayName: "Jane" }],
  role: "engineer",
  commits: 12,
  linesAdded: 0,
  linesDeleted: 0,
  linesOfCode: 300,
  changedFiles: 0,
  churnUnit: "lines",
  churnScope: { measured: 11, unmeasured: 1 },
  pullRequestsOpened: 5,
  pullRequestsMerged: 4,
  reviewsGiven: 3,
  reviewsApproved: 0,
  reviewsRejected: 0,
  prApprovalRate: 0,
  pipelineRuns: 8,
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

describe("workingDaysOf", () => {
  it("should read the working days the backend worked out", () => {
    // given
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary).withWeekdays(23).withLeaveDays(10).build();

    // when
    const days = workingDaysOf({ ...summary, workingTime }, 31);

    // then
    expect(days).toBe(13);
  });

  it("should keep a person with no working day at none", () => {
    // given
    // Zero is an answer: somebody away for the whole range. Falling back to
    // the window for it would hold a month of leave against them.
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary).withWeekdays(5).withLeaveDays(5).build();

    // when / then
    expect(workingDaysOf({ ...summary, workingTime }, 7)).toBe(0);
  });

  it("should take five days in seven for a row from an older backend", () => {
    // given / when / then
    expect(workingDaysOf(aContributor(), 28)).toBe(20);
  });
});

describe("the days an integration was read for", () => {
  it("should be the ones the backend sent for each", () => {
    // given
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(1)
      .withCodingDays(1.5)
      .withTicketDays(2)
      .build();

    // when / then
    expect(codingDaysOf({ ...summary, workingTime }, 1)).toBe(1.5);
    expect(ticketDaysOf({ ...summary, workingTime }, 1)).toBe(2);
  });

  it("should be five days in seven for a row from an older backend", () => {
    // given / when / then
    expect(codingDaysOf(aContributor(), 28)).toBe(20);
    expect(ticketDaysOf(aContributor(), 28)).toBe(20);
  });
});

describe("documentationDaysOf", () => {
  it("should read the working days of Confluence's own window, not of the range picked", () => {
    // given
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary)
      .withWeekdays(5)
      .withDocumentationDays(58)
      .build();

    // when / then
    expect(documentationDaysOf({ ...summary, workingTime }, 7)).toBe(58);
  });

  it("should take five days in seven for a row from an older backend", () => {
    // given / when / then
    expect(documentationDaysOf(aContributor(), 7)).toBe(5);
  });
});

describe("countedOutputOf", () => {
  it("should read what the backend held against the working days", () => {
    // given
    const summary = aContributor();
    const workingTime = WorkingTimeBuilder.of(summary).withCounted({ commits: 9 }).build();

    // when
    const counted = countedOutputOf({ ...summary, workingTime });

    // then
    expect(counted.commits).toBe(9);
    expect(counted.pullRequestsMerged).toBe(4);
  });

  it("should count everything on a row from an older backend", () => {
    // given
    const summary = aContributor({
      wakaTimeMetrics: WakaTimeMetricsBuilder.aDay().withSeconds(3600).build(),
      jiraMetrics: {
        window: { from: "2026-08-01", to: "2026-08-08" },
        issuesCreated: 0,
        issuesResolved: 6,
        interactions: EMPTY_JIRA_INTERACTIONS,
        storyPointsEstimated: null,
        storyPointsCompleted: null,
        cycleTime: null,
        leadTime: null,
        resolvedByType: EMPTY_JIRA_ISSUE_TYPES,
        reopened: 0,
      },
    });

    // when
    const counted = countedOutputOf(summary);

    // then
    expect(counted).toEqual({
      commits: 12,
      pullRequestsOpened: 5,
      pullRequestsMerged: 4,
      reviewsGiven: 3,
      linesOfCode: 300,
      changedFiles: 0,
      churnScope: { measured: 11, unmeasured: 1 },
      pipelineRuns: 8,
      codingSeconds: 3600,
      issuesResolved: 6,
    });
  });

  it("should leave what was never measured absent rather than counting it as nothing", () => {
    // given
    const { churnScope: _churnScope, ...olderStill } = aContributor();

    // when
    const counted = countedOutputOf(olderStill);

    // then
    expect(counted.codingSeconds).toBeNull();
    expect(counted.issuesResolved).toBeNull();
    expect(counted).not.toHaveProperty("churnScope");
  });
});

describe("describeWorkingDays", () => {
  const summary = aContributor();

  it("should say only the working days when nothing came off", () => {
    // given / when / then
    expect(describeWorkingDays(WorkingTimeBuilder.of(summary).withWeekdays(23).build())).toBe(
      "23 working days",
    );
    expect(describeWorkingDays(WorkingTimeBuilder.of(summary).withWeekdays(1).build())).toBe(
      "1 working day",
    );
  });

  it("should say what came off and how much of it", () => {
    // given
    const time = WorkingTimeBuilder.of(summary)
      .withWeekdays(23)
      .withHolidays(2)
      .withLeaveDays(4.5)
      .build();

    // when / then
    expect(describeWorkingDays(time)).toBe(
      "16.5 working days: 23 weekdays less 2 holidays and 4.5 days of leave",
    );
  });

  it("should name only the one that came off", () => {
    // given
    const holiday = WorkingTimeBuilder.of(summary).withWeekdays(5).withHolidays(1).build();
    const leave = WorkingTimeBuilder.of(summary).withWeekdays(5).withLeaveDays(5).build();

    // when / then
    expect(describeWorkingDays(holiday)).toBe("4 working days: 5 weekdays less 1 holiday");
    expect(describeWorkingDays(leave)).toBe("0 working days: 5 weekdays less 5 days of leave");
  });
});

describe("describeExtraDays", () => {
  const summary = aContributor();

  it("should have nothing to say when no day off was worked", () => {
    // given / when / then
    expect(describeExtraDays(WorkingTimeBuilder.of(summary).build())).toBeNull();
  });

  it("should say which way each day off went", () => {
    // given
    const counted = WorkingTimeBuilder.of(summary).withExtraDaysCounted(2).build();
    const leftOut = WorkingTimeBuilder.of(summary).withExtraDaysLeftOut(1).build();

    // when / then
    expect(describeExtraDays(counted)).toBe(
      "Work on 2 days off counts as extra, on top of a full week of work.",
    );
    expect(describeExtraDays(leftOut)).toBe(
      "Work on 1 day off is left out: it counts only on top of a full week of work.",
    );
  });

  it("should say both when one weekend was extra and another a swap", () => {
    // given
    const time = WorkingTimeBuilder.of(summary)
      .withExtraDaysCounted(1)
      .withExtraDaysLeftOut(2)
      .build();

    // when
    const said = describeExtraDays(time);

    // then
    expect(said).toContain("1 day off counts as extra");
    expect(said).toContain("2 days off is left out");
  });
});
