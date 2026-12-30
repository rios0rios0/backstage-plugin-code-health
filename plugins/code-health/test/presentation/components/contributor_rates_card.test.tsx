import { renderInTestApp } from "@backstage/test-utils";
import type {
  ContributorFleetRates,
  IntegrationCapabilities,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { NO_INTEGRATIONS } from "@rios0rios0/backstage-plugin-code-health-common";
import { screen, within } from "@testing-library/react";
import { ContributorRatesCard } from "../../../src/presentation/components/contributor_rates_card";
import { ContributorBuilder, WakaTimeBuilder } from "../../builders/contributor_builder";

/** Thirty days from a Saturday, so four whole weeks of work and five weekends' worth of rest. */
const THIRTY_DAYS = {
  from: "2026-08-01T00:00:00.000Z",
  to: "2026-08-31T00:00:00.000Z",
};

/** Somebody who worked all twenty weekdays of those thirty days. */
const aRow = () => ContributorBuilder.create().withWorkingTime({ weekdays: 20 });

const ALL_INTEGRATIONS: IntegrationCapabilities = {
  wakatime: true,
  jira: true,
  confluence: true,
};

const jiraMetrics = {
  window: { from: "2026-08-01T00:00:00.000Z", to: "2026-08-31T00:00:00.000Z" },
  issuesCreated: 3,
  issuesResolved: 15,
  interactions: { comments: 2, worklogEntries: 1, transitions: 4, truncatedIssues: 0 },
  storyPointsEstimated: null,
  storyPointsCompleted: null,
  cycleTime: null,
  leadTime: null,
  resolvedByType: { bug: 5, story: 5, task: 5, epic: 0, other: 0 },
  reopened: 0,
};

/** A team averaging four fifths of a commit a working day, with nobody on WakaTime. */
const aFleet = (overrides: Partial<ContributorFleetRates> = {}): ContributorFleetRates => ({
  days: 30,
  workingDays: 80,
  people: 4,
  commits: 0.8,
  pullRequestsOpened: 0.5,
  pullRequestsMerged: 0.25,
  reviewsGiven: 1,
  linesOfCode: 20,
  changedFiles: null,
  pipelineRuns: 0.4,
  codingSeconds: null,
  issuesResolved: 1,
  ...overrides,
});

const renderCard = (props: Partial<React.ComponentProps<typeof ContributorRatesCard>> = {}) =>
  renderInTestApp(
    <ContributorRatesCard
      summary={aRow().withCommits(20).build()}
      window={THIRTY_DAYS}
      capabilities={NO_INTEGRATIONS}
      fleet={null}
      {...props}
    />,
  );

/** The row whose first cell carries the label, or undefined when the card has none. */
const rowLabelled = (label: string): HTMLElement | undefined =>
  screen
    .getAllByRole("row")
    .find((row) => within(row).queryAllByRole("cell")[0]?.textContent === label);

const cellsOn = (label: string): HTMLElement[] => {
  const row = rowLabelled(label);
  if (row === undefined) throw new Error(`no row labelled ${label}`);
  return within(row).getAllByRole("cell").slice(1);
};

/** The figures printed on a row for a working day, a week and a month. */
const figuresOn = (label: string): string[] =>
  cellsOn(label)
    .slice(0, 3)
    .map((cell) => cell.querySelector("[data-figure]")?.textContent ?? "");

/** The team's figures printed under the person's, per period. */
const teamFiguresOn = (label: string): string[] =>
  cellsOn(label)
    .slice(0, 3)
    .map((cell) => within(cell).getByText(/^team /u).textContent?.replace(/^team /u, "") ?? "");

/** What the last column says about the row against the team. */
const comparisonOn = (label: string): string => cellsOn(label)[3]?.textContent ?? "";

describe("ContributorRatesCard", () => {
  it("should divide each total by the person's own working days, for a day, a week and a month", async () => {
    // given
    // Thirty-two commits, and sixteen days to make them in: twenty weekdays
    // less a holiday and three days of leave. Two a day, ten in a week of five
    // days, and a mean month's worth — 21.74 working days — so twelve monthly
    // figures add back up to a year.
    await renderCard({
      summary: ContributorBuilder.create()
        .withCommits(32)
        .withWorkingTime({ weekdays: 20, holidays: 1, leaveDays: 3 })
        .build(),
    });

    // when
    const figures = figuresOn("Commits");

    // then
    expect(figures).toEqual(["2", "10", "43.5"]);
    expect(
      screen.getAllByRole("columnheader").map((heading) => heading.textContent),
    ).toEqual(["Measure", "Per working day", "Per week", "Per month", "Against the team"]);
    expect(
      screen.getByText(/That is 16 working days: 20 weekdays less 1 holiday and 3 days of leave\./u),
    ).toBeInTheDocument();
  });

  it("should count work on a day off only as far as the row does, and say so", async () => {
    // given
    // A weekend on top of a full week, and a Saturday that stood in for a
    // Friday. The five commits of that Saturday are on the row and not in its
    // rates, and a reader dividing the one by the days would never get the
    // other without being told.
    await renderCard({
      summary: ContributorBuilder.create()
        .withCommits(45)
        .withWorkingTime({
          weekdays: 20,
          extraDaysCounted: 2,
          extraDaysLeftOut: 1,
          counted: { commits: 40 },
        })
        .build(),
    });

    // when
    const figures = figuresOn("Commits");

    // then
    expect(figures).toEqual(["2", "10", "43.5"]);
    expect(
      screen.getByText(/Work on 2 days off counts as extra, on top of a full week of work\./u),
    ).toBeInTheDocument();
    expect(screen.getByText(/Work on 1 day off is left out/u)).toBeInTheDocument();
    expect(
      screen.getByText(/keep the raw totals, work on days off included/u),
    ).toBeInTheDocument();
  });

  it("should take five days in seven on both sides from a backend that sends no working days", async () => {
    // given
    // Thirty commits over thirty days, and a team averaged over the same
    // thirty. Both are brought to working days here, so the comparison is the
    // one that backend would have printed.
    await renderCard({
      summary: ContributorBuilder.create().withCommits(30).build(),
      fleet: aFleet({ workingDays: undefined }),
    });

    // when
    const figures = figuresOn("Commits");

    // then
    expect(figures).toEqual(["1.4", "7", "30.4"]);
    expect(teamFiguresOn("Commits")).toEqual(["1.12", "5.6", "24.4"]);
    expect(comparisonOn("Commits")).toBe("25% above the team");
    expect(
      screen.getByText(/That is 21\.4 of them, five for every seven days of the range/u),
    ).toBeInTheDocument();
  });

  it("should say the person was away, rather than average over nothing, when no weekday is left", async () => {
    // given
    // A column of zeros would say they came in for a month and did nothing.
    await renderCard({
      summary: ContributorBuilder.create()
        .withWorkingTime({ weekdays: 20, leaveDays: 20 })
        .build(),
      fleet: aFleet(),
    });

    // when
    const message = screen.getByText(/so there is nothing to average over/u);

    // then
    expect(message).toHaveTextContent(
      "This person was off on every weekday of this range (0 working days: 20 weekdays less 20 days of leave), so there is nothing to average over.",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("should not call a range of one weekend an absence", async () => {
    // given / when
    await renderCard({
      summary: ContributorBuilder.create().withWorkingTime({ weekdays: 0 }).build(),
      window: { from: "2026-08-01T00:00:00.000Z", to: "2026-08-03T00:00:00.000Z" },
    });

    // then
    expect(
      screen.getByText("This range holds no weekday, so there is nothing to average over."),
    ).toBeInTheDocument();
  });

  it("should group every figure past a thousand, the team's average and the comparison with it", async () => {
    // given
    // The monthly column is where this bites: 9,180 commits over twenty days
    // is 9,979.2 a month, which ungrouped is five digits a reader counts
    // rather than reads — and the team's 17.4 beneath it turns the comparison
    // into a counting exercise. The delta has no ceiling either: against a
    // team averaging four fifths of a commit a day, 459 a day is well past a
    // thousand percent.
    await renderCard({
      summary: aRow().withCommits(9180).build(),
      fleet: aFleet(),
    });

    // when
    const figures = figuresOn("Commits");

    // then
    expect(figures).toEqual(["459", "2,295", "9,979.2"]);
    expect(teamFiguresOn("Commits")).toEqual(["0.8", "4", "17.4"]);
    expect(comparisonOn("Commits")).toBe("57,275% above the team");
  });

  it("should print the team's figure under each of the person's, in the same period", async () => {
    // given
    // The comparison is right beneath the number rather than across the row,
    // so a reader never carries a figure from one column to another by hand.
    await renderCard({ fleet: aFleet() });

    // when
    const team = within(rowLabelled("Commits") as HTMLElement).getAllByText(/^team /u);

    // then
    expect(team.map((element) => element.textContent)).toEqual([
      "team 0.8",
      "team 4",
      "team 17.4",
    ]);
  });

  it("should say how far above or below the team each rate sits", async () => {
    // given
    // One commit a day against the team's four fifths is a quarter above;
    // eight merged pull requests over twenty days is 0.4 a day against 0.25,
    // and ten reviews over them is half of the one a day the team gives.
    await renderCard({ fleet: aFleet() });

    // when / then
    expect(comparisonOn("Commits")).toBe("25% above the team");
    expect(comparisonOn("Pull requests merged")).toBe("60% above the team");
    expect(comparisonOn("Reviews given")).toBe("50% below the team");
    const markedOn = (label: string) =>
      within(cellsOn(label)[3]).getByText(/the team$/u).getAttribute("data-direction");
    expect(markedOn("Commits")).toBe("above");
    expect(markedOn("Reviews given")).toBe("below");
  });

  it("should call a rate that matches the team level", async () => {
    // given
    await renderCard({
      summary: aRow().withCommits(16).build(),
      fleet: aFleet(),
    });

    // when / then
    expect(comparisonOn("Commits")).toBe("level with the team");
  });

  it("should print an em dash where the team has no average for a row", async () => {
    // given
    // A team in which nobody has WakaTime linked has no average coding time;
    // a zero would report a team that never opens an editor, and comparing
    // against nothing says nothing.
    await renderCard({
      summary: aRow()
        .withWakaTimeMetrics(WakaTimeBuilder.create().withTotalSeconds(72_000).build())
        .build(),
      capabilities: ALL_INTEGRATIONS,
      fleet: aFleet(),
    });

    // when / then
    expect(figuresOn("Coding time")).toEqual(["1h", "5h", "21h 44m"]);
    expect(teamFiguresOn("Coding time")).toEqual(["—", "—", "—"]);
    expect(comparisonOn("Coding time")).toBe("—");
  });

  it("should say who the team is", async () => {
    // given / when
    await renderCard({ fleet: aFleet({ people: 4 }) });

    // then
    expect(
      screen.getByText(/The team is the 4 people measured in this range/u),
    ).toBeInTheDocument();
  });

  it("should say so, and compare nothing, when no team average was sent", async () => {
    // given
    // A backend from before the fleet rates sends none, and the card has to
    // read that as nothing to compare against rather than as a team of zero.
    await renderCard({ fleet: null });

    // when / then
    expect(comparisonOn("Commits")).toBe("—");
    expect(teamFiguresOn("Commits")).toEqual(["—", "—", "—"]);
    expect(screen.getByText(/No team average was sent for this range/u)).toBeInTheDocument();
    expect(
      screen.queryByText(/the team's average sits under each of them/u),
    ).not.toBeInTheDocument();
  });

  it("should print an em dash where a figure was never measured and a zero where nothing happened", async () => {
    // given
    // A provider that reports no churn has not reported a churn of nothing,
    // while no commits in the range is a real measurement of none.
    await renderCard({
      summary: aRow().withCommits(0).withoutChurn().build(),
      fleet: aFleet(),
    });

    // when
    const commits = figuresOn("Commits");
    const churn = figuresOn("Churn");

    // then
    expect(commits).toEqual(["0", "0", "0"]);
    expect(churn).toEqual(["—", "—", "—"]);
    expect(comparisonOn("Commits")).toBe("100% below the team");
    expect(comparisonOn("Churn")).toBe("—");
  });

  it("should name the churn row after the unit the provider reported, and compare it in that unit", async () => {
    // given
    // Azure DevOps reports changed files and no line count; the row has to say
    // which of the two it is printing rather than calling both "churn", and a
    // files figure is never held up against a mean of lines.
    await renderCard({
      summary: aRow().withFileChurn(40).build(),
      fleet: aFleet({ changedFiles: 1 }),
    });

    // when
    const files = figuresOn("Files changed");

    // then
    expect(files).toEqual(["2", "10", "43.5"]);
    expect(comparisonOn("Files changed")).toBe("100% above the team");
    expect(rowLabelled("Net lines")).toBeUndefined();
  });

  it("should list coding time and tickets only for the integrations configured", async () => {
    // given
    // Twenty hours over twenty days is an hour a day, said as a duration rather
    // than as a count of seconds; fifteen tickets is three every four days.
    await renderCard({
      summary: aRow()
        .withWakaTimeMetrics(WakaTimeBuilder.create().withTotalSeconds(72_000).build())
        .withJiraMetrics(jiraMetrics)
        .build(),
      capabilities: ALL_INTEGRATIONS,
      fleet: aFleet({ codingSeconds: 1800 }),
    });

    // when
    const codingTime = figuresOn("Coding time");
    const tickets = figuresOn("Tickets resolved");

    // then
    expect(codingTime).toEqual(["1h", "5h", "21h 44m"]);
    expect(teamFiguresOn("Coding time")).toEqual(["30m", "2h 30m", "10h 52m"]);
    expect(comparisonOn("Coding time")).toBe("100% above the team");
    expect(tickets).toEqual(["0.75", "3.75", "16.3"]);
    expect(comparisonOn("Tickets resolved")).toBe("25% below the team");
  });

  it("should leave the integration rows out when nothing is configured", async () => {
    // given
    // Gated on configuration, not on the row: a row carrying coding time on an
    // install with WakaTime switched off is not a reason to draw the row.
    await renderCard({
      summary: aRow()
        .withWakaTimeMetrics(WakaTimeBuilder.create().build())
        .withJiraMetrics(jiraMetrics)
        .build(),
      capabilities: NO_INTEGRATIONS,
    });

    // when
    const codingTime = rowLabelled("Coding time");
    const tickets = rowLabelled("Tickets resolved");

    // then
    expect(codingTime).toBeUndefined();
    expect(tickets).toBeUndefined();
  });

  it("should print an em dash for a configured integration the person has no account on", async () => {
    // given
    // WakaTime is on, but nobody has linked an account to this person: the
    // figure is unmeasured, not zero.
    await renderCard({
      summary: aRow().withJiraMetrics(null).build(),
      capabilities: ALL_INTEGRATIONS,
    });

    // when
    const codingTime = figuresOn("Coding time");
    const tickets = figuresOn("Tickets resolved");

    // then
    expect(codingTime).toEqual(["—", "—", "—"]);
    expect(tickets).toEqual(["—", "—", "—"]);
  });

  it("should say why documentation is not listed only when Confluence is configured", async () => {
    // given
    // Confluence is stored per trailing window rather than per day, so its
    // figures are not a rate of the range picked; the caption says so rather
    // than leaving a reader to wonder where the row went — but only on an
    // install that has Confluence at all.
    await renderCard({ capabilities: ALL_INTEGRATIONS });

    // when
    const explanation = screen.queryByText(/Documentation written is not listed/u);

    // then
    expect(explanation).toBeInTheDocument();
  });

  it("should not mention documentation when Confluence is not configured", async () => {
    // given / when
    await renderCard({ capabilities: NO_INTEGRATIONS });

    // then
    expect(screen.queryByText(/Documentation written is not listed/u)).not.toBeInTheDocument();
  });
});
