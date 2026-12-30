/** A company holiday the way BambooHR returns one: a single day, for everybody. */
export class BambooHrHolidayBuilder {
  private holiday: Readonly<Record<string, unknown>>;

  private constructor(startDate: string) {
    this.holiday = {
      id: 501,
      name: "Founders' Day",
      startDate,
      endDate: null,
      isPublic: true,
      countryCodes: [],
      audience: {
        mode: "ALL_EMPLOYEES",
        filterListValueIds: [],
        specificEmployeeIds: [],
        additionalEmployeeIds: [],
        exemptEmployeeIds: [],
      },
    };
  }

  static create(startDate = "2026-09-24"): BambooHrHolidayBuilder {
    return new BambooHrHolidayBuilder(startDate);
  }

  until(endDate: string): this {
    this.holiday = { ...this.holiday, endDate };
    return this;
  }

  inCountries(...countryCodes: readonly string[]): this {
    this.holiday = { ...this.holiday, countryCodes };
    return this;
  }

  /** Employee and list-value ids are numbers here, though strings elsewhere. */
  for(audience: {
    readonly mode?: string;
    readonly filterListValueIds?: readonly number[];
    readonly specificEmployeeIds?: readonly number[];
    readonly additionalEmployeeIds?: readonly number[];
    readonly exemptEmployeeIds?: readonly number[];
  }): this {
    this.holiday = {
      ...this.holiday,
      audience: { ...(this.holiday.audience as Readonly<Record<string, unknown>>), ...audience },
    };
    return this;
  }

  build(): Readonly<Record<string, unknown>> {
    return this.holiday;
  }
}
