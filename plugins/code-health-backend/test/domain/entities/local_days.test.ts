import { toDay } from "../../../src/domain/entities/day";
import { LocalDays } from "../../../src/domain/entities/local_days";

describe("LocalDays", () => {
  it("should place an instant on the day it falls on where people work", () => {
    // given
    // Friday, ten in the evening in New York: already Saturday in UTC.
    const days = new LocalDays("2026-08-03", "2026-08-09", "America/New_York");
    const fridayEvening = new Date("2026-08-08T02:00:00.000Z");

    // when
    const result = days.dayOf(fridayEvening);

    // then
    expect(result).toBe("2026-08-07");
  });

  it("should open a day at its first instant and close it at the next one's", () => {
    // given
    const days = new LocalDays("2026-08-03", "2026-08-09", "America/New_York");

    // when
    const placed = [
      "2026-08-05T03:59:59.999Z",
      "2026-08-05T04:00:00.000Z",
      "2026-08-06T03:59:59.999Z",
    ].map((instant) => days.dayOf(new Date(instant)));

    // then
    expect(placed).toEqual(["2026-08-04", "2026-08-05", "2026-08-05"]);
  });

  it("should place nothing outside the days it covers", () => {
    // given
    const days = new LocalDays("2026-08-03", "2026-08-04", "UTC");

    // when
    const placed = [
      "2026-08-02T23:59:59.999Z",
      "2026-08-03T00:00:00.000Z",
      "2026-08-04T23:59:59.999Z",
      "2026-08-05T00:00:00.000Z",
    ].map((instant) => days.dayOf(new Date(instant)));

    // then
    expect(placed).toEqual([null, "2026-08-03", "2026-08-04", null]);
  });

  it("should place nothing when it covers no day at all", () => {
    // given
    const days = new LocalDays("2026-08-04", "2026-08-03", "UTC");

    // when
    const result = days.dayOf(new Date("2026-08-03T12:00:00.000Z"));

    // then
    expect(result).toBeNull();
  });

  it("should agree with the time zone database across both clock changes", () => {
    // given
    // The day the clocks go forward has 23 hours and the day they go back has
    // 25, so days cannot be found by dividing by a fixed length.
    const zone = "America/New_York";
    const days = new LocalDays("2026-01-01", "2026-12-31", zone);
    const instants = Array.from(
      { length: 364 * 8 },
      (_unused, index) => new Date(Date.UTC(2026, 0, 1, 6) + index * 3 * 60 * 60 * 1000),
    );

    // when
    const placed = instants.map((instant) => days.dayOf(instant));

    // then
    expect(placed).toEqual(instants.map((instant) => toDay(instant, zone)));
  });
});
