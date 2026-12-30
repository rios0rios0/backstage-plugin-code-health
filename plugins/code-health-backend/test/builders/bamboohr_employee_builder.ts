/**
 * An employee record the way BambooHR's listing returns one.
 *
 * A field the key's owner may not read comes back as null rather than missing,
 * so that is what every optional one starts out as.
 */
export class BambooHrEmployeeBuilder {
  private record: Readonly<Record<string, unknown>>;

  private constructor(employeeId: string) {
    this.record = {
      employeeId,
      firstName: "Jane",
      lastName: "Doe",
      preferredName: null,
      jobTitleName: "Engineer",
      photoUrl: "https://photos.example/signed",
      status: "Active",
      displayName: null,
      workEmail: null,
      terminationDate: null,
      country: null,
      countryId: null,
      departmentId: null,
      divisionId: null,
      locationId: null,
      employmentStatusId: null,
      jobTitleId: null,
      _restrictedFields: [],
    };
  }

  static create(employeeId = "101"): BambooHrEmployeeBuilder {
    return new BambooHrEmployeeBuilder(employeeId);
  }

  /** Sets fields by the name BambooHR gives them. */
  with(fields: Readonly<Record<string, unknown>>): this {
    this.record = { ...this.record, ...fields };
    return this;
  }

  withEmail(workEmail: string): this {
    return this.with({ workEmail });
  }

  whoLeftOn(terminationDate: string | null): this {
    return this.with({ status: "Inactive", terminationDate });
  }

  build(): Readonly<Record<string, unknown>> {
    return this.record;
  }
}
