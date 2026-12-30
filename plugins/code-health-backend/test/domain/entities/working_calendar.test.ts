import { PersonDirectory } from "../../../src/domain/entities/person_directory";
import type { TimeOffDay } from "../../../src/domain/entities/time_off";
import { WorkingCalendar } from "../../../src/domain/entities/working_calendar";
import type { ContributorMetricRow } from "../../../src/domain/repositories/code_health_store";

const JANE = "user:default/jane";

/** Monday the third of August 2026 to Sunday the ninth, seen a month later. */
const WEEK = {
  from: new Date("2026-08-03T00:00:00.000Z"),
  to: new Date("2026-08-10T00:00:00.000Z"),
};
const LATER = new Date("2026-09-10T12:00:00.000Z");

const away = (
  day: string,
  payload: Partial<TimeOffDay>,
  contributorKey = "42",
): ContributorMetricRow<TimeOffDay> => ({
  day,
  contributorKey,
  capturedAt: LATER,
  payload: { leave: 0, holiday: false, ...payload },
});

/** Two HR accounts and one person, which is what a rehire leaves behind. */
const people = new PersonDirectory({
  links: ["42", "43"].map((sourceKey) => ({
    source: "bamboohr",
    sourceKey,
    entityRef: JANE,
    origin: "manual",
    linkedBy: null,
    linkedAt: LATER,
  })),
  identities: [],
});

const aCalendar = (
  timeOff: readonly ContributorMetricRow<TimeOffDay>[] = [],
  options: { timeZone?: string; now?: Date } = {},
) => new WorkingCalendar({ timeOff, people, timeZone: "UTC", now: LATER, ...options });

describe("WorkingCalendar", () => {
  it("should expect everybody from Monday to Friday when nothing else is known", () => {
    // given
    const calendar = aCalendar();

    // when
    const expected = calendar.expectedDaysIn("vcs:dev@example.com", WEEK);

    // then
    expect(expected).toEqual({ workingDays: 5, weekdays: 5, holidays: 0, leaveDays: 0 });
  });

  it("should take a holiday and the leave somebody had off their weekdays", () => {
    // given
    const calendar = aCalendar([
      away("2026-08-03", { holiday: true }),
      away("2026-08-06", { leave: 1 }),
      away("2026-08-07", { leave: 0.5 }),
    ]);

    // when
    const expected = calendar.expectedDaysIn(JANE, WEEK);

    // then
    expect(expected).toEqual({ workingDays: 2.5, weekdays: 5, holidays: 1, leaveDays: 1.5 });
  });

  it("should not take a day off twice when the leave spans a holiday", () => {
    // given
    // A fortnight of leave is booked over the holiday inside it, and one day
    // cannot be missing from a week more than once.
    const calendar = aCalendar([away("2026-08-05", { holiday: true, leave: 1 })]);

    // when
    const expected = calendar.expectedDaysIn(JANE, WEEK);

    // then
    expect(expected).toEqual({ workingDays: 4, weekdays: 5, holidays: 1, leaveDays: 0 });
  });

  it("should not take anything off for leave booked over a weekend", () => {
    // given
    const calendar = aCalendar([
      away("2026-08-08", { leave: 1 }),
      away("2026-08-09", { holiday: true }),
    ]);

    // when
    const expected = calendar.expectedDaysIn(JANE, WEEK);

    // then
    expect(expected.workingDays).toBe(5);
  });

  it("should add up what two accounts of one person say about a day, up to all of it", () => {
    // given
    const calendar = aCalendar([
      away("2026-08-04", { leave: 0.25 }),
      away("2026-08-04", { leave: 0.5 }, "43"),
      away("2026-08-05", { leave: 1 }),
      away("2026-08-05", { leave: 1 }, "43"),
      away("2026-08-06", { holiday: true }),
      away("2026-08-06", { leave: 0 }, "43"),
    ]);

    // when
    const expected = calendar.expectedDaysIn(JANE, WEEK);

    // then
    expect(expected).toEqual({
      workingDays: 2.25,
      weekdays: 5,
      holidays: 1,
      leaveDays: 1.75,
    });
  });

  it("should hold nobody else to an account nobody has linked", () => {
    // given
    const calendar = aCalendar([away("2026-08-04", { leave: 1 }, "unlinked")]);

    // when / then
    expect(calendar.expectedDaysIn(JANE, WEEK).workingDays).toBe(5);
    expect(calendar.expectedDaysIn("bamboohr:unlinked", WEEK).workingDays).toBe(4);
  });

  it("should count only the part of a day a span holds", () => {
    // given
    const calendar = aCalendar([away("2026-08-04", { leave: 0.5 })]);

    // when
    // From noon on Monday to six in the evening on Tuesday.
    const expected = calendar.expectedDaysIn(JANE, {
      from: new Date("2026-08-03T12:00:00.000Z"),
      to: new Date("2026-08-04T18:00:00.000Z"),
    });

    // then
    expect(expected).toEqual({
      workingDays: 0.875,
      weekdays: 1.25,
      holidays: 0,
      leaveDays: 0.375,
    });
  });

  it("should expect nothing of the days that have not happened", () => {
    // given
    const calendar = aCalendar([], { now: new Date("2026-08-05T12:00:00.000Z") });

    // when / then
    expect(calendar.expectedDaysIn(JANE, WEEK).workingDays).toBe(2.5);
    expect(
      calendar.expectedDaysIn(JANE, {
        from: new Date("2026-08-06T00:00:00.000Z"),
        to: WEEK.to,
      }).workingDays,
    ).toBe(0);
  });

  it("should add up whole days, the one still going on as far as it has gone", () => {
    // given
    // Noon on Thursday, after a Wednesday with half a day of leave.
    const calendar = aCalendar([away("2026-08-05", { leave: 0.5 })], {
      now: new Date("2026-08-06T12:00:00.000Z"),
    });

    // when
    const days = calendar.workingDaysAmong(JANE, [
      "2026-08-02",
      "2026-08-04",
      "2026-08-05",
      "2026-08-06",
      "2026-08-07",
    ]);

    // then
    expect(days).toBe(2);
    expect(calendar.workingDaysAmong(JANE, [])).toBe(0);
  });

  it("should tell the weekend by the time zone people work in", () => {
    // given
    // Friday evening in New York, which is Saturday morning in UTC.
    const evening = {
      from: new Date("2026-08-08T00:00:00.000Z"),
      to: new Date("2026-08-08T04:00:00.000Z"),
    };

    // when / then
    expect(aCalendar().expectedDaysIn(JANE, evening).workingDays).toBe(0);
    expect(
      aCalendar([], { timeZone: "America/New_York" }).expectedDaysIn(JANE, evening).workingDays,
    ).toBe(0.1667);
  });

  it("should measure a day by its own length when the clocks change", () => {
    // given
    // The clocks go back on the first of November, so that Sunday is 25 hours
    // long and the Monday after it a whole working day like any other.
    const calendar = aCalendar([], {
      timeZone: "America/New_York",
      now: new Date("2026-12-01T00:00:00.000Z"),
    });

    // when
    const expected = calendar.expectedDaysIn(JANE, {
      from: new Date("2026-10-30T04:00:00.000Z"),
      to: new Date("2026-11-03T05:00:00.000Z"),
    });

    // then
    expect(expected.workingDays).toBe(2);
  });

  it("should call a day off only when nothing was expected on it", () => {
    // given
    const calendar = aCalendar([
      away("2026-08-03", { holiday: true }),
      away("2026-08-04", { leave: 1 }),
      away("2026-08-05", { leave: 0.5 }),
    ]);

    // when
    const daysOff = ["2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06", "2026-08-08"].filter(
      (day) => calendar.isDayOff(JANE, day),
    );

    // then
    expect(daysOff).toEqual(["2026-08-03", "2026-08-04", "2026-08-08"]);
  });

  it("should trace a run of days off back over the weekend it began with", () => {
    // given
    // Leave from Monday, so nobody expected anything since Friday evening.
    const calendar = aCalendar(
      [away("2026-08-10", { leave: 1 }), away("2026-08-11", { leave: 1 })],
      { timeZone: "America/New_York" },
    );

    // when
    const since = calendar.dayOffSince(JANE, "2026-08-11");

    // then
    expect(since.toISOString()).toBe("2026-08-08T04:00:00.000Z");
  });
});
