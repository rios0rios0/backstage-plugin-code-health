import type { TimeOffDay } from "../../../src/domain/entities/time_off";
import { BudgetExhaustedError, RequestBudget } from "../../../src/domain/entities/request_budget";
import type { TimeOffHarvest } from "../../../src/domain/services/time_off_enricher";
import { ProviderGateway } from "../../../src/infrastructure/http/provider_gateway";
import { BambooHrApiEnricher } from "../../../src/infrastructure/services/bamboohr_enricher";
import { BambooHrCalendarEntryBuilder } from "../../builders/bamboohr_calendar_entry_builder";
import { BambooHrEmployeeBuilder } from "../../builders/bamboohr_employee_builder";
import { BambooHrHolidayBuilder } from "../../builders/bamboohr_holiday_builder";
import { BambooHrTimeOffRequestBuilder } from "../../builders/bamboohr_time_off_request_builder";
import { RecordingLogger } from "../../doubles/recording_logger";
import { ScriptedFetch } from "../../doubles/scripted_fetch";
import { TestProviderServer, type RecordedRequest } from "../../doubles/test_provider_server";

const EMPLOYEES = "/api/v1/employees";
const REQUESTS = "/api/v1/time_off/requests";
const TYPES = "/api/v1/meta/time_off/types";
const HOLIDAYS = "/api/v1/holidays";
const WHOS_OUT = "/api/v1/time_off/whos_out";
const COUNTRIES = "/api/v1/meta/countries/options";

/** Monday to Saturday. */
const WINDOW = { from: "2026-09-21", to: "2026-09-26" };

type Reply = (request: RecordedRequest) => { status?: number; body?: unknown };

const server = new TestProviderServer();
beforeAll(async () => server.start());
afterAll(async () => server.stop());
beforeEach(() => server.reset());

const refusal = (status: number) => () => ({ status, body: { error: "Jane Doe" } });

const employeesPage = (employees: readonly unknown[], nextCursor: string | null = null) => ({
  body: { data: employees, meta: { total: employees.length, page: { limit: 2500, nextCursor } } },
});

const holidaysPage = (holidays: readonly unknown[], totalPages = 1) => ({
  body: { data: holidays, meta: { page: 1, pageSize: 100, totalPages, totalItems: 1 } },
});

const jane = () => BambooHrEmployeeBuilder.create("101").withEmail("jane@example.com");
const john = () =>
  BambooHrEmployeeBuilder.create("102")
    .with({ firstName: "John", country: "Ireland" })
    .withEmail("john@example.com");
const former = () => BambooHrEmployeeBuilder.create("90").with({ firstName: "Jim" });

/** A company of three, one of whom left inside the window, where nobody was away. */
const QUIET_COMPANY: Readonly<Record<string, Reply>> = {
  [EMPLOYEES]: () =>
    employeesPage([jane().build(), john().build(), former().whoLeftOn("2026-09-22").build()]),
  [REQUESTS]: () => ({ body: [] }),
  [TYPES]: () => ({ body: { timeOffTypes: [], defaultHours: [] } }),
  [WHOS_OUT]: () => ({ body: [] }),
  [HOLIDAYS]: () => holidaysPage([]),
};

const serve = (replies: Readonly<Record<string, Reply>> = {}): void => {
  for (const [path, reply] of Object.entries({ ...QUIET_COMPANY, ...replies })) {
    server.route((request) => (request.path === path ? reply(request) : undefined));
  }
};

const setup = (options: { ignoredTimeOffTypes?: readonly string[]; budget?: number } = {}) => {
  const logger = new RecordingLogger();
  const budget = new RequestBudget(options.budget ?? 100);
  const enricher = new BambooHrApiEnricher({
    gateway: new ProviderGateway({ logger, concurrencyPerHost: 2, maxAttempts: 1 }),
    baseUrl: server.baseUrl,
    apiKey: "fixture-token-placeholder",
    ignoredTimeOffTypes: options.ignoredTimeOffTypes ?? [],
    logger,
  });
  return { logger, budget, fetch: () => enricher.fetchWindow(WINDOW, { budget }) };
};

/** The days somebody has anything on, which is all a test needs to spell out. */
const daysOff = ({ byDay }: TimeOffHarvest): Record<string, Record<string, TimeOffDay>> =>
  Object.fromEntries(
    [...byDay].filter(([, away]) => away.size > 0).map(([day, away]) => [day, Object.fromEntries(away)]),
  );

/** Who has anything on that day, in the order BambooHR listed them. */
const awayOn = ({ byDay }: TimeOffHarvest, day: string): string[] => [
  ...(byDay.get(day) ?? new Map()).keys(),
];

const paths = (): string[] => server.requests.map(({ path }) => path);

describe("BambooHrApiEnricher", () => {
  describe("what it asks for", () => {
    it("should read a quiet company in five requests, each with the key as user name", async () => {
      // given
      serve();
      const { fetch, budget } = setup();

      // when
      await fetch();

      // then
      expect(paths()).toEqual([EMPLOYEES, REQUESTS, TYPES, WHOS_OUT, HOLIDAYS]);
      expect(budget.spent).toBe(5);
      const authorization = `Basic ${Buffer.from("fixture-token-placeholder:x").toString("base64")}`;
      for (const { headers } of server.requests) {
        expect(headers.authorization).toBe(authorization);
        expect(headers.accept).toContain("application/json");
      }
    });

    it("should ask for leave without its notes, for everybody's absences and for holidays by their first day", async () => {
      // given
      serve();

      // when
      await setup().fetch();

      // then
      const [employees, requests, , calendar, holidays] = server.requests.map(({ query }) =>
        Object.fromEntries(query),
      );
      expect(employees["page[limit]"]).toBe("2500");
      expect(employees.fields.split(",")).toEqual(
        expect.arrayContaining(["displayName", "workEmail", "terminationDate", "departmentId"]),
      );
      expect(requests).toEqual({
        start: "2026-09-21",
        end: "2026-09-26",
        status: "approved",
        excludeNote: "1",
      });
      expect(calendar).toEqual({ start: "2026-09-21", end: "2026-09-26", filter: "off" });
      expect(holidays).toEqual({
        filter: "startDate ge '2026-08-21' and startDate le '2026-09-26'",
        page: "1",
        pageSize: "100",
      });
    });

    it("should stop at the first request when the key is rejected", async () => {
      // given
      serve({ [EMPLOYEES]: refusal(401) });

      // when
      const result = setup().fetch();

      // then
      await expect(result).rejects.toMatchObject({ status: 401 });
      expect(server.requests).toHaveLength(1);
    });

    it("should stop where its allowance does instead of answering in part", async () => {
      // given
      serve();

      // when
      const result = setup({ budget: 3 }).fetch();

      // then
      await expect(result).rejects.toBeInstanceOf(BudgetExhaustedError);
    });
  });

  describe("employees", () => {
    it("should identify everybody by employee id and work e-mail", async () => {
      // given
      serve();

      // when
      const { identities } = await setup().fetch();

      // then
      const unknown = { source: "bamboohr", avatarUrl: null, profileUrl: null };
      expect(identities).toEqual([
        { ...unknown, sourceKey: "101", displayName: "Jane Doe", email: "jane@example.com" },
        { ...unknown, sourceKey: "102", displayName: "John Doe", email: "john@example.com" },
        { ...unknown, sourceKey: "90", displayName: "Jim Doe", email: null },
      ]);
    });

    it("should follow the cursor until there is no next page", async () => {
      // given
      const pages: Record<string, ReturnType<typeof employeesPage>> = {
        first: employeesPage([jane().build()], "opaque+/="),
        "opaque+/=": employeesPage([john().build(), former().whoLeftOn(null).build()]),
      };
      serve({ [EMPLOYEES]: ({ query }) => pages[query.get("page[after]") ?? "first"] });

      // when
      const { identities } = await setup().fetch();

      // then
      expect(identities.map(({ sourceKey }) => sourceKey)).toEqual(["101", "102", "90"]);
      expect(server.requestsFor(EMPLOYEES)).toHaveLength(2);
    });

    it("should fail when the pages go round in a circle", async () => {
      // given
      serve({ [EMPLOYEES]: () => employeesPage([jane().build()], "again") });

      // when
      const result = setup().fetch();

      // then
      await expect(result).rejects.toThrow("goes round in a circle");
      expect(server.requests).toHaveLength(2);
    });

    it("should ask for the people who left when the first listing has none", async () => {
      // given
      serve({
        [EMPLOYEES]: ({ query }) =>
          query.get("filter[status]") === "inactive"
            ? employeesPage([former().whoLeftOn("2026-09-22").build()])
            : employeesPage([jane().build()]),
      });

      // when
      const { identities } = await setup().fetch();

      // then
      expect(identities.map(({ sourceKey }) => sourceKey)).toEqual(["101", "90"]);
      expect(server.requestsFor(EMPLOYEES)).toHaveLength(2);
    });

    it("should count nobody twice when asking for the people who left returns everybody", async () => {
      // given
      serve({ [EMPLOYEES]: () => employeesPage([jane().build(), john().build()]) });

      // when
      const { identities } = await setup().fetch();

      // then
      expect(server.requestsFor(EMPLOYEES)).toHaveLength(2);
      expect(identities.map(({ sourceKey }) => sourceKey)).toEqual(["101", "102"]);
    });

    it("should go on without the people who left when asking for them is refused", async () => {
      // given
      serve({
        [EMPLOYEES]: (request) =>
          request.query.has("filter[status]")
            ? refusal(400)()
            : employeesPage([jane().build()]),
      });
      const { fetch, logger } = setup();

      // when
      const { identities } = await fetch();

      // then
      expect(identities.map(({ sourceKey }) => sourceKey)).toEqual(["101"]);
      expect(logger.at("warn")).toEqual([
        "BambooHR refused the employees who have left (HTTP 400), so their holidays are not known",
      ]);
    });

    it("should count somebody it cannot tell apart from the rest and leave them out", async () => {
      // given
      const nameless = BambooHrEmployeeBuilder.create("77").with({ firstName: null, lastName: null });
      serve({
        [EMPLOYEES]: () => employeesPage([jane().build(), nameless.build(), former().build()]),
        [HOLIDAYS]: () => holidaysPage([BambooHrHolidayBuilder.create("2026-09-24").build()]),
      });

      // when
      const harvest = await setup().fetch();

      // then
      expect(harvest.identities.map(({ sourceKey }) => sourceKey)).toEqual(["101", "90"]);
      expect(harvest.unrecognisable).toBe(1);
      expect(awayOn(harvest, "2026-09-24")).toEqual(["101", "90"]);
    });

    it("should leave out whoever left before the window began", async () => {
      // given
      serve({
        [EMPLOYEES]: () =>
          employeesPage([
            jane().build(),
            former().whoLeftOn("2026-09-20").build(),
            BambooHrEmployeeBuilder.create("91").whoLeftOn("2026-09-21").build(),
          ]),
        [HOLIDAYS]: () => holidaysPage([BambooHrHolidayBuilder.create("2026-09-21").build()]),
      });

      // when
      const harvest = await setup().fetch();

      // then
      expect(harvest.identities.map(({ sourceKey }) => sourceKey)).toEqual(["101", "91"]);
      expect(awayOn(harvest, "2026-09-21")).toEqual(["101", "91"]);
    });

    it("should fail when nobody is listed at all", async () => {
      // given
      serve({ [EMPLOYEES]: () => employeesPage([]) });

      // when
      const result = setup().fetch();

      // then
      await expect(result).rejects.toThrow("BambooHR listed no employees");
    });
  });

  describe("leave", () => {
    it("should answer for every day of the window when nobody was away", async () => {
      // given
      serve();

      // when
      const harvest = await setup().fetch();

      // then
      expect([...harvest.byDay.keys()]).toEqual([
        "2026-09-21",
        "2026-09-22",
        "2026-09-23",
        "2026-09-24",
        "2026-09-25",
        "2026-09-26",
      ]);
      expect(daysOff(harvest)).toEqual({});
      expect(harvest.peopleWithLeave).toBe(0);
    });

    it("should measure each person's leave by the company's hours and by their own", async () => {
      // given
      serve({
        [TYPES]: () => ({
          body: { timeOffTypes: [], defaultHours: [{ name: "Tuesday", amount: "6" }] },
        }),
        [REQUESTS]: () => ({
          body: [
            BambooHrTimeOffRequestBuilder.create("101")
              .hoursOn({ "2026-09-22": "2", "2026-09-23": 7.5 })
              .build(),
            BambooHrTimeOffRequestBuilder.create("102").daysOn({ "2026-09-23": 0.5 }).build(),
            BambooHrTimeOffRequestBuilder.create("90")
              .hoursOn({ "2026-09-23": 5, "2026-09-24": 5 })
              .build(),
          ],
        }),
      });

      // when
      const harvest = await setup().fetch();

      // then
      expect(daysOff(harvest)).toEqual({
        "2026-09-22": { "101": { leave: 0.3333, holiday: false } },
        "2026-09-23": {
          "101": { leave: 1, holiday: false },
          "102": { leave: 0.5, holiday: false },
          "90": { leave: 1, holiday: false },
        },
        "2026-09-24": { "90": { leave: 1, holiday: false } },
      });
      expect(harvest.peopleWithLeave).toBe(3);
    });

    it("should keep nothing for the days a request lists at none or outside the window", async () => {
      // given
      const longLeave = BambooHrTimeOffRequestBuilder.create("101").hoursOn({
        "2026-09-18": 8,
        "2026-09-25": 8,
        "2026-09-26": "0",
        "2026-09-28": 8,
      });
      serve({ [REQUESTS]: () => ({ body: [longLeave.build()] }) });

      // when
      const harvest = await setup().fetch();

      // then
      expect(daysOff(harvest)).toEqual({ "2026-09-25": { "101": { leave: 1, holiday: false } } });
    });

    it("should ignore the kinds of leave it is told to, though they still count as leave seen", async () => {
      // given
      serve({
        [REQUESTS]: () => ({
          body: [
            BambooHrTimeOffRequestBuilder.create("101").ofType("Work From Home").build(),
            BambooHrTimeOffRequestBuilder.create("102").with({ type: null }).build(),
          ],
        }),
      });

      // when
      const harvest = await setup({ ignoredTimeOffTypes: ["work from home"] }).fetch();

      // then
      expect(daysOff(harvest)).toEqual({ "2026-09-23": { "102": { leave: 1, holiday: false } } });
      expect(harvest.peopleWithLeave).toBe(2);
    });

    it("should count the people leave belongs to and not their requests", async () => {
      // given
      const oneOf = (day: string) =>
        BambooHrTimeOffRequestBuilder.create("101").hoursOn({ [day]: 8 }).build();
      serve({ [REQUESTS]: () => ({ body: [oneOf("2026-09-21"), oneOf("2026-09-25")] }) });

      // when
      const { peopleWithLeave } = await setup().fetch();

      // then
      expect(peopleWithLeave).toBe(1);
    });

    it("should take a full day to be eight hours when the company's schedule is refused", async () => {
      // given
      serve({
        [TYPES]: refusal(403),
        [REQUESTS]: () => ({ body: [BambooHrTimeOffRequestBuilder.create("101").build()] }),
      });
      const { fetch, logger } = setup();

      // when
      const harvest = await fetch();

      // then
      expect(daysOff(harvest)).toEqual({ "2026-09-23": { "101": { leave: 1, holiday: false } } });
      expect(logger.at("warn")).toEqual([
        "BambooHR refused the hours in a working day (HTTP 403), so a full day of leave is taken " +
          "to be eight hours",
      ]);
    });
  });

  describe("leave only the who's-out calendar shows", () => {
    it("should take it in whole days, beside the requests the key's owner can see", async () => {
      // given
      serve({
        [REQUESTS]: () => ({
          body: [BambooHrTimeOffRequestBuilder.create("101").hoursOn({ "2026-09-23": 4 }).build()],
        }),
        [WHOS_OUT]: () => ({
          body: [
            BambooHrCalendarEntryBuilder.absenceOf("101").build(),
            BambooHrCalendarEntryBuilder.absenceOf("102")
              .forRequest(7002)
              .lasting("2026-09-24", "2026-09-27")
              .build(),
          ],
        }),
      });
      const { fetch, logger } = setup();

      // when
      const harvest = await fetch();

      // then
      expect(daysOff(harvest)).toEqual({
        "2026-09-23": { "101": { leave: 0.5, holiday: false } },
        "2026-09-24": { "102": { leave: 1, holiday: false } },
        "2026-09-25": { "102": { leave: 1, holiday: false } },
      });
      expect(harvest.peopleWithLeave).toBe(2);
      expect(logger.at("warn")).toEqual([]);
      expect(logger.at("info")).toEqual([
        "BambooHR shows the leave of 1 of 3 employees on its who's-out calendar only, so every " +
          "day of it is taken to be a whole one",
      ]);
    });

    it("should not bring back a kind of leave that is ignored", async () => {
      // given
      serve({
        [REQUESTS]: () => ({
          body: [BambooHrTimeOffRequestBuilder.create("101").ofType("Work from home").build()],
        }),
        [WHOS_OUT]: () => ({ body: [BambooHrCalendarEntryBuilder.absenceOf("101").build()] }),
      });
      const { fetch, logger } = setup({ ignoredTimeOffTypes: ["Work from home"] });

      // when
      const harvest = await fetch();

      // then
      expect(daysOff(harvest)).toEqual({});
      expect(logger.messages).toEqual([]);
    });

    it("should warn that none of it could be ignored when there are kinds to ignore", async () => {
      // given
      serve({
        [WHOS_OUT]: () => ({ body: [BambooHrCalendarEntryBuilder.absenceOf("102").build()] }),
      });
      const { fetch, logger } = setup({ ignoredTimeOffTypes: ["Work from home"] });

      // when
      const harvest = await fetch();

      // then
      expect(awayOn(harvest, "2026-09-23")).toEqual(["102"]);
      expect(logger.at("warn")).toEqual([
        "BambooHR shows the leave of 1 of 3 employees on its who's-out calendar only, so every " +
          "day of it is taken to be a whole one. The calendar does not say what kind of leave it " +
          "is either, so `ignoredTimeOffTypes` was not applied to it",
      ]);
    });

    it("should go on without the calendar when it is refused", async () => {
      // given
      serve({
        [REQUESTS]: () => ({ body: [BambooHrTimeOffRequestBuilder.create("101").build()] }),
        [WHOS_OUT]: refusal(403),
        [HOLIDAYS]: () => holidaysPage([BambooHrHolidayBuilder.create("2026-09-24").build()]),
      });
      const { fetch, logger } = setup();

      // when
      const harvest = await fetch();

      // then
      expect(Object.keys(daysOff(harvest))).toEqual(["2026-09-23", "2026-09-24"]);
      expect(harvest.peopleWithLeave).toBe(1);
      expect(logger.at("warn")).toEqual([
        "BambooHR refused its who's-out calendar (HTTP 403), so leave counts only where the API " +
          "key's owner can see the request for it",
      ]);
    });
  });

  describe("holidays", () => {
    it("should give each holiday to whoever it is for, beside the leave they took", async () => {
      // given
      serve({
        [REQUESTS]: () => ({
          body: [
            BambooHrTimeOffRequestBuilder.create("101").daysOn({ "2026-09-24": 0.5 }).build(),
            BambooHrTimeOffRequestBuilder.create("102").daysOn({ "2026-09-24": 1 }).build(),
          ],
        }),
        [HOLIDAYS]: () =>
          holidaysPage([
            BambooHrHolidayBuilder.create("2026-09-24").for({ exemptEmployeeIds: [102] }).build(),
          ]),
      });

      // when
      const harvest = await setup().fetch();

      // then
      expect(daysOff(harvest)).toEqual({
        "2026-09-24": {
          "101": { leave: 0.5, holiday: true },
          "102": { leave: 1, holiday: false },
          "90": { leave: 0, holiday: true },
        },
      });
    });

    it("should keep only the days inside the window of a holiday longer than it", async () => {
      // given
      serve({
        [HOLIDAYS]: () =>
          holidaysPage([
            BambooHrHolidayBuilder.create("2026-09-18").until("2026-09-21").build(),
            BambooHrHolidayBuilder.create("2026-09-26").until("9999-12-31").build(),
          ]),
      });

      // when
      const harvest = await setup().fetch();

      // then
      expect(Object.keys(daysOff(harvest))).toEqual(["2026-09-21", "2026-09-26"]);
    });

    it("should read every page of them", async () => {
      // given
      const pages: Record<string, unknown> = {
        "1": BambooHrHolidayBuilder.create("2026-09-21").build(),
        "2": BambooHrHolidayBuilder.create("2026-09-22").build(),
        "3": BambooHrHolidayBuilder.create("2026-09-23").build(),
      };
      serve({ [HOLIDAYS]: ({ query }) => holidaysPage([pages[query.get("page") ?? ""]], 3) });

      // when
      const harvest = await setup().fetch();

      // then
      expect(Object.keys(daysOff(harvest))).toEqual(["2026-09-21", "2026-09-22", "2026-09-23"]);
      expect(server.requestsFor(HOLIDAYS)).toHaveLength(3);
    });

    it("should look countries up only when a holiday is limited to one", async () => {
      // given
      serve({
        [HOLIDAYS]: () =>
          holidaysPage([BambooHrHolidayBuilder.create("2026-09-24").inCountries("JP").build()]),
        [COUNTRIES]: () => ({
          body: [
            { id: "31", name: "Japan", isoCode: "JP" },
            { id: "38", name: "Ireland", isoCode: "IE" },
          ],
        }),
      });

      // when
      const harvest = await setup().fetch();

      // then: John is in Ireland, and nobody else says where they are.
      expect(awayOn(harvest, "2026-09-24")).toEqual(["101", "90"]);
      expect(server.requestsFor(COUNTRIES)).toHaveLength(1);
    });

    it("should give a holiday of some countries to everybody when their list is refused", async () => {
      // given
      serve({
        [HOLIDAYS]: () =>
          holidaysPage([BambooHrHolidayBuilder.create("2026-09-24").inCountries("JP").build()]),
        [COUNTRIES]: refusal(404),
      });
      const { fetch, logger } = setup();

      // when
      const harvest = await fetch();

      // then
      expect(awayOn(harvest, "2026-09-24")).toEqual(["101", "102", "90"]);
      expect(logger.at("warn")).toEqual([
        "BambooHR refused its list of countries (HTTP 404), so a holiday limited to some " +
          "countries is given to everybody",
      ]);
    });

    it.each([400, 403, 404, 422])(
      "should read them off the who's-out calendar when they are refused with a %d",
      async (status) => {
        // given
        serve({
          [HOLIDAYS]: refusal(status),
          [WHOS_OUT]: () => ({ body: [BambooHrCalendarEntryBuilder.holiday().build()] }),
        });
        const { fetch, logger } = setup();

        // when
        const harvest = await fetch();

        // then
        expect(Object.keys(daysOff(harvest))).toEqual(["2026-09-24"]);
        expect(awayOn(harvest, "2026-09-24")).toEqual(["101", "102", "90"]);
        expect(server.requestsFor(WHOS_OUT)).toHaveLength(1);
        expect(logger.at("warn")).toEqual([
          `BambooHR refused the company holidays (HTTP ${status}), so the ones on its who's-out ` +
            "calendar are given to everybody, whoever they are for",
        ]);
      },
    );

    it("should fail when both places that hold them refuse", async () => {
      // given
      serve({ [HOLIDAYS]: refusal(403), [WHOS_OUT]: refusal(403) });

      // when
      const result = setup().fetch();

      // then
      await expect(result).rejects.toMatchObject({ status: 403 });
    });
  });

  describe("anything but an answer", () => {
    it.each([
      ["leave", REQUESTS, 500],
      ["the hours in a day", TYPES, 503],
      ["who is out", WHOS_OUT, 500],
      ["holidays", HOLIDAYS, 500],
      ["holidays, for now", HOLIDAYS, 429],
    ])("should fail the whole window when BambooHR cannot give %s", async (_case, path, status) => {
      // given
      serve({ [path]: refusal(status) });

      // when
      const result = setup().fetch();

      // then
      await expect(result).rejects.toMatchObject({ status });
    });

    it("should fail when a login page comes back in place of an answer", async () => {
      // given
      const logger = new RecordingLogger();
      const login = new ScriptedFetch().withReplies({ status: 200, body: "<html>Log in</html>" });
      const enricher = new BambooHrApiEnricher({
        gateway: new ProviderGateway({ logger, concurrencyPerHost: 2, fetch: login.fetch }),
        baseUrl: "https://acme.bamboohr.com",
        apiKey: "fixture-token-placeholder",
        ignoredTimeOffTypes: [],
        logger,
      });

      // when
      const result = enricher.fetchWindow(WINDOW, { budget: new RequestBudget(100) });

      // then
      await expect(result).rejects.toThrow("BambooHR's answer about its employees was not JSON");
      expect(login.calls).toHaveLength(1);
    });

    it("should stop when the pass is", async () => {
      // given
      serve();
      const controller = new AbortController();
      controller.abort();
      const logger = new RecordingLogger();
      const enricher = new BambooHrApiEnricher({
        gateway: new ProviderGateway({ logger, concurrencyPerHost: 2, maxAttempts: 1 }),
        baseUrl: server.baseUrl,
        apiKey: "fixture-token-placeholder",
        ignoredTimeOffTypes: [],
        logger,
      });

      // when
      const result = enricher.fetchWindow(WINDOW, {
        budget: new RequestBudget(100),
        signal: controller.signal,
      });

      // then
      await expect(result).rejects.toThrow();
      expect(server.requests).toEqual([]);
    });
  });
});
