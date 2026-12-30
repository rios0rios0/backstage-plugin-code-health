import {
  CollectTimeOff,
  type CollectTimeOffOptions,
} from "../../../src/domain/commands/collect_time_off";
import { ProviderRequestError } from "../../../src/domain/entities/provider_errors";
import { BudgetExhaustedError, RequestBudget } from "../../../src/domain/entities/request_budget";
import type { TimeOffDay } from "../../../src/domain/entities/time_off";
import type { ObservedIdentity } from "../../../src/domain/services/identity_resolver";
import {
  UnreadableTimeOffError,
  type TimeOffHarvest,
} from "../../../src/domain/services/time_off_enricher";
import { InMemoryCodeHealthStore } from "../../doubles/in_memory_code_health_store";
import { RecordingIdentityObserver } from "../../doubles/recording_identity_observer";
import { RecordingLogger } from "../../doubles/recording_logger";
import { StubTimeOffEnricher } from "../../doubles/stub_time_off_enricher";

const NOW = new Date("2026-09-25T03:00:00Z");
const WINDOW = { source: "bamboohr", from: "2026-09-22", to: "2026-09-26" } as const;

const DAY_OF_LEAVE: TimeOffDay = { leave: 1, holiday: false };
const HOLIDAY: TimeOffDay = { leave: 0, holiday: true };

const employee = (sourceKey: string, email: string | null): ObservedIdentity => ({
  source: "bamboohr",
  sourceKey,
  displayName: `Employee ${sourceKey}`,
  email,
  avatarUrl: null,
  profileUrl: null,
});

const COMPANY = [
  employee("101", "jane@example.com"),
  employee("102", "john@example.com"),
  employee("103", "jim@example.com"),
];

/** A harvest with a row for every day of the window, as the port promises. */
const harvestOf = (
  days: Readonly<Record<string, Readonly<Record<string, TimeOffDay>>>>,
  overrides: Partial<TimeOffHarvest> = {},
): TimeOffHarvest => ({
  identities: COMPANY,
  unrecognisable: 0,
  peopleWithLeave: 2,
  byDay: new Map(
    ["2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26"].map((day) => [
      day,
      new Map(Object.entries(days[day] ?? {})),
    ]),
  ),
  ...overrides,
});

const setup = (overrides: Partial<CollectTimeOffOptions> = {}) => {
  const store = new InMemoryCodeHealthStore();
  const enricher = new StubTimeOffEnricher();
  const identities = new RecordingIdentityObserver();
  const logger = new RecordingLogger();
  const command = new CollectTimeOff({
    store,
    enricher,
    identities,
    logger,
    retentionDays: 3,
    timeZone: "UTC",
    ...overrides,
  });
  const run = (signal?: AbortSignal) =>
    command.run(NOW, { budget: new RequestBudget(10), ...(signal === undefined ? {} : { signal }) });
  /** What is stored, as `day person` against what they had on. */
  const stored = async () =>
    Object.fromEntries(
      (await store.listContributorMetrics<TimeOffDay>(WINDOW)).map(
        ({ day, contributorKey, payload }) => [`${day} ${contributorKey}`, payload],
      ),
    );
  return { store, enricher, identities, logger, run, stored };
};

describe("CollectTimeOff", () => {
  it.each([
    ["UTC", "2026-09-22", "2026-09-26"],
    // Three in the morning in UTC is still the evening before over there.
    ["America/Vancouver", "2026-09-21", "2026-09-25"],
  ])(
    "should ask for the retained history up to tomorrow when people's days are read in %s",
    async (timeZone, from, to) => {
      // given
      const { enricher, run } = setup({ timeZone });

      // when
      await run();

      // then
      expect(enricher.windows).toEqual([{ from, to }]);
    },
  );

  it("should store every day of the window when the answer is whole", async () => {
    // given
    const { enricher, identities, logger, run, store, stored } = setup();
    enricher.withHarvest(
      harvestOf({
        "2026-09-22": { "101": DAY_OF_LEAVE, "102": { leave: 0.5, holiday: false } },
        "2026-09-24": { "101": HOLIDAY, "102": HOLIDAY, "103": HOLIDAY },
      }),
    );

    // when
    await run();

    // then
    expect(await stored()).toEqual({
      "2026-09-22 101": DAY_OF_LEAVE,
      "2026-09-22 102": { leave: 0.5, holiday: false },
      "2026-09-24 101": HOLIDAY,
      "2026-09-24 102": HOLIDAY,
      "2026-09-24 103": HOLIDAY,
    });
    // A day nobody was away on is known to be one, rather than never read.
    expect(await store.listContributorMetricDays(WINDOW)).toHaveLength(5);
    expect(identities.keys()).toEqual(["bamboohr:101", "bamboohr:102", "bamboohr:103"]);
    expect(logger.at("warn")).toEqual([]);
    expect(logger.at("info")).toEqual([
      "stored holidays and leave from 2026-09-22 to 2026-09-26: 3 employees, 2 of them with " +
        "approved leave",
    ]);
  });

  it("should say how many employees nobody could tell apart when there are any", async () => {
    // given
    const { enricher, identities, logger, run } = setup();
    enricher.withHarvest(harvestOf({}, { unrecognisable: 50 }));

    // when
    await run();

    // then
    expect(identities.observed).toHaveLength(3);
    expect(logger.at("warn")).toEqual([]);
    expect(logger.at("info")).toEqual([
      "stored holidays and leave from 2026-09-22 to 2026-09-26: 3 employees, 2 of them with " +
        "approved leave. 50 more came with neither a name nor a work e-mail and were left out",
    ]);
  });

  it("should forget leave that was called off when it is no longer in the answer", async () => {
    // given
    const { enricher, run, stored } = setup();
    enricher.withHarvest(
      harvestOf({ "2026-09-23": { "101": DAY_OF_LEAVE, "102": DAY_OF_LEAVE } }),
    );
    await run();
    enricher.withHarvest(harvestOf({ "2026-09-23": { "102": DAY_OF_LEAVE } }));

    // when
    await run();

    // then
    expect(await stored()).toEqual({ "2026-09-23 102": DAY_OF_LEAVE });
  });

  describe("when hardly any leave comes back", () => {
    const twoAway = harvestOf({ "2026-09-23": { "101": DAY_OF_LEAVE, "102": DAY_OF_LEAVE } });

    it.each([
      ["nobody's", 0, {}],
      ["the leave of one person", 1, { "2026-09-22": { "101": DAY_OF_LEAVE } }],
    ])(
      "should keep what is stored when the answer holds %s and more was seen before",
      async (_case, peopleWithLeave, days) => {
        // given
        const { enricher, logger, run, stored } = setup();
        enricher.withHarvest(twoAway);
        await run();
        enricher.withHarvest(harvestOf(days, { peopleWithLeave }));

        // when
        await run();

        // then
        expect(await stored()).toEqual({
          "2026-09-23 101": DAY_OF_LEAVE,
          "2026-09-23 102": DAY_OF_LEAVE,
        });
        expect(logger.at("warn")).toEqual([
          `BambooHR returned approved leave for ${peopleWithLeave} of 3 employees since ` +
            "2026-09-22, though leave for 2 is stored. The API key's owner can probably no longer " +
            "see other people's time off, so what is stored is kept",
        ]);
      },
    );

    it.each([
      ["nobody's", 0, {}],
      ["the leave of one person", 1, { "2026-09-22": { "101": DAY_OF_LEAVE } }],
    ])(
      "should store it with a warning when the answer holds %s and no more was seen before",
      async (_case, peopleWithLeave, days) => {
        // given
        const { enricher, logger, run, stored } = setup();
        enricher.withHarvest(
          harvestOf({ ...days, "2026-09-24": { "103": HOLIDAY } }, { peopleWithLeave }),
        );
        await run();

        // when
        await run();

        // then
        expect(await stored()).toMatchObject({ "2026-09-24 103": HOLIDAY });
        expect(Object.keys(await stored())).toHaveLength(1 + peopleWithLeave);
        expect(logger.at("warn")).toHaveLength(2);
        expect(logger.at("warn")[1]).toBe(
          `BambooHR returned approved leave for ${peopleWithLeave} of 3 employees since ` +
            "2026-09-22. Unless nobody else was away, the API key's owner may not see other " +
            "people's time off, which then counts as working days",
        );
      },
    );

    const sixAway = harvestOf({
      "2026-09-23": Object.fromEntries(
        ["101", "102", "103", "104", "105", "106"].map((id) => [id, DAY_OF_LEAVE]),
      ),
    });

    it("should keep what is stored when fewer than half of the people it holds come back", async () => {
      // given
      const { enricher, logger, run, stored } = setup();
      enricher.withHarvest(sixAway);
      await run();
      enricher.withHarvest(
        harvestOf({ "2026-09-23": { "101": DAY_OF_LEAVE, "102": DAY_OF_LEAVE } }),
      );

      // when
      await run();

      // then
      expect(Object.keys(await stored())).toHaveLength(6);
      expect(logger.at("warn")).toEqual([
        "BambooHR returned approved leave for 2 of 3 employees since 2026-09-22, though leave for " +
          "6 is stored. The API key's owner can probably no longer see other people's time off, " +
          "so what is stored is kept",
      ]);
    });

    it("should store the answer when half of them do", async () => {
      // given
      const { enricher, logger, run, stored } = setup();
      enricher.withHarvest(sixAway);
      await run();
      const threeAway = { "101": DAY_OF_LEAVE, "102": DAY_OF_LEAVE, "103": DAY_OF_LEAVE };
      enricher.withHarvest(harvestOf({ "2026-09-23": threeAway }, { peopleWithLeave: 3 }));

      // when
      await run();

      // then
      expect(Object.keys(await stored())).toHaveLength(3);
      expect(logger.at("warn")).toEqual([]);
    });

    it("should not wonder about it when the company is one person", async () => {
      // given
      const { enricher, logger, run, stored } = setup();
      enricher.withHarvest(
        harvestOf(
          { "2026-09-22": { "101": DAY_OF_LEAVE } },
          { identities: [employee("101", "jane@example.com")], peopleWithLeave: 1 },
        ),
      );

      // when
      await run();

      // then
      expect(await stored()).toEqual({ "2026-09-22 101": DAY_OF_LEAVE });
      expect(logger.at("warn")).toEqual([]);
    });
  });

  it.each([
    ["nobody", 0, [null, null, null]],
    ["the key's owner alone", 1, ["jane@example.com", null, null]],
  ])(
    "should say that days off reach hardly anybody when the e-mail of %s is readable",
    async (_case, readable, emails) => {
      // given
      const { enricher, identities, logger, run } = setup();
      enricher.withHarvest(
        harvestOf({}, { identities: emails.map((email, index) => employee(`10${index}`, email)) }),
      );

      // when
      await run();

      // then
      expect(identities.observed).toHaveLength(3);
      expect(logger.at("warn")).toEqual([
        `BambooHR gave a work e-mail for ${readable} of 3 employees. The API key's owner probably ` +
          "cannot see the rest, whose days off count for nobody until each is linked on the " +
          "Identities screen",
      ]);
    },
  );

  it("should count the employees it cannot tell apart among those without an e-mail", async () => {
    // given: a key that shows nobody but its owner.
    const { enricher, logger, run } = setup();
    enricher.withHarvest(
      harvestOf({}, { identities: [employee("101", "jane@example.com")], unrecognisable: 119 }),
    );

    // when
    await run();

    // then
    expect(logger.at("warn")).toEqual([
      "BambooHR gave a work e-mail for 1 of 120 employees. The API key's owner probably cannot " +
        "see the rest, whose days off count for nobody until each is linked on the Identities " +
        "screen",
    ]);
  });

  it.each([
    [
      "the key is rejected",
      new ProviderRequestError(401, "https://acme.bamboohr.com", "Jane Doe"),
      "BambooHR answered HTTP 401, so check the API key and what its owner may see",
    ],
    [
      "the key may not read employees",
      new ProviderRequestError(403, "https://acme.bamboohr.com", "Jane Doe"),
      "BambooHR answered HTTP 403, so check the API key and what its owner may see",
    ],
    [
      "BambooHR is down",
      new ProviderRequestError(503, "https://acme.bamboohr.com", "Jane Doe"),
      "BambooHR answered HTTP 503",
    ],
    ["the allowance is gone", new BudgetExhaustedError(10), "the request allowance ran out"],
    [
      "the answer cannot be read",
      new UnreadableTimeOffError("BambooHR listed no employees"),
      "BambooHR listed no employees",
    ],
    [
      "anything else happens",
      new Error("insert into identities values ('Jane Doe', 'jane@example.com')"),
      "BambooHR could not be reached, or its answer could not be stored",
    ],
  ])("should keep what is stored and say why when %s", async (_case, failure, reason) => {
    // given
    const { enricher, logger, run, stored } = setup();
    enricher.withHarvest(
      harvestOf({ "2026-09-23": { "101": DAY_OF_LEAVE, "102": DAY_OF_LEAVE } }),
    );
    await run();
    enricher.withFailure(failure);

    // when
    await run();

    // then
    expect(Object.keys(await stored())).toEqual(["2026-09-23 101", "2026-09-23 102"]);
    expect(logger.at("warn")).toEqual([
      `holidays and leave were not collected: ${reason}. What is stored is kept, and the next ` +
        "pass reads the whole window again",
    ]);
  });

  describe("when the pass is stopped", () => {
    it("should ask for nothing if it already was", async () => {
      // given
      const { enricher, logger, run } = setup();

      // when
      await run(AbortSignal.abort());

      // then
      expect(enricher.windows).toEqual([]);
      expect(logger.messages).toEqual([]);
    });

    it("should store nothing if it is by the time the answer comes", async () => {
      // given
      const controller = new AbortController();
      const { enricher, logger, run, store } = setup();
      enricher.withHarvest(harvestOf({ "2026-09-23": { "101": DAY_OF_LEAVE } }));
      enricher.whenAsked = () => controller.abort();

      // when
      await run(controller.signal);

      // then
      expect(await store.listContributorMetricDays(WINDOW)).toEqual([]);
      expect(logger.messages).toEqual([]);
    });

    it("should say so if that is why the answer never came", async () => {
      // given
      const controller = new AbortController();
      const { enricher, logger, run } = setup();
      enricher.withFailure(new Error("aborted"));
      enricher.whenAsked = () => controller.abort();

      // when
      await run(controller.signal);

      // then
      expect(logger.at("warn")).toEqual([
        "holidays and leave were not collected: the pass was stopped. What is stored is kept, " +
          "and the next pass reads the whole window again",
      ]);
    });
  });
});
