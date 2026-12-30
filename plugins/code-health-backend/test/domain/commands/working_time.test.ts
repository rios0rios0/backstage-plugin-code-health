import type {
  ClaudeMetrics,
  ContributorSummary,
  IdentitySource,
  IntegrationId,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { claudeTokenTotal } from "@rios0rios0/backstage-plugin-code-health-common";
import { GetContributorTrend } from "../../../src/domain/commands/get_contributor_trend";
import { ListContributorSummaries } from "../../../src/domain/commands/list_contributor_summaries";
import type { CodeHealthEvent } from "../../../src/domain/entities/code_health_event";
import { daysInRange, isWeekend, type Day } from "../../../src/domain/entities/day";
import type { TimeOffDay } from "../../../src/domain/entities/time_off";
import {
  aConfluenceContributorMetrics,
  aJiraContributorMetrics,
} from "../../builders/atlassian_contributor_metrics_builder";
import { DiscoveredRepositoryBuilder } from "../../builders/discovered_repository_builder";
import { EventBuilder } from "../../builders/event_builder";
import { WakaTimeMetricsBuilder } from "../../builders/wakatime_metrics_builder";
import { InMemoryCodeHealthStore } from "../../doubles/in_memory_code_health_store";

/** Four weeks from Monday the third of August 2026, looked at a fortnight later. */
const FOUR_WEEKS = {
  from: new Date("2026-08-03T00:00:00.000Z"),
  to: new Date("2026-08-31T00:00:00.000Z"),
};
const NOW = new Date("2026-09-14T12:00:00.000Z");
const now = () => NOW;

const JANE = "user:default/jane";
const OMAR = "user:default/omar";

const weekdaysIn = (first: Day, last: Day): Day[] =>
  daysInRange(first, last).filter((day) => !isWeekend(day));

const LEAVE: TimeOffDay = { leave: 1, holiday: false };
const HOLIDAY: TimeOffDay = { leave: 0, holiday: true };

const claudeDay = (day: Day, inputTokens: number): ClaudeMetrics => {
  const tokens = {
    inputTokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  };
  return { ...tokens, daily: [{ day, ...tokens }] };
};

/** A store holding two people, every account of theirs linked, and one repository. */
const aTeam = async () => {
  const store = new InMemoryCodeHealthStore();
  const repository = DiscoveredRepositoryBuilder.create()
    .withEntityRef("component:default/service")
    .withName("service")
    .build();
  await store.syncRepositories({ discovered: [repository], retentionDays: 365, now: NOW });

  for (const [name, entityRef] of [
    ["jane", JANE],
    ["omar", OMAR],
  ] as const) {
    for (const source of [
      "vcs",
      "wakatime",
      "jira",
      "confluence",
      "claude",
      "bamboohr",
    ] satisfies IdentitySource[]) {
      await store.saveIdentityLink({
        source,
        sourceKey: name,
        entityRef,
        origin: "manual",
        linkedBy: null,
        linkedAt: NOW,
      });
    }
  }

  const measure = <T>(
    source: IntegrationId,
    day: Day,
    name: string,
    payload: T,
    capturedAt = NOW,
  ) =>
    store.saveContributorMetrics({
      source,
      day,
      capturedAt,
      metrics: new Map([[name, payload]]),
    });

  return {
    store,
    repository,
    measure,
    coded: (name: string, day: Day, hours: number, capturedAt?: Date) =>
      measure(
        "wakatime",
        day,
        name,
        WakaTimeMetricsBuilder.aDay(day).withSeconds(hours * 3600).build(),
        capturedAt,
      ),
    away: async (name: string, days: readonly Day[], payload: TimeOffDay = LEAVE) => {
      for (const day of days) await measure("bamboohr", day, name, payload);
    },
    ingest: (events: readonly CodeHealthEvent[]) =>
      store.commitIngestion({
        repositoryId: repository.id,
        events,
        chunk: { repositoryId: repository.id, kinds: ["commit"], days: [], ingestedAt: NOW },
        status: "active",
        now: NOW,
      }),
    commitsBy: (name: string, days: readonly Day[], perDay = 1, hour = "10") =>
      days.flatMap((day) =>
        Array.from({ length: perDay }, (_unused, index) =>
          EventBuilder.commit()
            .withRepository(repository.id)
            .withActor(name)
            .withChurn(10, 2, 1)
            .at(`${day}T${hour}:${String(index).padStart(2, "0")}:00.000Z`)
            .build(),
        ),
      ),
  };
};

const rowOf = (rows: readonly ContributorSummary[], key: string): ContributorSummary => {
  const row = rows.find((candidate) => candidate.key === key);
  if (row === undefined) throw new Error(`nobody measured ${key}`);
  return row;
};

describe("working time on the contributors table", () => {
  it("should say how many days each person was expected to work and what came off them", async () => {
    // given
    const { store, ingest, commitsBy, away } = await aTeam();
    await ingest([
      ...commitsBy("jane", ["2026-08-04"]),
      ...commitsBy("omar", ["2026-08-04"]),
    ]);
    await away("jane", weekdaysIn("2026-08-10", "2026-08-21"));
    await away("jane", ["2026-08-24"], HOLIDAY);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    expect(rowOf(rows, JANE).workingTime).toEqual(
      expect.objectContaining({ workingDays: 9, weekdays: 20, holidays: 1, leaveDays: 10 }),
    );
    expect(rowOf(rows, OMAR).workingTime).toEqual(
      expect.objectContaining({ workingDays: 20, weekdays: 20, holidays: 0, leaveDays: 0 }),
    );
  });

  it("should keep a weekend in the figures of the row and out of what is counted", async () => {
    // given
    // The first week has a Wednesday with nothing to show, the second is full.
    const { store, ingest, commitsBy, measure } = await aTeam();
    await ingest([
      ...commitsBy(
        "jane",
        weekdaysIn("2026-08-03", "2026-08-14").filter((day) => day !== "2026-08-05"),
      ),
      ...commitsBy("jane", ["2026-08-08"], 3),
      ...commitsBy("jane", ["2026-08-15"], 2),
    ]);
    await measure(
      "wakatime",
      "2026-08-08",
      "jane",
      WakaTimeMetricsBuilder.aDay("2026-08-08").withSeconds(1800).build(),
    );
    await measure(
      "wakatime",
      "2026-08-15",
      "jane",
      WakaTimeMetricsBuilder.aDay("2026-08-15").withSeconds(600).build(),
    );
    await measure(
      "jira",
      "2026-08-08",
      "jane",
      aJiraContributorMetrics({ issuesCreated: 1, issuesResolved: 4 }),
    );
    await measure("jira", "2026-08-10", "jane", aJiraContributorMetrics({ issuesResolved: 1 }));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const row = rowOf(rows, JANE);
    expect(row.commits).toBe(14);
    expect(row.wakaTimeMetrics?.totalSeconds).toBe(2400);
    expect(row.jiraMetrics?.issuesResolved).toBe(5);
    expect(row.workingTime).toEqual(
      expect.objectContaining({ extraDaysCounted: 1, extraDaysLeftOut: 1 }),
    );
    expect(row.workingTime?.counted).toEqual({
      commits: 11,
      pullRequestsOpened: 0,
      pullRequestsMerged: 0,
      reviewsGiven: 0,
      linesOfCode: 88,
      changedFiles: 11,
      churnScope: { measured: 11, unmeasured: 0 },
      pipelineRuns: 0,
      codingSeconds: 600,
      issuesResolved: 1,
    });
  });

  it("should take every kind of work off, and not commits alone", async () => {
    // given
    // One of each on a Saturday, after a week with one day to show for it. The
    // commit carries no churn, which is a gap in the figures and not a zero.
    const { store, repository, ingest, commitsBy } = await aTeam();
    const onSaturday = (builder: EventBuilder) =>
      builder
        .withRepository(repository.id)
        .withActor("jane")
        .at("2026-08-08T10:00:00.000Z")
        .build();
    await ingest([
      ...commitsBy("jane", ["2026-08-04"]),
      onSaturday(EventBuilder.commit()),
      onSaturday(EventBuilder.pullRequest("open")),
      onSaturday(EventBuilder.pullRequest("merged")),
      onSaturday(EventBuilder.review("approved")),
      onSaturday(EventBuilder.build("succeeded")),
    ]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const { workingTime, ...row } = rowOf(rows, JANE);
    expect(row).toEqual(
      expect.objectContaining({
        commits: 2,
        pullRequestsOpened: 1,
        pullRequestsMerged: 1,
        reviewsGiven: 1,
        pipelineRuns: 1,
        churnScope: { measured: 1, unmeasured: 1 },
      }),
    );
    expect(workingTime?.counted).toEqual(
      expect.objectContaining({
        commits: 1,
        pullRequestsOpened: 0,
        pullRequestsMerged: 0,
        reviewsGiven: 0,
        pipelineRuns: 0,
        churnScope: { measured: 1, unmeasured: 0 },
      }),
    );
  });

  it("should leave a figure nobody measured unmeasured in what is counted too", async () => {
    // given
    const { store, ingest, commitsBy } = await aTeam();
    await ingest(commitsBy("jane", ["2026-08-04"]));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const counted = rowOf(rows, JANE).workingTime?.counted;
    expect(counted?.codingSeconds).toBeNull();
    expect(counted?.issuesResolved).toBeNull();
    expect(rowOf(rows, JANE).workingTime).toEqual(
      expect.objectContaining({ codingDays: null, ticketDays: null, documentationDays: null }),
    );
  });

  it("should not count a net loss of lines as a loss once a weekend is out", async () => {
    // given
    // A weekend added what the week deleted. Without the weekend the week is a
    // net deletion, which is work and not a negative amount of it.
    const { store, repository, ingest } = await aTeam();
    const churned = (day: Day, added: number, deleted: number) =>
      EventBuilder.commit()
        .withRepository(repository.id)
        .withActor("jane")
        .withChurn(added, deleted, 1)
        .at(`${day}T10:00:00.000Z`)
        .build();
    await ingest([churned("2026-08-04", 0, 40), churned("2026-08-08", 100, 0)]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    expect(rowOf(rows, JANE).linesOfCode).toBe(60);
    expect(rowOf(rows, JANE).workingTime?.counted.linesOfCode).toBe(0);
  });

  it("should give a weekend the same answer in a range that opens on it", async () => {
    // given
    // Whether a Saturday counts is about the five days before it, and those are
    // outside the range asked about.
    const { store, ingest, commitsBy } = await aTeam();
    await ingest([
      ...commitsBy("jane", weekdaysIn("2026-08-03", "2026-08-07")),
      ...commitsBy("jane", ["2026-08-08"]),
      ...commitsBy("omar", ["2026-08-08"]),
    ]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run({
      from: new Date("2026-08-08T00:00:00.000Z"),
      to: new Date("2026-08-12T00:00:00.000Z"),
    });

    // then
    // None of the week before reaches the row itself.
    expect(rowOf(rows, JANE).commits).toBe(1);
    expect(rowOf(rows, JANE).workingTime).toEqual(
      expect.objectContaining({ workingDays: 2, extraDaysCounted: 1, extraDaysLeftOut: 0 }),
    );
    expect(rowOf(rows, OMAR).workingTime?.extraDaysLeftOut).toBe(1);
  });

  it("should give a long leave the same answer in a range that opens in the middle of it", async () => {
    // given
    // Opened and merged while she was away for three weeks. In the last of
    // them alone, the leave must not look as if it began after the opening.
    const { store, repository, ingest, away } = await aTeam();
    await away("jane", weekdaysIn("2026-08-03", "2026-08-21"));
    await ingest([
      EventBuilder.pullRequest("merged")
        .withRepository(repository.id)
        .withActor("jane")
        .withPayload({ pullRequestId: 7, createdAt: "2026-08-04T09:00:00.000Z" })
        .at("2026-08-19T10:00:00.000Z")
        .build(),
    ]);
    const command = new ListContributorSummaries({ store, now });

    // when
    const wide = await command.run(FOUR_WEEKS);
    const narrow = await command.run({
      from: new Date("2026-08-17T00:00:00.000Z"),
      to: new Date("2026-08-22T00:00:00.000Z"),
    });

    // then
    expect(rowOf(wide, JANE).workingTime?.counted.pullRequestsMerged).toBe(0);
    expect(rowOf(narrow, JANE).workingTime?.counted.pullRequestsMerged).toBe(0);
    expect(rowOf(narrow, JANE).pullRequestsMerged).toBe(1);
  });

  it("should hold nothing from outside a range that opens and closes inside a day", async () => {
    // given
    // A rolling week asked for at two on a Wednesday afternoon. Whole weeks are
    // read around it, and nothing of them may reach the row.
    const { store, ingest, commitsBy } = await aTeam();
    await ingest([
      ...commitsBy("jane", ["2026-08-05", "2026-08-12"], 1, "10"),
      ...commitsBy("jane", ["2026-08-05", "2026-08-12"], 1, "14"),
    ]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run({
      from: new Date("2026-08-05T14:00:00.000Z"),
      to: new Date("2026-08-12T14:00:00.000Z"),
    });

    // then
    // The commit at the opening instant is in, the one at the closing is not.
    const row = rowOf(rows, JANE);
    expect(row.commits).toBe(2);
    expect(row.workingTime?.counted.commits).toBe(2);
    expect(row.workingTime?.workingDays).toBe(5);
  });

  it.each([
    // Today has a row as well, for the little of it that had passed.
    { read: "in the morning", at: "2026-08-05T11:30:00.000Z", days: 1, counted: 1 },
    // Today is in it, for as much of a working day as it has been so far.
    { read: "in the afternoon", at: "2026-08-05T13:00:00.000Z", days: 1.6667, counted: 2 },
    { read: "the evening before", at: "2026-08-04T22:00:00.000Z", days: 1, counted: 1 },
    { read: "the morning before", at: "2026-08-04T03:00:00.000Z", days: 0, counted: 0 },
  ])(
    "should hold coding time and tickets against the days they were read for, $read",
    async ({ at, days, counted }) => {
      // given
      // The last twenty-four hours, asked for on a Wednesday afternoon. Both
      // are stored a day at a time, so all of Tuesday's are in the answer.
      const { store, coded, measure } = await aTeam();
      const readAt = new Date(at);
      for (const day of ["2026-08-04", "2026-08-05"] satisfies Day[]) {
        if (readAt < new Date(day)) continue;
        await coded("jane", day, 4, readAt);
        await measure("jira", day, "jane", aJiraContributorMetrics({ issuesResolved: 1 }), readAt);
      }
      const afternoon = new Date("2026-08-05T16:00:00.000Z");

      // when
      const rows = await new ListContributorSummaries({ store, now: () => afternoon }).run({
        from: new Date("2026-08-04T16:00:00.000Z"),
        to: afternoon,
      });

      // then
      // What a morning held goes with the morning: against no day of its own,
      // it would raise the average of the day before.
      const { workingTime } = rowOf(rows, JANE);
      expect(workingTime).toEqual(
        expect.objectContaining({ workingDays: 1, codingDays: days, ticketDays: days }),
      );
      expect(workingTime?.counted).toEqual(
        expect.objectContaining({ codingSeconds: counted * 4 * 3600, issuesResolved: counted }),
      );
    },
  );

  it("should take a morning's coding for proof of a day it is not counted in", async () => {
    // given
    // The passes stopped at nine on the Friday. What had been coded by then is
    // no measure of that day, and still says that she was in.
    const { store, ingest, commitsBy, coded } = await aTeam();
    await ingest(commitsBy("jane", [...weekdaysIn("2026-08-03", "2026-08-06"), "2026-08-08"]));
    await coded("jane", "2026-08-07", 1, new Date("2026-08-07T09:00:00.000Z"));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const { workingTime } = rowOf(rows, JANE);
    expect(workingTime).toEqual(
      expect.objectContaining({ codingDays: 0, extraDaysCounted: 1, extraDaysLeftOut: 0 }),
    );
    expect(workingTime?.counted).toEqual(
      expect.objectContaining({ commits: 5, codingSeconds: 0 }),
    );
  });

  it("should count a Saturday's coding and tickets however early they were read", async () => {
    // given
    // The passes stopped at eleven on the Saturday, after a full week. A day off
    // adds nothing to divide by, so there is no reason to wait for its evening.
    const { store, coded, measure } = await aTeam();
    const saturday = new Date("2026-08-08T11:00:00.000Z");
    for (const day of weekdaysIn("2026-08-03", "2026-08-07")) await coded("jane", day, 6, saturday);
    await coded("jane", "2026-08-08", 3, saturday);
    const resolved = aJiraContributorMetrics({
      issuesResolved: 1,
      interactions: { comments: null, worklogEntries: null, transitions: 1, truncatedIssues: 0 },
    });
    await measure("jira", "2026-08-08", "jane", resolved, saturday);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const { workingTime } = rowOf(rows, JANE);
    expect(workingTime).toEqual(
      expect.objectContaining({ codingDays: 5, ticketDays: 5, extraDaysCounted: 1 }),
    );
    expect(workingTime?.counted).toEqual(
      expect.objectContaining({ codingSeconds: 33 * 3600, issuesResolved: 1 }),
    );
  });

  it("should count all of a day that one of somebody's two accounts was read for", async () => {
    // given
    // Her first account left the dashboard on the Wednesday morning, and the one
    // that replaced it was read that night.
    const { store, coded } = await aTeam();
    await store.saveIdentityLink({
      source: "wakatime",
      sourceKey: "jane-before",
      entityRef: JANE,
      origin: "manual",
      linkedBy: null,
      linkedAt: NOW,
    });
    await coded("jane-before", "2026-08-05", 2, new Date("2026-08-05T09:00:00.000Z"));
    await coded("jane", "2026-08-05", 5, new Date("2026-08-05T22:00:00.000Z"));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    const { workingTime } = rowOf(rows, JANE);
    expect(workingTime?.codingDays).toBe(1);
    expect(workingTime?.counted.codingSeconds).toBe(7 * 3600);
  });

  it("should not hold a weekend's coding against the first seconds of a Monday", async () => {
    // given
    // A pass at midnight, in a range that opens on the Sunday: three hours on
    // top of a full week, and a working day that had just begun.
    const { store, coded } = await aTeam();
    const midnight = new Date("2026-08-10T00:00:20.000Z");
    for (const day of weekdaysIn("2026-08-03", "2026-08-07")) {
      await coded("jane", day, 6, midnight);
    }
    await coded("jane", "2026-08-09", 3, midnight);
    await coded("jane", "2026-08-10", 0, midnight);
    const morning = new Date("2026-08-10T10:00:00.000Z");

    // when
    const rows = await new ListContributorSummaries({ store, now: () => morning }).run({
      from: new Date("2026-08-09T10:00:00.000Z"),
      to: morning,
    });

    // then
    const { workingTime } = rowOf(rows, JANE);
    expect(workingTime?.counted.codingSeconds).toBe(3 * 3600);
    expect(workingTime).toEqual(
      expect.objectContaining({ workingDays: 0.4167, codingDays: 0 }),
    );
  });

  it("should hold coding time against no day from before WakaTime was read", async () => {
    // given
    // WakaTime was switched on in the last of the four weeks, in which she had
    // a day of leave. It has a row for every day since, coded on or not.
    const { store, coded, away } = await aTeam();
    for (const day of daysInRange("2026-08-24", "2026-08-30")) {
      await coded("jane", day, day === "2026-08-26" ? 6 : 0);
    }
    await away("jane", ["2026-08-04", "2026-08-25"]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    expect(rowOf(rows, JANE).workingTime).toEqual(
      expect.objectContaining({ workingDays: 18, codingDays: 4 }),
    );
  });

  it("should hold somebody to the days WakaTime was read for them, not for the team", async () => {
    // given
    // Omar is on the dashboard for all four weeks. Jane was taken off it on the
    // evening of the second Wednesday, and put back for the last week.
    const { store, coded } = await aTeam();
    for (const day of daysInRange("2026-08-03", "2026-08-30")) await coded("omar", day, 4);
    for (const day of daysInRange("2026-08-03", "2026-08-12")) {
      await coded("jane", day, 4, new Date("2026-08-12T22:00:00.000Z"));
    }
    for (const day of daysInRange("2026-08-24", "2026-08-30")) await coded("jane", day, 4);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    expect(rowOf(rows, OMAR).workingTime?.codingDays).toBe(20);
    expect(rowOf(rows, JANE).workingTime).toEqual(
      expect.objectContaining({ workingDays: 20, codingDays: 13 }),
    );
  });

  it("should divide documentation by the working days of Confluence's own window", async () => {
    // given
    // Confluence describes a trailing window of its own, here the whole of July
    // for a range that opens in August, and the leave in July comes off it.
    const { store, measure, away } = await aTeam();
    await measure(
      "confluence",
      "2026-08-10",
      "jane",
      aConfluenceContributorMetrics({
        window: { from: "2026-07-01T00:00:00.000Z", to: "2026-08-01T00:00:00.000Z" },
        pagesCreated: 2,
      }),
    );
    await away("jane", weekdaysIn("2026-07-06", "2026-07-10"));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    // Twenty-three weekdays in July less five of leave.
    expect(rowOf(rows, JANE).workingTime?.documentationDays).toBe(18);
    expect(rowOf(rows, JANE).workingTime?.leaveDays).toBe(0);
  });

  it("should not say anything about the working time of a read of one repository", async () => {
    // given
    // Its events cannot tell a weekday missed from one spent elsewhere.
    const { store, repository, ingest, commitsBy } = await aTeam();
    await ingest(commitsBy("jane", ["2026-08-04"]));

    // when
    const rows = await new ListContributorSummaries({ store, now }).run({
      ...FOUR_WEEKS,
      repositoryId: repository.id,
    });

    // then
    expect(rowOf(rows, JANE).workingTime).toBeUndefined();
  });

  it("should not give somebody a row for having been away", async () => {
    // given
    const { store, away } = await aTeam();
    await away("jane", ["2026-08-04"]);

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);

    // then
    expect(rows).toEqual([]);
  });

  it("should hold nobody to the days still to come", async () => {
    // given
    const { store, ingest, commitsBy } = await aTeam();
    await ingest(commitsBy("jane", ["2026-08-04"]));

    // when
    const rows = await new ListContributorSummaries({
      store,
      now: () => new Date("2026-08-06T00:00:00.000Z"),
    }).run(FOUR_WEEKS);

    // then
    expect(rowOf(rows, JANE).workingTime?.workingDays).toBe(3);
  });
});

describe("working time on a person's page", () => {
  it("should score a month with a fortnight off like one without, at the same pace", async () => {
    // given
    const { store, ingest, commitsBy, away } = await aTeam();
    await away("jane", weekdaysIn("2026-08-17", "2026-08-28"));
    await ingest([
      ...commitsBy("jane", weekdaysIn("2026-08-03", "2026-08-14"), 2),
      ...commitsBy("omar", weekdaysIn("2026-08-03", "2026-08-28"), 2),
    ]);

    // when
    const trends = new GetContributorTrend({ store, now });
    const [jane, omar] = await Promise.all(
      [JANE, OMAR].map((key) => trends.run({ key, ...FOUR_WEEKS, bucket: "week" })),
    );

    // then
    expect(jane?.summary?.commits).toBe(20);
    expect(omar?.summary?.commits).toBe(40);
    expect(jane?.score?.value).toBe(50);
    expect(omar?.score?.value).toBe(50);
    // The team works two commits a working day, whoever was away for some.
    expect(jane?.fleet.commits).toBeCloseTo(2, 10);
    expect(jane?.fleet.workingDays).toBe(30);
  });

  it("should score a weekend on top of a full week and not one in place of a day", async () => {
    // given
    // Both did six commits in one week. Jane worked all of it and Saturday too;
    // Omar took Wednesday off without telling anybody and came in on Saturday.
    const { store, ingest, commitsBy } = await aTeam();
    const week = weekdaysIn("2026-08-03", "2026-08-07");
    await ingest([
      ...commitsBy("jane", [...week, "2026-08-08"]),
      ...commitsBy("omar", week.filter((day) => day !== "2026-08-05")),
      ...commitsBy("omar", ["2026-08-08"], 2),
    ]);

    // when
    const trends = new GetContributorTrend({ store, now });
    const [jane, omar] = await Promise.all(
      [JANE, OMAR].map((key) =>
        trends.run({
          key,
          from: new Date("2026-08-03T00:00:00.000Z"),
          to: new Date("2026-08-10T00:00:00.000Z"),
          bucket: "week",
        }),
      ),
    );

    // then
    expect(jane?.summary?.commits).toBe(6);
    expect(omar?.summary?.commits).toBe(6);
    // Six and four over ten days is one a day, and twice that is full marks:
    // 1.2 a day against two is sixty, and 0.8 is forty.
    const commits = (trend: typeof jane) =>
      trend?.score?.components.find((component) => component.id === "commits")?.normalized;
    expect(commits(jane)).toBeCloseTo(0.6, 10);
    expect(commits(omar)).toBeCloseTo(0.4, 10);
    // The one week the chart draws says what the headline says.
    expect(commits(jane)).toBe(
      jane?.points[0]?.score.components.find((component) => component.id === "commits")
        ?.normalized,
    );
  });

  it("should say of every point whether it was a working day, quiet or not", async () => {
    // given
    // Thursday worked, Friday quiet at work, a weekend, Monday away.
    const { store, ingest, commitsBy, away } = await aTeam();
    await ingest(commitsBy("jane", ["2026-08-06"]));
    await away("jane", ["2026-08-10"]);

    // when
    const trend = await new GetContributorTrend({ store, now }).run({
      key: JANE,
      from: new Date("2026-08-06T00:00:00.000Z"),
      to: new Date("2026-08-11T00:00:00.000Z"),
      bucket: "day",
    });

    // then
    expect(
      trend.points.map(({ day, summary, score }) => [
        day,
        summary.workingTime?.workingDays,
        score.value === null,
      ]),
    ).toEqual([
      ["2026-08-06", 1, false],
      ["2026-08-07", 1, true],
      ["2026-08-08", 0, true],
      ["2026-08-09", 0, true],
      ["2026-08-10", 0, true],
    ]);
  });

  it("should carry the same row as the table for the same window", async () => {
    // given
    // One of everything: leave, a holiday, a weekend that counts and one that
    // does not, coding time, tickets and pages.
    const { store, ingest, commitsBy, away, measure } = await aTeam();
    await ingest([
      ...commitsBy("jane", weekdaysIn("2026-08-03", "2026-08-07"), 2),
      ...commitsBy("jane", ["2026-08-08", "2026-08-15", "2026-08-18"], 3),
      ...commitsBy("omar", weekdaysIn("2026-08-03", "2026-08-28")),
    ]);
    await away("jane", weekdaysIn("2026-08-24", "2026-08-28"));
    await away("jane", ["2026-08-17"], HOLIDAY);
    await measure(
      "wakatime",
      "2026-08-15",
      "jane",
      WakaTimeMetricsBuilder.aDay("2026-08-15").withSeconds(900).build(),
    );
    await measure("jira", "2026-08-12", "jane", aJiraContributorMetrics({ issuesResolved: 2 }));
    await measure("confluence", "2026-08-20", "jane", aConfluenceContributorMetrics());

    // when
    const rows = await new ListContributorSummaries({ store, now }).run(FOUR_WEEKS);
    const trend = await new GetContributorTrend({ store, now }).run({
      key: JANE,
      ...FOUR_WEEKS,
      bucket: "week",
    });

    // then
    expect(trend.summary).toEqual(rowOf(rows, JANE));
    expect(trend.summary?.workingTime).toEqual(
      expect.objectContaining({
        workingDays: 14,
        extraDaysCounted: 1,
        extraDaysLeftOut: 1,
      }),
    );
  });

  it("should add up to the row above it, point by point", async () => {
    // given
    const { store, ingest, commitsBy, away } = await aTeam();
    await ingest([
      ...commitsBy("jane", weekdaysIn("2026-08-03", "2026-08-14")),
      ...commitsBy("jane", ["2026-08-08", "2026-08-22"]),
    ]);
    await away("jane", weekdaysIn("2026-08-24", "2026-08-26"));

    // when
    const trend = await new GetContributorTrend({ store, now }).run({
      key: JANE,
      ...FOUR_WEEKS,
      bucket: "week",
    });

    // then
    const total = (pick: (summary: ContributorSummary) => number | undefined) =>
      trend.points.reduce((sum, { summary }) => sum + (pick(summary) ?? 0), 0);
    expect(trend.points).toHaveLength(4);
    expect(total((summary) => summary.commits)).toBe(12);
    expect(total(({ workingTime }) => workingTime?.workingDays)).toBe(17);
    expect(total(({ workingTime }) => workingTime?.counted.commits)).toBe(11);
    // The first Saturday came on top of a full week, the third week had none.
    expect(
      trend.points.map(({ summary: { workingTime } }) => [
        workingTime?.extraDaysCounted,
        workingTime?.extraDaysLeftOut,
      ]),
    ).toEqual([
      [1, 0],
      [0, 0],
      [0, 1],
      [0, 0],
    ]);
    expect(trend.summary?.workingTime?.workingDays).toBe(17);
    expect(trend.summary?.workingTime?.counted.commits).toBe(11);
  });

  it("should cut the first and the last week of the chart where the range does", async () => {
    // given
    // From a Wednesday to a Wednesday, with an hour of coding every single day.
    const { store, measure } = await aTeam();
    for (const day of daysInRange("2026-08-03", "2026-08-23")) {
      await measure(
        "wakatime",
        day,
        "jane",
        WakaTimeMetricsBuilder.aDay(day).withSeconds(3600).build(),
      );
    }

    // when
    const trend = await new GetContributorTrend({ store, now }).run({
      key: JANE,
      from: new Date("2026-08-05T00:00:00.000Z"),
      to: new Date("2026-08-20T00:00:00.000Z"),
      bucket: "week",
    });

    // then
    expect(
      trend.points.map(({ day, summary }) => [
        day,
        (summary.wakaTimeMetrics?.totalSeconds ?? 0) / 3600,
        summary.workingTime?.workingDays,
      ]),
    ).toEqual([
      ["2026-08-03", 5, 3],
      ["2026-08-10", 7, 5],
      ["2026-08-17", 3, 3],
    ]);
  });

  it("should say when somebody nobody measured was expected all the same", async () => {
    // given
    const { store, away } = await aTeam();
    await away("jane", ["2026-08-04"]);

    // when
    const trend = await new GetContributorTrend({ store, now }).run({
      key: JANE,
      from: new Date("2026-08-03T00:00:00.000Z"),
      to: new Date("2026-08-05T00:00:00.000Z"),
      bucket: "day",
    });

    // then
    expect(trend.summary).toBeNull();
    expect(trend.points.map(({ summary }) => summary.workingTime?.workingDays)).toEqual([1, 0]);
  });

  describe("in the time zone people work in", () => {
    const timeZone = "America/New_York";
    /** The first week of August as New York has it: four hours behind UTC. */
    const WEEK = {
      from: new Date("2026-08-03T04:00:00.000Z"),
      to: new Date("2026-08-10T04:00:00.000Z"),
    };

    it("should file an evening's work under the day it was done on", async () => {
      // given
      // Ten in the evening on Friday, which is Saturday in UTC.
      const { store, ingest, commitsBy } = await aTeam();
      await ingest(commitsBy("jane", ["2026-08-08"], 1, "02"));

      // when
      const run = (options: { timeZone?: string }) =>
        new GetContributorTrend({ store, now, ...options }).run({
          key: JANE,
          ...WEEK,
          bucket: "day",
        });
      const [there, inUtc] = [await run({ timeZone }), await run({})];

      // then
      const busyDays = (trend: typeof there) =>
        trend.points.filter(({ summary }) => summary.commits > 0).map(({ day }) => day);
      expect(busyDays(there)).toEqual(["2026-08-07"]);
      expect(there.summary?.workingTime?.extraDaysLeftOut).toBe(0);
      expect(busyDays(inUtc)).toEqual(["2026-08-08"]);
      expect(inUtc.summary?.workingTime?.extraDaysLeftOut).toBe(1);
    });

    it("should hold the days of the week asked about and no part of another", async () => {
      // given
      // Coding time is dated by the day, and the range ends four hours into the
      // tenth in UTC without holding any of it in New York.
      const { store, measure } = await aTeam();
      for (const day of ["2026-08-02", "2026-08-03", "2026-08-09", "2026-08-10"]) {
        await measure(
          "wakatime",
          day,
          "jane",
          WakaTimeMetricsBuilder.aDay(day).withSeconds(60).build(),
        );
      }

      // when
      const trend = await new GetContributorTrend({ store, now, timeZone }).run({
        key: JANE,
        ...WEEK,
        bucket: "day",
      });
      const rows = await new ListContributorSummaries({ store, now, timeZone }).run(WEEK);

      // then
      expect(trend.points.map(({ day }) => day)).toEqual(daysInRange("2026-08-03", "2026-08-09"));
      expect(trend.summary?.wakaTimeMetrics?.totalSeconds).toBe(120);
      expect(trend.summary?.workingTime?.workingDays).toBe(5);
      expect(rowOf(rows, JANE)).toEqual(trend.summary);
    });

    it("should not lose the newest pages, which are dated in UTC, of an evening", async () => {
      // given
      // Nine in the evening on Monday, which UTC already calls Tuesday, and the
      // only pass there has been filed what it read under Tuesday.
      const { store, measure } = await aTeam();
      await measure(
        "confluence",
        "2026-08-11",
        "jane",
        aConfluenceContributorMetrics({ pagesCreated: 2 }),
      );
      const evening = {
        from: new Date("2026-08-04T01:00:00.000Z"),
        to: new Date("2026-08-11T01:00:00.000Z"),
      };

      // when
      const rows = await new ListContributorSummaries({ store, now, timeZone }).run(evening);
      const trend = await new GetContributorTrend({ store, now, timeZone }).run({
        key: JANE,
        ...evening,
        bucket: "day",
      });

      // then
      expect(rowOf(rows, JANE).confluenceMetrics?.pagesCreated).toBe(2);
      expect(trend.summary).toEqual(rowOf(rows, JANE));
    });

    it("should hold nobody to a day WakaTime was not asked about", async () => {
      // given
      // Thirteen hours ahead of UTC. A pass at half past twelve on Wednesday
      // runs on what UTC calls Tuesday, the last day it asks WakaTime for.
      const { store, coded } = await aTeam();
      await coded("jane", "2026-08-04", 8, new Date("2026-08-04T23:30:00.000Z"));
      const evening = new Date("2026-08-05T07:00:00.000Z");

      // when
      const rows = await new ListContributorSummaries({
        store,
        now: () => evening,
        timeZone: "Pacific/Tongatapu",
      }).run({ from: new Date("2026-08-04T07:00:00.000Z"), to: evening });

      // then
      expect(rowOf(rows, JANE).workingTime).toEqual(
        expect.objectContaining({ workingDays: 1, codingDays: 1 }),
      );
    });

    it.each([
      {
        // Behind UTC, the week runs into a date that is none of its days.
        zone: "America/New_York",
        week: { from: "2026-08-03T04:00:00.000Z", to: "2026-08-10T04:00:00.000Z" },
        perDay: [100, 100, 100, 100, 100, 100, 200],
      },
      {
        // Ahead of it, the week opens on one.
        zone: "Asia/Kolkata",
        week: { from: "2026-08-02T18:30:00.000Z", to: "2026-08-09T18:30:00.000Z" },
        perDay: [200, 100, 100, 100, 100, 100, 100],
      },
    ])(
      "should lose no report dated in UTC at either end of a week in $zone",
      async ({ zone, week, perDay }) => {
        // given
        // Claude reports by the day in UTC, and this week touches eight of them.
        const { store, measure } = await aTeam();
        for (const day of daysInRange("2026-08-01", "2026-08-11")) {
          await measure("claude", day, "jane", claudeDay(day, 100));
        }

        // when
        const trend = await new GetContributorTrend({ store, now, timeZone: zone }).run({
          key: JANE,
          from: new Date(week.from),
          to: new Date(week.to),
          bucket: "day",
        });

        // then
        const tokens = (summary: ContributorSummary | null | undefined) =>
          summary?.claudeMetrics ? claudeTokenTotal(summary.claudeMetrics) : 0;
        expect(tokens(trend.summary)).toBe(800);
        expect(trend.points.map(({ summary }) => tokens(summary))).toEqual(perDay);
      },
    );
  });
});
