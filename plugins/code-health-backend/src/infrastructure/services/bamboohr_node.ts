import { z } from "zod";
import { daysInRange, isDay, isWeekend, startOfDay, type Day } from "../../domain/entities/day";
import { normalizeSourceKey } from "../../domain/entities/identity";
import {
  UnreadableTimeOffError,
  type TimeOffWindow,
} from "../../domain/services/time_off_enricher";

/** An employee record, less everything this plugin has no use for. */
export interface BambooHrEmployee {
  readonly id: string;
  readonly displayName: string | null;
  readonly email: string | null;
  /** Whether they have left, as far as the key can tell. */
  readonly inactive: boolean;
  /** The day an inactive person left, or null when the record does not say. */
  readonly leftOn: Day | null;
  /** Their country by its id and by its name, whichever the key can read. */
  readonly countryKeys: readonly string[];
  /** Their department, division, location, employment status and job title. */
  readonly listValueIds: readonly string[];
}

/** An approved request, less who approved it and why it was made. */
export interface BambooHrLeave {
  /** The who's-out calendar lists the same leave under the same id. */
  readonly requestId: string;
  readonly employeeId: string;
  /** What the company calls this kind of leave. Read to ignore some, never kept. */
  readonly type: string | null;
  readonly unit: "hours" | "days";
  readonly amounts: Readonly<Record<Day, number>>;
}

/** Somebody away on the who's-out calendar, which gives no hours and no kind. */
export interface BambooHrAbsence {
  readonly requestId: string;
  readonly employeeId: string;
  readonly from: Day;
  readonly to: Day;
}

/** Who a holiday goes to. An empty set narrows nothing. */
interface HolidayAudience {
  /** Whether it goes to nobody but the people it names. */
  readonly namedPeopleOnly: boolean;
  readonly countryCodes: ReadonlySet<string>;
  readonly listValueIds: ReadonlySet<string>;
  readonly specificEmployeeIds: ReadonlySet<string>;
  readonly additionalEmployeeIds: ReadonlySet<string>;
  readonly exemptEmployeeIds: ReadonlySet<string>;
}

export interface BambooHrHoliday {
  readonly from: Day;
  readonly to: Day;
  readonly audience: HolidayAudience;
}

export interface BambooHrCalendar {
  readonly absences: readonly BambooHrAbsence[];
  readonly holidays: readonly BambooHrHoliday[];
}

/** A full day wherever the company's own schedule does not give one. */
const HOURS_IN_A_FULL_DAY = 8;

/**
 * How much of a day has to be taken for the whole of it to be gone.
 *
 * A day off is booked at whatever number of hours somebody's contract gives
 * their days, and seven of the company's eight is a day off all the same.
 * Nobody is expected to do a day's work in what would be left of it.
 */
const WHOLE_DAY_FROM = 0.85;

/** In the order `Date.getUTCDay` counts them. */
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const EVERYBODY: HolidayAudience = {
  namedPeopleOnly: false,
  countryCodes: new Set(),
  listValueIds: new Set(),
  specificEmployeeIds: new Set(),
  additionalEmployeeIds: new Set(),
  exemptEmployeeIds: new Set(),
};

const day = z.string().refine(isDay);

/** Null for text the key's owner may not read as well as for text nobody entered. */
const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || null);

/** Ids are strings in one resource and numbers in the next. */
const id = z
  .union([z.string(), z.number()])
  .transform((value) => normalizeSourceKey(String(value)));
const requiredId = id.pipe(z.string().min(1));
const optionalId = id.nullish().transform((value) => value || null);
const idSet = z
  .array(requiredId)
  .nullish()
  .transform((ids): ReadonlySet<string> => new Set(ids));

/** Amounts are numbers in one resource and decimal strings in the next. */
const amount = z.union([
  z.number().nonnegative(),
  z
    .string()
    .regex(/^\d+(?:\.\d+)?$/u)
    .transform(Number),
]);

const present = (values: readonly (string | null)[]): string[] =>
  values.filter((value) => value !== null);

const employee = z
  .object({
    employeeId: requiredId,
    displayName: text,
    preferredName: text,
    firstName: text,
    lastName: text,
    workEmail: text,
    status: text,
    terminationDate: text,
    countryId: optionalId,
    country: text,
    departmentId: optionalId,
    divisionId: optionalId,
    locationId: optionalId,
    employmentStatusId: optionalId,
    jobTitleId: optionalId,
  })
  .transform((record): BambooHrEmployee => {
    const { status, terminationDate } = record;
    const lastDay = terminationDate !== null && isDay(terminationDate) ? terminationDate : null;
    // A key can be shown the day somebody left and not the status that goes
    // with it. An active person with such a day is one who came back.
    const inactive = status === null ? lastDay !== null : status.toLowerCase() === "inactive";
    const name = present([record.preferredName ?? record.firstName, record.lastName]).join(" ");

    return {
      id: record.employeeId,
      displayName: record.displayName ?? (name || null),
      email: record.workEmail,
      inactive,
      leftOn: inactive ? lastDay : null,
      countryKeys: present([record.countryId, record.country?.toLowerCase() ?? null]),
      listValueIds: present([
        record.departmentId,
        record.divisionId,
        record.locationId,
        record.employmentStatusId,
        record.jobTitleId,
      ]),
    };
  });

const leave = z
  .object({
    id: requiredId,
    employeeId: requiredId,
    type: z.object({ name: text }).nullish(),
    amount: z.object({ unit: z.enum(["hours", "days"]) }),
    dates: z.union([
      z.record(day, amount),
      // A map with nothing in it can arrive as an empty list.
      z.tuple([]).transform((): Record<Day, number> => ({})),
    ]),
  })
  .transform(
    (request): BambooHrLeave => ({
      requestId: request.id,
      employeeId: request.employeeId,
      type: request.type?.name ?? null,
      unit: request.amount.unit,
      amounts: request.dates,
    }),
  );

const holiday = z
  .object({
    startDate: day,
    endDate: day.nullish(),
    countryCodes: z.array(z.string()).nullish(),
    audience: z
      .object({
        mode: text,
        filterListValueIds: idSet,
        specificEmployeeIds: idSet,
        additionalEmployeeIds: idSet,
        exemptEmployeeIds: idSet,
      })
      .transform(({ mode, filterListValueIds, ...named }) => ({
        ...named,
        namedPeopleOnly: mode === "SPECIFIC_EMPLOYEES",
        listValueIds: filterListValueIds,
      }))
      .nullish(),
  })
  .transform(
    ({ startDate, endDate, countryCodes, audience }): BambooHrHoliday => ({
      from: startDate,
      to: endDate ?? startDate,
      audience: {
        ...(audience ?? EVERYBODY),
        countryCodes: new Set(countryCodes?.map((code) => code.trim().toLowerCase())),
      },
    }),
  );

/**
 * Reads an answer whole, or refuses it.
 *
 * Neither a JSON error nor a schema error is passed on. The first quotes the
 * text it stopped at and the second can quote a value, and both come out of
 * people's employee records. What is said instead is which field was not as
 * documented, by the name the contract gives it.
 */
const reader =
  <T>(subject: string, schema: z.ZodType<T>) =>
  (body: string): T => {
    let answer: unknown;
    try {
      answer = JSON.parse(body);
    } catch {
      throw new UnreadableTimeOffError(`BambooHR's answer about ${subject} was not JSON`);
    }

    const { success, data, error } = schema.safeParse(answer);
    if (success) return data;

    const names = error.issues
      .slice(0, 1)
      .flatMap(({ path }) => path.filter((part) => typeof part === "string"));
    // `dates` is the one field whose keys are the answer's own, so nothing under
    // it is a name out of the contract.
    const field = names.slice(0, names.includes("dates") ? names.indexOf("dates") + 1 : undefined);
    const where = field.length === 0 ? "" : ` at \`${field.join(".")}\``;
    throw new UnreadableTimeOffError(
      `BambooHR's answer about ${subject} was not as documented${where}`,
    );
  };

export const readEmployees = reader(
  "its employees",
  z.object({
    data: z.array(employee),
    // Without this there is no telling the last page from the first of many.
    meta: z.object({ page: z.object({ nextCursor: text }) }),
  }),
);

export const readLeave = reader("approved leave", z.array(leave));

/** Hours in a full day of each weekday, as `Date.getUTCDay` numbers them. */
export const readFullDayHours = reader(
  "the hours in a working day",
  z
    .object({ defaultHours: z.array(z.object({ name: z.string(), amount })) })
    .transform(
      ({ defaultHours }): ReadonlyMap<number, number> =>
        // A name that is no weekday lands under -1, which no day ever asks for.
        new Map(
          defaultHours
            .filter((entry) => entry.amount > 0)
            .map((entry) => [WEEKDAYS.indexOf(entry.name.trim().toLowerCase()), entry.amount]),
        ),
    ),
);

export const readHolidays = reader(
  "the company holidays",
  z.object({ data: z.array(holiday), meta: z.object({ totalPages: z.number().int() }) }),
);

const absenceEntry = z
  .object({
    type: z.literal("timeOff"),
    id: requiredId,
    employeeId: requiredId,
    start: day,
    end: day,
  })
  .transform(({ id: requestId, employeeId, start, end }) => ({
    absences: [{ requestId, employeeId, from: start, to: end }],
    holidays: [],
  }));

/** The calendar does not say who a holiday is for. */
const holidayEntry = z
  .object({ type: z.literal("holiday"), start: day, end: day })
  .transform(({ start, end }) => ({
    absences: [],
    holidays: [{ from: start, to: end, audience: EVERYBODY }],
  }));

/** An entry of a type the contract does not have yet says nothing about a day off. */
const otherEntry = z
  .object({ type: z.string().refine((type) => type !== "timeOff" && type !== "holiday") })
  .transform(() => ({ absences: [], holidays: [] }));

/** Everybody who is away and the company holidays, off the who's-out calendar. */
export const readWhosOut = reader(
  "who is out",
  z.array(z.union([absenceEntry, holidayEntry, otherEntry])).transform(
    (entries): BambooHrCalendar => ({
      absences: entries.flatMap(({ absences }) => absences),
      holidays: entries.flatMap(({ holidays }) => holidays),
    }),
  ),
);

/** The code of each country, under its id, its name and the code itself. */
export const readCountryCodes = reader(
  "its countries",
  z
    .array(z.object({ id: requiredId, name: z.string(), isoCode: text }))
    .transform((countries): ReadonlyMap<string, string> =>
      new Map(
        countries.flatMap(({ id: countryId, name, isoCode }) => {
          if (isoCode === null) return [];
          const code = isoCode.toLowerCase();
          return [countryId, name.trim().toLowerCase(), code].map((key) => [key, code] as const);
        }),
      ),
    ),
);

/**
 * The leave the who's-out calendar has and the requests do not, in whole days.
 *
 * A key is shown the requests its owner may see, which for most people is their
 * own and those of whoever reports to them. The calendar is the one place that
 * shows everybody's. All it says is the first day and the last, so each weekday
 * from one to the other is taken whole. That can give somebody half a day too
 * much, where doing without the calendar holds a whole vacation against them.
 */
export const leaveOnlyOnCalendar = (
  absences: readonly BambooHrAbsence[],
  requests: readonly BambooHrLeave[],
  window: TimeOffWindow,
): readonly BambooHrLeave[] => {
  const requested = new Set(requests.map(({ requestId }) => requestId));
  return absences
    .filter(({ requestId }) => !requested.has(requestId))
    .map(({ requestId, employeeId, from, to }) => {
      const days = daysInRange(
        from > window.from ? from : window.from,
        to < window.to ? to : window.to,
      );
      return {
        requestId,
        employeeId,
        type: null,
        unit: "days",
        amounts: Object.fromEntries(days.filter((on) => !isWeekend(on)).map((on) => [on, 1])),
      };
    });
};

/**
 * How long somebody's own working day is, where their leave makes it plain.
 *
 * A request that takes the same number of hours off every day of several is
 * for whole days, so that is how long the person's day is. The longest such
 * number stands. One of half the company's day or less never does, because a
 * run of half days is far likelier than a contract as short as that.
 */
const ownHoursOf = (
  requests: readonly BambooHrLeave[],
  companyHoursOn: (day: Day) => number,
): ReadonlyMap<string, number> => {
  const own = new Map<string, number>();
  for (const { employeeId, unit, amounts } of requests) {
    // A weekend or a holiday in the middle of a request is listed at nothing.
    const [first, ...rest] = Object.entries(amounts).filter(([, taken]) => taken > 0);
    if (unit !== "hours" || first === undefined || rest.length === 0) continue;

    const [, hours] = first;
    const isPlain = [first, ...rest].every(
      ([on, taken]) => taken === hours && taken > companyHoursOn(on) / 2,
    );
    if (isPlain) own.set(employeeId, Math.max(hours, own.get(employeeId) ?? 0));
  }
  return own;
};

/**
 * How much of each day each person took off, from a sliver of it to exactly 1.
 *
 * Hours are measured against a full day of the company's or of the person's
 * own, whichever is shorter. Everything somebody took of one day is added up
 * before it is held against {@link WHOLE_DAY_FROM}, because a day off can be
 * booked in two halves.
 */
export const leaveByDay = (
  requests: readonly BambooHrLeave[],
  fullDayHours: ReadonlyMap<number, number>,
): ReadonlyMap<Day, ReadonlyMap<string, number>> => {
  const companyHoursOn = (on: Day): number =>
    fullDayHours.get(startOfDay(on).getUTCDay()) ?? HOURS_IN_A_FULL_DAY;
  const ownHours = ownHoursOf(requests, companyHoursOn);

  const byDay = new Map<Day, Map<string, number>>();
  for (const { employeeId, unit, amounts } of requests) {
    for (const [on, taken] of Object.entries(amounts)) {
      if (taken === 0) continue;
      const fullDay =
        unit === "days" ? 1 : Math.min(companyHoursOn(on), ownHours.get(employeeId) ?? Infinity);
      const people = byDay.get(on) ?? new Map<string, number>();
      byDay.set(on, people.set(employeeId, (people.get(employeeId) ?? 0) + taken / fullDay));
    }
  }

  const settled = (share: number): number =>
    share >= WHOLE_DAY_FROM ? 1 : Math.round(share * 10_000) / 10_000;
  return new Map(
    [...byDay].map(([on, people]) => [
      on,
      new Map([...people].map(([employeeId, share]) => [employeeId, settled(share)])),
    ]),
  );
};

/**
 * Whether a filter lets somebody through.
 *
 * It does when there is nothing to narrow by, and also when nothing is known
 * about the person. A day off given by mistake costs them little; one withheld
 * by mistake is a working day they are marked down for.
 */
const passes = (filter: ReadonlySet<string>, values: readonly string[]): boolean =>
  filter.size === 0 || values.length === 0 || values.some((value) => filter.has(value));

/**
 * Whether a holiday goes to this person.
 *
 * People named one by one come first, because a name says more than a rule
 * does: an exempt person is left out, then an additional one let in, whatever
 * the filters say. The rest is the contract's: a holiday for specific people is
 * for them alone, and any other is for everybody its filters let through.
 */
export const isGivenTo = (
  { audience }: BambooHrHoliday,
  person: BambooHrEmployee,
  countryCodes: ReadonlyMap<string, string>,
): boolean => {
  if (audience.exemptEmployeeIds.has(person.id)) return false;
  if (audience.additionalEmployeeIds.has(person.id)) return true;
  if (audience.namedPeopleOnly) return audience.specificEmployeeIds.has(person.id);
  return (
    passes(
      audience.countryCodes,
      person.countryKeys.flatMap((key) => countryCodes.get(key) ?? []),
    ) && passes(audience.listValueIds, person.listValueIds)
  );
};
