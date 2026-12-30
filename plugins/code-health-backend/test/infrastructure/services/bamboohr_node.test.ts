import { UnreadableTimeOffError } from "../../../src/domain/services/time_off_enricher";
import {
  isGivenTo,
  leaveByDay,
  leaveOnlyOnCalendar,
  readCountryCodes,
  readEmployees,
  readFullDayHours,
  readHolidays,
  readLeave,
  readWhosOut,
} from "../../../src/infrastructure/services/bamboohr_node";
import { BambooHrCalendarEntryBuilder } from "../../builders/bamboohr_calendar_entry_builder";
import { BambooHrEmployeeBuilder } from "../../builders/bamboohr_employee_builder";
import { BambooHrHolidayBuilder } from "../../builders/bamboohr_holiday_builder";
import { BambooHrTimeOffRequestBuilder } from "../../builders/bamboohr_time_off_request_builder";

const employeesAnswer = (...employees: readonly unknown[]) =>
  JSON.stringify({ data: employees, meta: { total: 1, page: { limit: 2500, nextCursor: null } } });

const holidaysAnswer = (...holidays: readonly unknown[]) =>
  JSON.stringify({ data: holidays, meta: { page: 1, pageSize: 100, totalPages: 1 } });

const employeeOf = (builder: BambooHrEmployeeBuilder) => {
  const [employee] = readEmployees(employeesAnswer(builder.build())).data;
  return employee;
};

const holidayOf = (builder: BambooHrHolidayBuilder) => {
  const [holiday] = readHolidays(holidaysAnswer(builder.build())).data;
  return holiday;
};

const messageOf = (read: () => unknown): string => {
  try {
    read();
  } catch (error) {
    expect(error).toBeInstanceOf(UnreadableTimeOffError);
    return (error as Error).message;
  }
  throw new Error("expected the answer to be refused");
};

describe("readEmployees", () => {
  it("should keep who somebody is and what a holiday can be limited to when all of it is readable", () => {
    // given
    const record = BambooHrEmployeeBuilder.create("101").with({
      displayName: " Jane D. ",
      workEmail: " jane@example.com ",
      country: "Japan",
      countryId: "31",
      departmentId: "11",
      divisionId: "12",
      locationId: "13",
      employmentStatusId: "14",
      jobTitleId: "15",
    });

    // when
    const employee = employeeOf(record);

    // then
    expect(employee).toEqual({
      id: "101",
      displayName: "Jane D.",
      email: "jane@example.com",
      inactive: false,
      leftOn: null,
      countryKeys: ["31", "japan"],
      listValueIds: ["11", "12", "13", "14", "15"],
    });
  });

  it.each([
    ["the first and last names", {}, "Jane Doe"],
    ["the preferred name over the first", { preferredName: "Janie" }, "Janie Doe"],
    ["whichever name is readable", { firstName: null }, "Doe"],
    ["nothing when no name is", { firstName: null, lastName: " " }, null],
  ])("should name somebody by %s when there is no display name", (_case, fields, expected) => {
    // given
    const record = BambooHrEmployeeBuilder.create().with(fields);

    // when
    const { displayName } = employeeOf(record);

    // then
    expect(displayName).toBe(expected);
  });

  it("should read a field the key may not see as unknown when the record leaves it out", () => {
    // given
    const answer = employeesAnswer({ employeeId: 101 });

    // when
    const [employee] = readEmployees(answer).data;

    // then
    expect(employee).toEqual({
      id: "101",
      displayName: null,
      email: null,
      inactive: false,
      leftOn: null,
      countryKeys: [],
      listValueIds: [],
    });
  });

  it.each([
    ["the day they left", BambooHrEmployeeBuilder.create().whoLeftOn("2026-03-31"), "2026-03-31"],
    ["no day when none is given", BambooHrEmployeeBuilder.create().whoLeftOn(null), null],
    ["no day when it is not a date", BambooHrEmployeeBuilder.create().whoLeftOn("0000-00-00"), null],
    [
      "no day when they are back",
      BambooHrEmployeeBuilder.create().with({ terminationDate: "2026-03-31" }),
      null,
    ],
  ])("should give somebody who left %s", (_case, record, expected) => {
    // when
    const { leftOn } = employeeOf(record);

    // then
    expect(leftOn).toBe(expected);
  });

  it.each([
    ["to have left when there is a day they did", "2026-03-31", true],
    ["to be there still when there is none", null, false],
    ["to be there still when it is not a date", "0000-00-00", false],
  ])(
    "should take somebody whose status the key may not see %s",
    (_case, terminationDate, inactive) => {
      // when
      const employee = employeeOf(
        BambooHrEmployeeBuilder.create().with({ status: null, terminationDate }),
      );

      // then
      expect(employee).toMatchObject({ inactive, leftOn: inactive ? terminationDate : null });
    },
  );

  it("should refuse a page when it does not say whether another one follows", () => {
    // given
    const answer = JSON.stringify({ data: [BambooHrEmployeeBuilder.create().build()] });

    // when
    const message = messageOf(() => readEmployees(answer));

    // then
    expect(message).toBe("BambooHR's answer about its employees was not as documented at `meta`");
  });
});

describe("readLeave", () => {
  it("should keep only whose leave it is, its kind and how much of each day it takes", () => {
    // given
    const request = BambooHrTimeOffRequestBuilder.create("101").hoursOn({
      "2026-09-23": 8,
      "2026-09-24": "4.5",
      "2026-09-26": "0",
    });

    // when
    const leave = readLeave(JSON.stringify([request.build()]));

    // then
    expect(leave).toEqual([
      {
        requestId: "7001",
        employeeId: "101",
        type: "Vacation",
        unit: "hours",
        amounts: { "2026-09-23": 8, "2026-09-24": 4.5, "2026-09-26": 0 },
      },
    ]);
  });

  it.each([
    ["no days when the map of them is an empty list", { dates: [] }, { amounts: {} }],
    ["an unknown kind when none is given", { type: undefined }, { type: null }],
    ["an unknown kind when it has no name", { type: { id: "78" } }, { type: null }],
  ])("should read %s", (_case, fields, expected) => {
    // given
    const request = BambooHrTimeOffRequestBuilder.create().with(fields);

    // when
    const [leave] = readLeave(JSON.stringify([request.build()]));

    // then
    expect(leave).toMatchObject(expected);
  });

  it.each([
    ["the days are missing", { dates: undefined }, "dates"],
    ["an amount is below zero", { dates: { "2026-09-23": -8 } }, "dates"],
    ["an amount is not a number", { dates: { "2026-09-23": "Jane Doe" } }, "dates"],
    ["an amount is blank", { dates: { "2026-09-23": "" } }, "dates"],
    ["an amount is missing", { dates: { "2026-09-23": null } }, "dates"],
    ["a day is not a date", { dates: { "Jane Doe": 8 } }, "dates"],
    ["a day does not exist", { dates: { "2026-02-30": 8 } }, "dates"],
    ["the unit is unknown", { amount: { unit: "Jane Doe", amount: 8 } }, "amount.unit"],
    ["nobody is named", { employeeId: " " }, "employeeId"],
    ["it has no id", { id: undefined }, "id"],
  ])("should refuse the answer without quoting it when %s", (_case, fields, field) => {
    // given
    const request = BambooHrTimeOffRequestBuilder.create().with(fields);

    // when
    const message = messageOf(() => readLeave(JSON.stringify([request.build()])));

    // then
    expect(message).toBe(
      `BambooHR's answer about approved leave was not as documented at \`${field}\``,
    );
  });

  it.each([
    ["a login page", "<html><title>Jane Doe</title></html>", "was not JSON"],
    ["cut short", '[{"employeeId": "101", "name": "Jane Doe", "sta', "was not JSON"],
    ["an error in place of the list", '{"error": "Jane Doe"}', "was not as documented"],
  ])("should refuse an answer that is %s without quoting it", (_case, answer, reason) => {
    // when
    const message = messageOf(() => readLeave(answer));

    // then
    expect(message).toBe(`BambooHR's answer about approved leave ${reason}`);
  });
});

describe("leaveByDay", () => {
  const MONDAY = "2026-09-21";
  const TUESDAY = "2026-09-22";
  const FRIDAY = "2026-09-25";
  const SATURDAY = "2026-09-26";
  const NEXT_MONDAY = "2026-09-28";

  const request = () => BambooHrTimeOffRequestBuilder.create("101");
  /** The same amount every weekday, and nothing over the weekend in between. */
  const everyDay = (hours: number) => ({
    [MONDAY]: hours,
    [TUESDAY]: hours,
    "2026-09-23": hours,
    "2026-09-24": hours,
    [FRIDAY]: hours,
    [SATURDAY]: 0,
    "2026-09-27": 0,
    [NEXT_MONDAY]: hours,
  });

  /** What one person took of each day, out of the requests as BambooHR sends them. */
  const taken = (
    requests: readonly BambooHrTimeOffRequestBuilder[],
    defaultHours: readonly { name: string; amount: number | string }[] = [],
  ): Record<string, number | undefined> => {
    const leave = readLeave(JSON.stringify(requests.map((each) => each.build())));
    const hours = readFullDayHours(JSON.stringify({ timeOffTypes: [], defaultHours }));
    return Object.fromEntries(
      [...leaveByDay(leave, hours)].map(([day, people]) => [day, people.get("101")]),
    );
  };

  it.each([
    ["the whole day when all eight hours are taken", request().hoursOn({ [MONDAY]: 8 }), 1],
    ["the whole day when a day is seven and a half", request().hoursOn({ [MONDAY]: 7.5 }), 1],
    ["the whole day when a day is seven", request().hoursOn({ [MONDAY]: 7 }), 1],
    ["the whole day when more than one is taken", request().hoursOn({ [MONDAY]: 12 }), 1],
    ["three quarters when two hours are left", request().hoursOn({ [MONDAY]: 6 }), 0.75],
    ["half when four hours are taken", request().hoursOn({ [MONDAY]: 4 }), 0.5],
    ["four decimals of anything finer", request().hoursOn({ [MONDAY]: "2.5" }), 0.3125],
    ["the whole day when it is counted in days", request().daysOn({ [MONDAY]: 1 }), 1],
    ["half when half a day is", request().daysOn({ [MONDAY]: "0.5" }), 0.5],
  ])("should be %s", (_case, leave, expected) => {
    // when
    const share = taken([leave]);

    // then
    expect(share).toEqual({ [MONDAY]: expected });
  });

  it.each([
    ["eight", 8],
    ["seven and a half", 7.5],
    ["seven", 7],
    ["six", 6],
    ["five", 5],
  ])("should be whole days when a run of them is booked at %s hours each", (_case, hours) => {
    // when
    const share = taken([request().hoursOn(everyDay(hours))]);

    // then
    expect(share).toEqual({
      [MONDAY]: 1,
      [TUESDAY]: 1,
      "2026-09-23": 1,
      "2026-09-24": 1,
      [FRIDAY]: 1,
      [NEXT_MONDAY]: 1,
    });
  });

  it("should stay half days when a run of them is booked at half the company's day", () => {
    // when
    const share = taken([request().hoursOn(everyDay(4))]);

    // then
    expect(new Set(Object.values(share))).toEqual(new Set([0.5]));
  });

  it("should measure a single day against somebody's own when a run of them gives it away", () => {
    // given
    const vacation = request().hoursOn({ [MONDAY]: 6, [TUESDAY]: 6 });
    const dayOff = request().hoursOn({ [FRIDAY]: 6 });
    const afternoon = request().hoursOn({ [NEXT_MONDAY]: 3 });

    // when
    const share = taken([vacation, dayOff, afternoon]);

    // then
    expect(share).toEqual({ [MONDAY]: 1, [TUESDAY]: 1, [FRIDAY]: 1, [NEXT_MONDAY]: 0.5 });
  });

  it("should take the longest run for somebody's own day when there are several", () => {
    // given
    const vacation = request().hoursOn({ [MONDAY]: 8, [TUESDAY]: 8 });
    const course = request().hoursOn({ [FRIDAY]: 5, [NEXT_MONDAY]: 5 });

    // when
    const inOrder = taken([vacation, course]);
    const reversed = taken([course, vacation]);

    // then
    expect(inOrder).toEqual({
      [MONDAY]: 1,
      [TUESDAY]: 1,
      [FRIDAY]: 0.625,
      [NEXT_MONDAY]: 0.625,
    });
    expect(reversed).toEqual(inOrder);
  });

  it("should not read a run of different amounts as anybody's own day", () => {
    // when
    const share = taken([request().hoursOn({ [MONDAY]: 6, [TUESDAY]: 5 })]);

    // then
    expect(share).toEqual({ [MONDAY]: 0.75, [TUESDAY]: 0.625 });
  });

  it("should not measure one person's leave by another's day", () => {
    // given
    const theirs = BambooHrTimeOffRequestBuilder.create("102").hoursOn(everyDay(6));

    // when
    const share = taken([theirs, request().hoursOn({ [MONDAY]: 6 })]);

    // then
    expect(share[MONDAY]).toBe(0.75);
  });

  it("should follow the company's schedule when its days are not all as long", () => {
    // given
    const defaultHours = [
      { name: "Monday", amount: "8.5" },
      { name: "Tuesday", amount: 8.5 },
      { name: " friday ", amount: "6" },
      { name: "Saturday", amount: "0" },
      { name: "Holiday", amount: "2" },
    ];
    const vacation = request().hoursOn({ [MONDAY]: 8.5, [TUESDAY]: 8.5 });

    // when
    const wholeFriday = taken([vacation, request().hoursOn({ [FRIDAY]: 6 })], defaultHours);
    const halfFriday = taken([vacation, request().hoursOn({ [FRIDAY]: 3 })], defaultHours);
    const saturday = taken([request().hoursOn({ [SATURDAY]: 4 })], defaultHours);

    // then
    expect(wholeFriday).toEqual({ [MONDAY]: 1, [TUESDAY]: 1, [FRIDAY]: 1 });
    expect(halfFriday).toEqual({ [MONDAY]: 1, [TUESDAY]: 1, [FRIDAY]: 0.5 });
    // A day the schedule lists at none is measured like one it does not list.
    expect(saturday).toEqual({ [SATURDAY]: 0.5 });
  });

  it.each([
    ["two halves of a short day", [3.75, 3.75], 1],
    ["a morning and an errand", [4, 1], 0.625],
    ["more than the day holds", [8, 4], 1],
  ])("should add up what somebody took of one day: %s", (_case, amounts, expected) => {
    // when
    const share = taken(amounts.map((hours) => request().hoursOn({ [MONDAY]: hours })));

    // then
    expect(share).toEqual({ [MONDAY]: expected });
  });

  it("should add thirds of a day up to exactly the whole of it", () => {
    // when
    const share = taken([0.1, 0.2, 0.7].map((part) => request().daysOn({ [MONDAY]: part })));

    // then
    expect(share).toEqual({ [MONDAY]: 1 });
  });
});

describe("holidays", () => {
  const countries = readCountryCodes(
    JSON.stringify([
      { id: 31, name: "Japan", isoCode: "JP" },
      { id: "38", name: "Ireland", isoCode: "IE" },
      { id: "999", name: "Atlantis", isoCode: null },
    ]),
  );
  const jane = () => BambooHrEmployeeBuilder.create("101");
  const holiday = () => BambooHrHolidayBuilder.create("2026-09-24");

  it("should last a day when there is no end date", () => {
    // when
    const { from, to } = holidayOf(holiday());

    // then
    expect([from, to]).toEqual(["2026-09-24", "2026-09-24"]);
  });

  it("should last until its end date when there is one", () => {
    // when
    const { from, to } = holidayOf(holiday().until("2026-09-28"));

    // then
    expect([from, to]).toEqual(["2026-09-24", "2026-09-28"]);
  });

  it.each([
    ["it says nothing about who it is for", { startDate: "2026-09-24" }],
    [
      "its audience is of a kind this does not know",
      BambooHrHolidayBuilder.create().for({ mode: "SOMETHING_NEW" }).build(),
    ],
  ])("should go to everybody when %s", (_case, answer) => {
    // given
    const [read] = readHolidays(holidaysAnswer(answer)).data;

    // when
    const given = isGivenTo(read, employeeOf(jane()), countries);

    // then
    expect(given).toBe(true);
  });

  it.each([
    ["everybody", holiday(), jane(), true],
    ["nobody exempt", holiday().for({ exemptEmployeeIds: [101] }), jane(), false],
    [
      "the people it names and nobody else",
      holiday().for({ mode: "SPECIFIC_EMPLOYEES", specificEmployeeIds: [101] }),
      jane(),
      true,
    ],
    [
      "no one it does not name",
      holiday().for({ mode: "SPECIFIC_EMPLOYEES", specificEmployeeIds: [102] }),
      jane(),
      false,
    ],
    [
      "somebody any one of its filters names",
      holiday().for({ mode: "FILTERED", filterListValueIds: [11, 99] }),
      jane().with({ departmentId: "11", locationId: "13" }),
      true,
    ],
    [
      "nobody its filters leave out",
      holiday().for({ mode: "FILTERED", filterListValueIds: [99] }),
      jane().with({ departmentId: "11", locationId: "13" }),
      false,
    ],
    [
      "somebody added by name though the filters leave them out",
      holiday()
        .for({ mode: "FILTERED", filterListValueIds: [99], additionalEmployeeIds: [101] })
        .inCountries("IE"),
      jane().with({ departmentId: "11", country: "Japan" }),
      true,
    ],
    [
      "nobody exempt though the filters let them in",
      holiday().for({ mode: "FILTERED", filterListValueIds: [11], exemptEmployeeIds: [101] }),
      jane().with({ departmentId: "11" }),
      false,
    ],
    [
      "nobody exempt though they were added by name as well",
      holiday().for({ additionalEmployeeIds: [101], exemptEmployeeIds: [101] }),
      jane(),
      false,
    ],
    [
      "somebody whose department and the like are not readable",
      holiday().for({ mode: "FILTERED", filterListValueIds: [99] }),
      jane(),
      true,
    ],
    [
      "somebody in its country, known by id",
      holiday().inCountries("jp"),
      jane().with({ countryId: "31" }),
      true,
    ],
    [
      "somebody in its country, known by name",
      holiday().inCountries("JP"),
      jane().with({ country: "Japan" }),
      true,
    ],
    [
      "somebody in its country, known by code",
      holiday().inCountries("JP"),
      jane().with({ country: "JP" }),
      true,
    ],
    [
      "nobody in another country",
      holiday().inCountries("IE"),
      jane().with({ country: "Japan" }),
      false,
    ],
    ["somebody whose country is not readable", holiday().inCountries("IE"), jane(), true],
    [
      "somebody whose country has no code",
      holiday().inCountries("IE"),
      jane().with({ country: "Atlantis" }),
      true,
    ],
    [
      "nobody its filters let in but its country does not",
      holiday().for({ mode: "FILTERED", filterListValueIds: [11] }).inCountries("IE"),
      jane().with({ departmentId: "11", country: "Japan" }),
      false,
    ],
  ])("should go to %s", (_case, day, person, expected) => {
    // when
    const given = isGivenTo(holidayOf(day), employeeOf(person), countries);

    // then
    expect(given).toBe(expected);
  });

  it("should go to everybody when they come from the who's-out calendar", () => {
    // given
    const answer = JSON.stringify([
      BambooHrCalendarEntryBuilder.holiday().lasting("2026-09-24", "2026-09-25").build(),
    ]);

    // when
    const { holidays } = readWhosOut(answer);

    // then
    expect(holidays.map(({ from, to }) => [from, to])).toEqual([["2026-09-24", "2026-09-25"]]);
    expect(isGivenTo(holidays[0], employeeOf(jane()), countries)).toBe(true);
  });
});

describe("readWhosOut", () => {
  it("should tell the people who are away from the holidays and keep no name", () => {
    // given
    const answer = JSON.stringify([
      BambooHrCalendarEntryBuilder.absenceOf("101").lasting("2026-09-21", "2026-09-25").build(),
      BambooHrCalendarEntryBuilder.holiday().build(),
      { id: 9, type: "somethingNew" },
    ]);

    // when
    const calendar = readWhosOut(answer);

    // then
    expect(calendar.absences).toEqual([
      { requestId: "7001", employeeId: "101", from: "2026-09-21", to: "2026-09-25" },
    ]);
    expect(calendar.holidays).toHaveLength(1);
    expect(JSON.stringify(calendar)).not.toContain("Jane");
  });

  it.each([
    ["an absence belongs to nobody", { employeeId: undefined }],
    ["an absence goes by no id", { id: undefined }],
    ["a day is not a date", { start: "Jane Doe" }],
    ["a day is missing", { end: undefined }],
  ])("should refuse the answer without quoting it when %s", (_case, fields) => {
    // given
    const entry = BambooHrCalendarEntryBuilder.absenceOf("101").with(fields).build();

    // when
    const message = messageOf(() => readWhosOut(JSON.stringify([entry])));

    // then
    expect(message).toBe("BambooHR's answer about who is out was not as documented");
  });
});

describe("leaveOnlyOnCalendar", () => {
  const WINDOW = { from: "2026-09-21", to: "2026-09-30" };
  const calendarOf = (...entries: readonly BambooHrCalendarEntryBuilder[]) =>
    readWhosOut(JSON.stringify(entries.map((entry) => entry.build()))).absences;
  const requestsOf = (...requests: readonly BambooHrTimeOffRequestBuilder[]) =>
    readLeave(JSON.stringify(requests.map((request) => request.build())));

  it("should take every weekday between the first day and the last whole", () => {
    // given: from a Thursday to the Monday after it.
    const absences = calendarOf(
      BambooHrCalendarEntryBuilder.absenceOf("102").lasting("2026-09-24", "2026-09-28"),
    );

    // when
    const leave = leaveOnlyOnCalendar(absences, [], WINDOW);

    // then
    expect(leave).toEqual([
      {
        requestId: "7001",
        employeeId: "102",
        type: null,
        unit: "days",
        amounts: { "2026-09-24": 1, "2026-09-25": 1, "2026-09-28": 1 },
      },
    ]);
  });

  it("should leave out whatever there is a request for", () => {
    // given
    const absences = calendarOf(
      BambooHrCalendarEntryBuilder.absenceOf("101").forRequest(7001),
      BambooHrCalendarEntryBuilder.absenceOf("101").forRequest(7002),
    );
    const requests = requestsOf(BambooHrTimeOffRequestBuilder.create("101").with({ id: "7001" }));

    // when
    const leave = leaveOnlyOnCalendar(absences, requests, WINDOW);

    // then
    expect(leave.map(({ requestId }) => requestId)).toEqual(["7002"]);
  });

  it("should keep to the window when somebody is away for longer than it", () => {
    // given
    const absences = calendarOf(
      BambooHrCalendarEntryBuilder.absenceOf("102").lasting("2020-01-01", "9999-12-31"),
    );

    // when
    const [{ amounts }] = leaveOnlyOnCalendar(absences, [], WINDOW);

    // then
    const days = Object.keys(amounts);
    expect([days[0], days.at(-1), days.length]).toEqual(["2026-09-21", "2026-09-30", 8]);
  });
});
