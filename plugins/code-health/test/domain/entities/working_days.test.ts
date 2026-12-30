import type {
  ContributorWorkingTime,
  IntegrationCapabilities,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { NO_INTEGRATIONS } from "@rios0rios0/backstage-plugin-code-health-common";
import {
  daysOffRule,
  daysSaid,
  lacksBambooHrAccount,
  noWorkingDayNote,
  timeOffNote,
  workingDaysNote,
} from "../../../src/domain/entities/working_days";
import { ContributorBuilder } from "../../builders/contributor_builder";

const BAMBOOHR_ON: IntegrationCapabilities = { ...NO_INTEGRATIONS, bamboohr: true };

const aRow = (overrides: Parameters<ContributorBuilder["withWorkingTime"]>[0]) =>
  ContributorBuilder.create().withWorkingTime(overrides).build();

const workingTimeOf = (overrides: Parameters<typeof aRow>[0]): ContributorWorkingTime => {
  const { workingTime } = aRow(overrides);
  if (workingTime === undefined) throw new Error("the builder left the working time out");
  return workingTime;
};

describe("workingDaysNote", () => {
  it("should say how many days there were and stop there when nobody was away", () => {
    // given
    const time = workingTimeOf({ weekdays: 23 });

    // when / then
    expect(workingDaysNote("Scored over", time)).toBe("Scored over 23 working days.");
  });

  it("should say what came off the weekdays and what became of work on days off", () => {
    // given
    const time = workingTimeOf({
      weekdays: 23,
      holidays: 2,
      leaveDays: 4.5,
      extraDaysCounted: 2,
      extraDaysLeftOut: 1,
    });

    // when
    const note = workingDaysNote("Scored over", time);

    // then
    expect(note).toBe(
      "Scored over 16.5 working days: 23 weekdays less 2 holidays and 4.5 days of leave. " +
        "Work on 2 days off counts as extra, on top of a full week of work. " +
        "Work on 1 day off is left out: it counts only on top of a full week of work.",
    );
  });
});

describe("noWorkingDayNote", () => {
  it("should say the range holds no weekday when it is a weekend", () => {
    // given
    const row = aRow({ weekdays: 0 });

    // when / then
    expect(noWorkingDayNote(row, "there is no score to show")).toBe(
      "This range holds no weekday, so there is no score to show.",
    );
  });

  it("should say the person was off when every weekday of the range came off", () => {
    // given
    // A month nobody expected them in, with a Saturday they worked anyway. The
    // Saturday is not on top of a week they worked, so it earns no score and
    // the reader who can see its commits below has to be told why.
    const row = aRow({ weekdays: 20, holidays: 1, leaveDays: 19, extraDaysLeftOut: 1 });

    // when / then
    expect(noWorkingDayNote(row, "there is no score to show")).toBe(
      "This person was off on every weekday of this range (0 working days: 20 weekdays less 1 holiday and 19 days of leave), so there is no score to show. " +
        "Work on 1 day off is left out: it counts only on top of a full week of work.",
    );
  });

  it("should not claim anybody was off when the backend said nothing about it", () => {
    // given
    const row = ContributorBuilder.create().build();

    // when / then
    expect(noWorkingDayNote(row, "there is no score to show")).toBe(
      "This range holds no weekday, so there is no score to show.",
    );
  });
});

describe("timeOffNote", () => {
  it.each<[Parameters<typeof aRow>[0], string | null]>([
    [{ weekdays: 23 }, null],
    [{ weekdays: 23, holidays: 1 }, "1 holiday"],
    [{ weekdays: 23, leaveDays: 4.5 }, "4.5 days of leave"],
    [{ weekdays: 23, holidays: 2, leaveDays: 1 }, "2 holidays · 1 day of leave"],
  ])("should say what came off the weekdays when they were %j", (overrides, expected) => {
    // given
    const time = workingTimeOf(overrides);

    // when / then
    expect(timeOffNote(time)).toBe(expected);
  });
});

describe("daysSaid", () => {
  it("should choose the singular by the figure that is printed", () => {
    // given
    // A window that opens a few minutes into a day holds 0.98 of it, and
    // prints it as 1: "1 days" would be the reader's first clue of a bug.
    const almostOne = 0.98;

    // when / then
    expect(daysSaid(almostOne, "working day")).toBe("1 working day");
    expect(daysSaid(0.5, "working day")).toBe("0.5 working days");
    expect(daysSaid(0, "working day")).toBe("0 working days");
  });
});

describe("daysOffRule", () => {
  it("should promise that being away lowers nothing only where BambooHR says who was", () => {
    // given / when
    const known = daysOffRule(BAMBOOHR_ON);
    const unknown = daysOffRule(NO_INTEGRATIONS);

    // then
    expect(known).toContain(
      "Weekends, company holidays and approved leave are not working days, so being away lowers nothing.",
    );
    expect(unknown).toContain("Weekends are not working days.");
    expect(unknown).toContain("Holidays and leave do count as working days here");
    expect(unknown).not.toContain("lowers nothing");
  });

  it("should say when work on a day off counts, wherever it is asked", () => {
    // given
    // The half of the rule that holds on every install: a weekend raises a
    // score on top of a full week, and never in place of a weekday.
    const rule =
      "counts on top, with no working day added for it, but only in a week whose working days were all worked";

    // when / then
    expect(daysOffRule(BAMBOOHR_ON)).toContain(rule);
    expect(daysOffRule(NO_INTEGRATIONS)).toContain(rule);
  });
});

describe("lacksBambooHrAccount", () => {
  const unlinked = ContributorBuilder.create()
    .withIdentities([{ source: "vcs", sourceKey: "jane@example.com", displayName: "Jane" }])
    .build();
  const linked = ContributorBuilder.create()
    .withIdentities([
      { source: "vcs", sourceKey: "jane@example.com", displayName: "Jane" },
      { source: "bamboohr", sourceKey: "101", displayName: "Jane" },
    ])
    .build();

  it("should be true only for somebody BambooHR could have named and did not", () => {
    // given / when / then
    expect(lacksBambooHrAccount(unlinked, BAMBOOHR_ON)).toBe(true);
    expect(lacksBambooHrAccount(linked, BAMBOOHR_ON)).toBe(false);
  });

  it("should be false on an install that never asked BambooHR", () => {
    // given / when / then
    expect(lacksBambooHrAccount(unlinked, NO_INTEGRATIONS)).toBe(false);
  });
});
