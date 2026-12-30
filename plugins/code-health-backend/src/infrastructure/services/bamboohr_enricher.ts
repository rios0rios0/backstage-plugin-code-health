import type { LoggerService } from "@backstage/backend-plugin-api";
import { addDays, daysInRange, type Day } from "../../domain/entities/day";
import { ProviderRequestError } from "../../domain/entities/provider_errors";
import type { TimeOffDay } from "../../domain/entities/time_off";
import type { EnrichmentContext } from "../../domain/services/snapshot_enricher";
import {
  UnreadableTimeOffError,
  type TimeOffEnricher,
  type TimeOffHarvest,
  type TimeOffWindow,
} from "../../domain/services/time_off_enricher";
import type { ProviderGateway } from "../http/provider_gateway";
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
  type BambooHrCalendar,
  type BambooHrEmployee,
  type BambooHrHoliday,
  type BambooHrLeave,
} from "./bamboohr_node";

/** Who somebody is, and the values on their record a holiday can be limited to. */
const EMPLOYEE_FIELDS = [
  "displayName",
  "workEmail",
  "terminationDate",
  "country",
  "countryId",
  "departmentId",
  "divisionId",
  "locationId",
  "employmentStatusId",
  "jobTitleId",
].join(",");

/** The largest page each of the two paged resources serves. */
const EMPLOYEES_PER_PAGE = "2500";
const HOLIDAYS_PER_PAGE = "100";

/**
 * How long before the window a holiday reaching into it can have started.
 *
 * Holidays are asked for by the day they start, because one that lasts a day
 * has no end date to ask by and the filter has no "or".
 */
const LONGEST_HOLIDAY_DAYS = 31;

/**
 * Statuses that say a resource cannot be read with this key, or not this way.
 *
 * Tomorrow's answer would be the same, so the pass goes on without it. A 401 is
 * not one of them: the key itself is bad, and there is nothing to go on with.
 * Nor is a 429, which only says to come back later.
 */
const REFUSALS: readonly number[] = [400, 403, 404, 422];

const peopleOf = (leave: readonly BambooHrLeave[]): number =>
  new Set(leave.map(({ employeeId }) => employeeId)).size;

export interface BambooHrApiEnricherOptions {
  readonly gateway: ProviderGateway;
  /** Site root, such as `https://acme.bamboohr.com`. Tests point it at their own server. */
  readonly baseUrl: string;
  readonly apiKey: string;
  /** Kinds of leave that are still working days, by the name the company gives them. */
  readonly ignoredTimeOffTypes: readonly string[];
  readonly logger: LoggerService;
}

/**
 * Reads holidays and approved leave from BambooHR.
 *
 * Four things about its API drive the code below.
 *
 * 1. **A rejected key must not be repeated.** One used over and over has the API
 *    switched off for a while. The employees are asked for first and a refusal
 *    there ends the pass, so a bad key costs one request a day.
 * 2. **Leave the key's owner may not see is left out without a word.** The
 *    who's-out calendar has everybody's, without the hours, so what the
 *    requests lack is taken from there. The harvest still says how many people
 *    there is leave for, and whoever stores it decides what hardly any means.
 * 3. **A holiday is not always everybody's.** It can be limited to countries, to
 *    departments and the like, or to people by name, so the employee record is
 *    asked for the values those limits are written in.
 * 4. **An answer can be a login page.** Everything is read against the
 *    documented shape, and one answer that does not fit fails the whole pass.
 */
export class BambooHrApiEnricher implements TimeOffEnricher {
  private readonly headers: Readonly<Record<string, string>>;
  private readonly ignoredTypes: ReadonlySet<string>;

  constructor(private readonly options: BambooHrApiEnricherOptions) {
    // The key goes in as the user name. Any password is accepted.
    const credentials = Buffer.from(`${options.apiKey}:x`).toString("base64");
    this.headers = { Authorization: `Basic ${credentials}` };
    this.ignoredTypes = new Set(
      options.ignoredTimeOffTypes.map((type) => type.trim().toLowerCase()),
    );
  }

  async fetchWindow(window: TimeOffWindow, context: EnrichmentContext): Promise<TimeOffHarvest> {
    const { from, to } = window;
    const everybody = await this.everybody(context);
    // Somebody who left before the window began has nothing in it, and would
    // only sit on the Identities screen waiting for a link that changes nothing.
    const employed = everybody.filter(({ leftOn }) => leftOn === null || leftOn >= from);
    // Neither a name nor an address could be anybody's, so nobody could link it.
    const employees = employed.filter(
      ({ displayName, email }) => displayName !== null || email !== null,
    );

    const requests = await this.get(
      "/api/v1/time_off/requests",
      { start: from, end: to, status: "approved", excludeNote: "1" },
      readLeave,
      context,
    );
    const fullDayHours = await this.fullDayHours(context);
    const calendar = await this.whosOut(window, context);
    const holidays = await this.holidays(window, calendar, context);
    const countryCodes = await this.countryCodesFor(holidays, context);

    const unrequested = leaveOnlyOnCalendar(calendar?.absences ?? [], requests, window);
    this.reportUnrequested(unrequested, employees.length);

    const leave = leaveByDay(
      [
        ...requests.filter(
          ({ type }) => type === null || !this.ignoredTypes.has(type.toLowerCase()),
        ),
        ...unrequested,
      ],
      fullDayHours,
    );
    const given = holidays.map((holiday) => ({
      ...holiday,
      people: employees.filter((person) => isGivenTo(holiday, person, countryCodes)),
    }));
    const awayOn = (day: Day): ReadonlyMap<string, TimeOffDay> => {
      const taken = leave.get(day) ?? new Map<string, number>();
      const onHoliday = new Set(
        given
          .filter((holiday) => holiday.from <= day && day <= holiday.to)
          .flatMap(({ people }) => people.map(({ id }) => id)),
      );
      return new Map(
        [...new Set([...taken.keys(), ...onHoliday])].map((id) => [
          id,
          { leave: taken.get(id) ?? 0, holiday: onHoliday.has(id) },
        ]),
      );
    };

    return {
      identities: employees.map(({ id, displayName, email }) => ({
        source: "bamboohr",
        sourceKey: id,
        displayName,
        email,
        avatarUrl: null,
        profileUrl: null,
      })),
      unrecognisable: employed.length - employees.length,
      peopleWithLeave: peopleOf([...requests, ...unrequested]),
      byDay: new Map(daysInRange(from, to).map((day) => [day, awayOn(day)])),
    };
  }

  /**
   * Everybody the company employs, and everybody it used to.
   *
   * Somebody who left is still on the dashboard for the months before they did.
   * The documentation does not say whether a plain listing includes them, so a
   * second one asks for them alone when the first turns out not to.
   */
  private async everybody(context: EnrichmentContext): Promise<readonly BambooHrEmployee[]> {
    const listed = await this.employees({}, context);
    // Nobody at all would empty every day already stored.
    if (listed.length === 0) throw new UnreadableTimeOffError("BambooHR listed no employees");
    if (listed.some(({ inactive }) => inactive)) return listed;

    const left = await this.unlessRefused(
      "the employees who have left",
      () => this.employees({ "filter[status]": "inactive" }, context),
      "their holidays are not known",
    );
    // Whoever else comes back was in the first listing already.
    return [...listed, ...(left ?? []).filter(({ inactive }) => inactive)];
  }

  private async employees(
    query: Readonly<Record<string, string>>,
    context: EnrichmentContext,
    cursors: readonly string[] = [],
  ): Promise<readonly BambooHrEmployee[]> {
    const { data, meta } = await this.get(
      "/api/v1/employees",
      { fields: EMPLOYEE_FIELDS, "page[limit]": EMPLOYEES_PER_PAGE, ...query },
      readEmployees,
      context,
    );
    const { nextCursor } = meta.page;
    if (nextCursor === null) return data;
    // Following a cursor that came back would spend the whole allowance on one
    // page.
    if (cursors.includes(nextCursor)) {
      throw new UnreadableTimeOffError("BambooHR's list of employees goes round in a circle");
    }

    const rest = await this.employees({ ...query, "page[after]": nextCursor }, context, [
      ...cursors,
      nextCursor,
    ]);
    return [...data, ...rest];
  }

  private async fullDayHours(context: EnrichmentContext): Promise<ReadonlyMap<number, number>> {
    const hours = await this.unlessRefused(
      "the hours in a working day",
      () => this.get("/api/v1/meta/time_off/types", {}, readFullDayHours, context),
      "a full day of leave is taken to be eight hours",
    );
    return hours ?? new Map();
  }

  /** `filter=off` asks for everybody, whatever the key's owner has their calendar show. */
  private async whosOut(
    { from, to }: TimeOffWindow,
    context: EnrichmentContext,
  ): Promise<BambooHrCalendar | null> {
    return this.unlessRefused(
      "its who's-out calendar",
      () =>
        this.get(
          "/api/v1/time_off/whos_out",
          { start: from, end: to, filter: "off" },
          readWhosOut,
          context,
        ),
      "leave counts only where the API key's owner can see the request for it",
    );
  }

  /** Says whose leave is known without its hours, and what could not be done about it. */
  private reportUnrequested(leave: readonly BambooHrLeave[], employees: number): void {
    if (leave.length === 0) return;

    const { logger } = this.options;
    const found =
      `BambooHR shows the leave of ${peopleOf(leave)} of ${employees} employees on its ` +
      "who's-out calendar only, so every day of it is taken to be a whole one";
    if (this.ignoredTypes.size === 0) {
      logger.info(found);
      return;
    }
    logger.warn(
      `${found}. The calendar does not say what kind of leave it is either, so ` +
        "`ignoredTimeOffTypes` was not applied to it",
    );
  }

  private async holidays(
    window: TimeOffWindow,
    calendar: BambooHrCalendar | null,
    context: EnrichmentContext,
  ): Promise<readonly BambooHrHoliday[]> {
    const read = () => this.companyHolidays(window, context);
    // With no calendar to fall back on, a refusal here is the pass's own.
    if (calendar === null) return read();

    const holidays = await this.unlessRefused(
      "the company holidays",
      read,
      "the ones on its who's-out calendar are given to everybody, whoever they are for",
    );
    return holidays ?? calendar.holidays;
  }

  private async companyHolidays(
    window: TimeOffWindow,
    context: EnrichmentContext,
    page = 1,
  ): Promise<readonly BambooHrHoliday[]> {
    const earliest = addDays(window.from, -LONGEST_HOLIDAY_DAYS);
    const { data, meta } = await this.get(
      "/api/v1/holidays",
      {
        filter: `startDate ge '${earliest}' and startDate le '${window.to}'`,
        page: String(page),
        pageSize: HOLIDAYS_PER_PAGE,
      },
      readHolidays,
      context,
    );
    if (page >= meta.totalPages) return data;
    return [...data, ...(await this.companyHolidays(window, context, page + 1))];
  }

  /** The countries by code, asked for only when some holiday is limited to one. */
  private async countryCodesFor(
    holidays: readonly BambooHrHoliday[],
    context: EnrichmentContext,
  ): Promise<ReadonlyMap<string, string>> {
    if (holidays.every(({ audience }) => audience.countryCodes.size === 0)) return new Map();

    const codes = await this.unlessRefused(
      "its list of countries",
      () => this.get("/api/v1/meta/countries/options", {}, readCountryCodes, context),
      "a holiday limited to some countries is given to everybody",
    );
    return codes ?? new Map();
  }

  /**
   * Reads something the pass can do without, and says what that costs when
   * BambooHR refuses it. Any other failure is the pass's own.
   */
  private async unlessRefused<T>(
    subject: string,
    read: () => Promise<T>,
    consequence: string,
  ): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof ProviderRequestError) || !REFUSALS.includes(error.status)) throw error;
      this.options.logger.warn(
        `BambooHR refused ${subject} (HTTP ${error.status}), so ${consequence}`,
      );
      return null;
    }
  }

  private async get<T>(
    path: string,
    query: Readonly<Record<string, string>>,
    read: (body: string) => T,
    context: EnrichmentContext,
  ): Promise<T> {
    const url = new URL(path, this.options.baseUrl);
    url.search = new URLSearchParams(query).toString();

    const response = await this.options.gateway.request(
      {
        url: url.toString(),
        headers: this.headers,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      },
      context.budget,
    );
    return read(response.body);
  }
}
