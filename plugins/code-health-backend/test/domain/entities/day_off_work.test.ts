import type { CodeHealthEvent } from "../../../src/domain/entities/code_health_event";
import { weighDaysOff, type DayOffWorkInput } from "../../../src/domain/entities/day_off_work";
import type { IdentityRef } from "../../../src/domain/entities/identity";
import { LocalDays } from "../../../src/domain/entities/local_days";
import { PersonDirectory } from "../../../src/domain/entities/person_directory";
import type { TimeOffDay } from "../../../src/domain/entities/time_off";
import { WorkingCalendar } from "../../../src/domain/entities/working_calendar";
import { aJiraContributorMetrics } from "../../builders/atlassian_contributor_metrics_builder";
import { EventBuilder } from "../../builders/event_builder";
import { WakaTimeMetricsBuilder } from "../../builders/wakatime_metrics_builder";

/**
 * One week of August 2026, Monday to Sunday, looked at a month later. Every
 * test is about what became of the work done outside its five weekdays.
 */
const MONDAY = "2026-08-03";
const TUESDAY = "2026-08-04";
const WEDNESDAY = "2026-08-05";
const THURSDAY = "2026-08-06";
const FRIDAY = "2026-08-07";
const SATURDAY = "2026-08-08";
const SUNDAY = "2026-08-09";
const WEEKDAYS = [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY];
const LATER = new Date("2026-09-10T12:00:00.000Z");

const JANE = "user:default/jane";
const JANES_ACCOUNTS: readonly IdentityRef[] = [
  { source: "vcs", sourceKey: "jane@example.com" },
  { source: "vcs", sourceKey: "jane" },
  { source: "wakatime", sourceKey: "jane" },
  { source: "jira", sourceKey: "jane-on-jira" },
  { source: "bamboohr", sourceKey: "42" },
];
const BOT: IdentityRef = { source: "vcs", sourceKey: "bot@example.com" };

const people = new PersonDirectory({
  links: JANES_ACCOUNTS.map((account) => ({
    ...account,
    entityRef: JANE,
    origin: "manual",
    linkedBy: null,
    linkedAt: LATER,
  })),
  identities: [],
  exclusions: [{ ...BOT, reason: "automated-bot", excludedBy: null, excludedAt: LATER }],
});

const weigh = ({
  timeOff = {},
  now = LATER,
  ...input
}: Partial<DayOffWorkInput> & {
  timeOff?: Readonly<Record<string, Partial<TimeOffDay>>>;
  now?: Date;
}) =>
  weighDaysOff({
    events: [],
    wakaTime: [],
    jira: [],
    calendar: new WorkingCalendar({
      timeOff: Object.entries(timeOff).map(([day, payload]) => ({
        day,
        contributorKey: "42",
        capturedAt: LATER,
        payload: { leave: 0, holiday: false, ...payload },
      })),
      people,
      timeZone: "UTC",
      now,
    }),
    // Two weeks before and one after, for the leave that runs past the week.
    days: new LocalDays("2026-07-20", "2026-08-16", "UTC"),
    people,
    defaultBranches: new Map([["repository-1", "main"]]),
    ...input,
  });

const by = (builder: EventBuilder, day: string, actor = "jane@example.com"): EventBuilder =>
  builder.withActor(actor).at(`${day}T10:00:00.000Z`);

const commitOn = (day: string): CodeHealthEvent => by(EventBuilder.commit(), day).build();
const commitsOn = (days: readonly string[]): CodeHealthEvent[] => days.map(commitOn);
const without = (...missed: string[]): string[] =>
  WEEKDAYS.filter((day) => !missed.includes(day));

const LEAVE = { leave: 1 };
const HOLIDAY = { holiday: true };

describe("weighDaysOff", () => {
  describe("when somebody worked every working day of the week", () => {
    it("should count the weekend on top", () => {
      // given
      const weekend = commitsOn([SATURDAY, SUNDAY]);

      // when
      const work = weigh({ events: [...commitsOn(WEEKDAYS), ...weekend] });

      // then
      expect(work.leftOut.events).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toEqual([
        { day: SATURDAY, counted: true },
        { day: SUNDAY, counted: true },
      ]);
    });

    it("should count a holiday they worked, with the rest of its week worked too", () => {
      // given
      const events = commitsOn(WEEKDAYS);

      // when
      const work = weigh({ events, timeOff: { [WEDNESDAY]: HOLIDAY } });

      // then
      expect(work.leftOut.events).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: WEDNESDAY, counted: true }]);
    });

    it("should not call a day they had off a day they missed", () => {
      // given
      // Leave on Wednesday, half of Thursday off with nothing to show for the
      // other half, and all the rest of the week worked.
      const events = commitsOn([...without(WEDNESDAY, THURSDAY), SATURDAY]);

      // when
      const work = weigh({
        events,
        timeOff: { [WEDNESDAY]: LEAVE, [THURSDAY]: { leave: 0.5 } },
      });

      // then
      expect(work.leftOut.events).toEqual([]);
    });

    it("should not call a day missed before it is over", () => {
      // given
      // Friday noon: Monday's holiday was worked, and Friday has yet to be.
      const events = commitsOn(without(FRIDAY));

      // when
      const work = weigh({
        events,
        timeOff: { [MONDAY]: HOLIDAY },
        now: new Date(`${FRIDAY}T12:00:00.000Z`),
      });

      // then
      expect(work.leftOut.events).toEqual([]);
    });
  });

  describe("when a working day passed with nothing to show", () => {
    it("should leave the weekend out, as standing in for it", () => {
      // given
      const saturday = commitOn(SATURDAY);

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), saturday] });

      // then
      expect(work.leftOut.events).toEqual([saturday]);
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SATURDAY, counted: false }]);
    });

    it("should leave everything done that weekend out, whichever account did it", () => {
      // given
      const coding = {
        day: SATURDAY,
        contributorKey: "jane",
        capturedAt: LATER,
        payload: WakaTimeMetricsBuilder.aDay(SATURDAY).withSeconds(3600).build(),
      };
      const ticket = {
        day: SUNDAY,
        contributorKey: "jane-on-jira",
        capturedAt: LATER,
        payload: aJiraContributorMetrics({
          issuesResolved: 1,
          interactions: {
            comments: null,
            worklogEntries: null,
            transitions: 1,
            truncatedIssues: 0,
          },
        }),
      };

      // when
      const work = weigh({
        events: commitsOn(without(WEDNESDAY)),
        wakaTime: [coding],
        jira: [ticket],
      });

      // then
      expect(work.leftOut).toEqual({ events: [], wakaTime: [coding], jira: [ticket] });
    });

    it("should judge each week by its own days", () => {
      // given
      // A full week, then one with its Monday missed.
      const nextWeek = ["2026-08-11", "2026-08-12", "2026-08-13", "2026-08-14"];
      const nextSaturday = commitOn("2026-08-15");

      // when
      const work = weigh({
        events: [...commitsOn([...WEEKDAYS, SATURDAY, ...nextWeek]), nextSaturday],
      });

      // then
      expect(work.leftOut.events).toEqual([nextSaturday]);
      expect(work.workedDaysOff.get(JANE)).toEqual([
        { day: SATURDAY, counted: true },
        { day: "2026-08-15", counted: false },
      ]);
    });
  });

  it("should leave out work done in a week that was off from end to end", () => {
    // given
    const wednesday = commitOn(WEDNESDAY);

    // when
    const work = weigh({
      events: [wednesday],
      timeOff: Object.fromEntries(WEEKDAYS.map((day) => [day, LEAVE])),
    });

    // then
    expect(work.leftOut.events).toEqual([wednesday]);
    expect(work.workedDaysOff.get(JANE)).toEqual([{ day: WEDNESDAY, counted: false }]);
  });

  describe("what proves a working day", () => {
    const onWednesday = (builder: EventBuilder) => by(builder, WEDNESDAY).build();

    it.each([
      ["a pull request opened", EventBuilder.pullRequest("open")],
      ["a pull request merged", EventBuilder.pullRequest("merged")],
      ["a review", EventBuilder.review("approved")],
      [
        "a run of their branch on Azure DevOps",
        EventBuilder.build("failed").withPayload({ sourceBranch: "refs/pull/7/merge" }),
      ],
      [
        "a run of their branch on GitHub",
        EventBuilder.build("succeeded").withPayload({ branch: "feat/something" }),
      ],
      [
        "a run they asked for under another account of theirs",
        EventBuilder.build("succeeded").withPayload({
          branch: "feat/something",
          requestedBy: "Jane",
        }),
      ],
    ])("should take %s", (_what, builder) => {
      // given
      const events = [
        ...commitsOn([...without(WEDNESDAY), SATURDAY]),
        onWednesday(builder),
      ];

      // when / then
      expect(weigh({ events }).leftOut.events).toEqual([]);
    });

    it.each([
      ["the default branch on Azure DevOps", { sourceBranch: "refs/heads/main" }],
      ["the default branch on GitHub", { branch: "main" }],
      ["a tag", { sourceBranch: "refs/tags/1.2.3" }],
      // GitHub names a tag the way it names a branch.
      ["a tag somebody else put on their commit", { branch: "1.2.3", requestedBy: "omar" }],
      ["their branch that somebody else started", { branch: "feat/x", requestedBy: "omar" }],
      ["their branch that nobody is named for", { branch: "feat/x", requestedBy: null }],
      ["a branch the provider did not name", {}],
    ])("should not take a run of %s, which nobody has to be there for", (_what, payload) => {
      // given
      const saturday = commitOn(SATURDAY);
      const events = [
        ...commitsOn(without(WEDNESDAY)),
        onWednesday(EventBuilder.build("succeeded").withPayload(payload)),
        saturday,
      ];

      // when / then
      expect(weigh({ events }).leftOut.events).toEqual([saturday]);
    });

    it("should not take a run in a repository whose default branch is not known", () => {
      // given
      const saturday = commitOn(SATURDAY);
      const events = [
        ...commitsOn(without(WEDNESDAY)),
        onWednesday(EventBuilder.build("succeeded").withPayload({ branch: "main" })),
        saturday,
      ];

      // when
      const work = weigh({ events, defaultBranches: new Map() });

      // then
      expect(work.leftOut.events).toEqual([saturday]);
    });

    it("should take time in the editor", () => {
      // given
      const wakaTime = [
        {
          day: WEDNESDAY,
          contributorKey: "jane",
          capturedAt: LATER,
          payload: WakaTimeMetricsBuilder.aDay(WEDNESDAY).withSeconds(600).build(),
        },
      ];

      // when
      const work = weigh({
        events: commitsOn([...without(WEDNESDAY), SATURDAY]),
        wakaTime,
      });

      // then
      expect(work.leftOut.events).toEqual([]);
    });

    it("should not take a day the editor was never opened on", () => {
      // given
      const saturday = commitOn(SATURDAY);
      const wakaTime = [
        {
          day: WEDNESDAY,
          contributorKey: "jane",
          capturedAt: LATER,
          payload: WakaTimeMetricsBuilder.aDay(WEDNESDAY).build(),
        },
      ];

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), saturday], wakaTime });

      // then
      expect(work.leftOut.events).toEqual([saturday]);
    });

    it.each([
      ["a ticket opened", { issuesCreated: 1 }],
      ["a ticket resolved", { issuesResolved: 1 }],
      [
        "a comment",
        {
          interactions: {
            comments: 1,
            worklogEntries: 0,
            transitions: 0,
            truncatedIssues: 0,
          },
        },
      ],
      [
        "time booked",
        {
          interactions: {
            comments: null,
            worklogEntries: 1,
            transitions: 0,
            truncatedIssues: 0,
          },
        },
      ],
    ])("should take %s", (_what, overrides) => {
      // given
      const jira = [
        {
          day: WEDNESDAY,
          contributorKey: "jane-on-jira",
          capturedAt: LATER,
          payload: aJiraContributorMetrics(overrides),
        },
      ];

      // when
      const work = weigh({ events: commitsOn([...without(WEDNESDAY), SATURDAY]), jira });

      // then
      expect(work.leftOut.events).toEqual([]);
    });

    it("should not take a ticket row that records nothing anybody did", () => {
      // given
      // Jira charges a truncated issue to everybody on it, every day.
      const saturday = commitOn(SATURDAY);
      const jira = [
        {
          day: WEDNESDAY,
          contributorKey: "jane-on-jira",
          capturedAt: LATER,
          payload: aJiraContributorMetrics({
            interactions: {
              comments: 0,
              worklogEntries: 0,
              transitions: 0,
              truncatedIssues: 3,
            },
          }),
        },
      ];

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), saturday], jira });

      // then
      expect(work.leftOut.events).toEqual([saturday]);
    });
  });

  describe("when work from before the day off landed on it", () => {
    /** A pull request of Jane's, closed on a day at a quarter past ten. */
    const closedOn = (day: string, openedOn: string, payload: Record<string, unknown> = {}) =>
      EventBuilder.pullRequest("merged")
        .withActor("jane@example.com")
        .at(`${day}T10:15:00.000Z`)
        .withPayload({
          pullRequestId: 7,
          createdAt: `${openedOn}T09:00:00.000Z`,
          mergeCommitSha: "squashed",
          ...payload,
        })
        .build();
    const squashedOn = (day: string) =>
      by(EventBuilder.commit(), day).withExternalId("squashed").build();

    it("should count it whatever the week looked like, and not say they worked", () => {
      // given
      // Opened on Thursday, merged by a colleague on Saturday, and nothing to
      // show for Friday.
      const events = [
        ...commitsOn(without(FRIDAY)),
        squashedOn(SATURDAY),
        closedOn(SATURDAY, THURSDAY),
      ];

      // when
      const work = weigh({ events });

      // then
      expect(work.leftOut.events).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toBeUndefined();
    });

    it("should count it in the middle of a holiday it was opened before", () => {
      // given
      // Opened on the last Friday at work; the whole of the next week is leave.
      const events = [squashedOn(WEDNESDAY), closedOn(WEDNESDAY, "2026-07-31")];

      // when
      const work = weigh({
        events,
        timeOff: Object.fromEntries(WEEKDAYS.map((day) => [day, LEAVE])),
      });

      // then
      expect(work.leftOut.events).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toBeUndefined();
    });

    it("should leave it to the week when it was opened on a day off as well", () => {
      // given
      // Opened on Saturday and merged on Sunday, in a week with a day missed.
      const opened = by(EventBuilder.pullRequest("open"), SATURDAY)
        .withPayload({ pullRequestId: 7 })
        .build();
      const squashed = squashedOn(SUNDAY);
      const closed = closedOn(SUNDAY, SATURDAY);

      // when
      const work = weigh({
        events: [...commitsOn(without(WEDNESDAY)), opened, squashed, closed],
      });

      // then
      expect(work.leftOut.events).toEqual([opened, squashed, closed]);
      // Whoever merged it was there on Sunday, and nothing says that was her.
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SATURDAY, counted: false }]);
    });

    it("should leave it to the week when nobody knows when it was opened", () => {
      // given
      const closed = closedOn(SATURDAY, THURSDAY, { createdAt: null });

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), closed] });

      // then
      expect(work.leftOut.events).toEqual([closed]);
    });

    it("should count every commit a rebase wrote as it completed", () => {
      // given
      // Only the last of them is named by the pull request.
      const rebased = ["10:14:58", "10:14:59", "10:15:01"].map((time) =>
        EventBuilder.commit()
          .withActor("jane@example.com")
          .at(`${SATURDAY}T${time}.000Z`)
          .build(),
      );
      const separate = EventBuilder.commit()
        .withActor("jane@example.com")
        .at(`${SATURDAY}T11:00:00.000Z`)
        .build();

      // when
      const work = weigh({
        events: [
          ...commitsOn(without(WEDNESDAY)),
          ...rebased,
          separate,
          closedOn(SATURDAY, THURSDAY),
        ],
      });

      // then
      expect(work.leftOut.events).toEqual([separate]);
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SATURDAY, counted: false }]);
    });

    it.each([
      ["was merged with a merge commit on Azure DevOps", "merged", "noFastForward"],
      // Its default when a completion names no strategy.
      ["was merged on Azure DevOps with nothing said about how", "merged", null],
      ["was merged with a merge commit on GitHub", "merged", "merge_commit"],
      ["was squashed", "merged", "squash"],
      ["was closed without merging", "abandoned", null],
    ] as const)(
      "should not take a commit of that same minute for older work when the pull request %s",
      (_how, outcome, mergeStrategy) => {
        // given
        // None of these writes a commit of hers anew, so she pushed this one on
        // Saturday, right before the pull request closed.
        const pushed = EventBuilder.commit()
          .withActor("jane@example.com")
          .at(`${SATURDAY}T10:14:40.000Z`)
          .build();
        const closed = { ...closedOn(SATURDAY, THURSDAY, { mergeStrategy }), outcome };

        // when
        const work = weigh({ events: [...commitsOn(without(FRIDAY)), pushed, closed] });

        // then
        expect(work.leftOut.events).toEqual([pushed]);
        expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SATURDAY, counted: false }]);
      },
    );

    it("should count a review whose only date is the closing's", () => {
      // given
      // Azure DevOps reports no time for a vote. The pull request is a bot's,
      // which nobody measures and everybody reviews.
      const review = EventBuilder.review("approved")
        .withActor("jane@example.com")
        .at(`${SATURDAY}T10:15:00.000Z`)
        .withPayload({ pullRequestId: 7 })
        .build();
      const closed = { ...closedOn(SATURDAY, THURSDAY), actorKey: BOT.sourceKey };

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), review, closed] });

      // then
      expect(work.leftOut.events).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toBeUndefined();
    });

    it("should read a review given between two days off as given on one", () => {
      // given
      const review = EventBuilder.review("approved")
        .withActor("jane@example.com")
        .at(`${SUNDAY}T10:15:00.000Z`)
        .withPayload({ pullRequestId: 7 })
        .build();
      const closed = { ...closedOn(SUNDAY, SATURDAY), actorKey: "somebody@example.com" };

      // when
      const work = weigh({ events: [...commitsOn(WEEKDAYS), review, closed] });

      // then
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SUNDAY, counted: true }]);
    });

    it("should believe a review that carries a time of its own", () => {
      // given
      // GitHub says when a review was given, so one given on Saturday was,
      // whenever the pull request was opened or closed.
      const review = by(EventBuilder.review("approved"), SATURDAY)
        .withPayload({ pullRequestNumber: 7 })
        .build();
      const closed = closedOn(SATURDAY, THURSDAY, {
        pullRequestId: undefined,
        pullRequestNumber: 7,
      });

      // when
      const work = weigh({ events: [...commitsOn(without(WEDNESDAY)), review, closed] });

      // then
      expect(work.leftOut.events).toEqual([review]);
      expect(work.workedDaysOff.get(JANE)).toEqual([{ day: SATURDAY, counted: false }]);
    });

    it("should count a ticket of theirs that somebody else moved to done", () => {
      // given
      const jira = [
        {
          day: SATURDAY,
          contributorKey: "jane-on-jira",
          capturedAt: LATER,
          payload: aJiraContributorMetrics({ issuesResolved: 2 }),
        },
      ];

      // when
      const work = weigh({ events: commitsOn(without(WEDNESDAY)), jira });

      // then
      expect(work.leftOut.jira).toEqual([]);
      expect(work.workedDaysOff.get(JANE)).toBeUndefined();
    });
  });

  it("should leave a pipeline run on a day off to the week, without saying they worked", () => {
    // given
    // A nightly run goes on building somebody's commit through the weekend.
    const nightly = by(EventBuilder.build("succeeded"), SATURDAY)
      .withPayload({ sourceBranch: "refs/heads/main" })
      .build();

    // when
    const missedOne = weigh({ events: [...commitsOn(without(WEDNESDAY)), nightly] });
    const full = weigh({ events: [...commitsOn(WEEKDAYS), nightly] });

    // then
    expect(missedOne.leftOut.events).toEqual([nightly]);
    expect(full.leftOut.events).toEqual([]);
    expect(missedOne.workedDaysOff.get(JANE)).toBeUndefined();
  });

  it("should say nothing about work nobody is measured for", () => {
    // given
    const events = [
      by(EventBuilder.commit(), SATURDAY, BOT.sourceKey).build(),
      by(EventBuilder.commit(), SATURDAY).withActor(null).build(),
    ];

    // when
    const work = weigh({ events });

    // then
    expect(work.leftOut.events).toEqual([]);
    expect(work.workedDaysOff.size).toBe(0);
  });
});
