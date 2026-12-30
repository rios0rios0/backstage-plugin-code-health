import { renderInTestApp } from "@backstage/test-utils";
import type {
  IntegrationCapabilities,
  JiraContributorMetrics,
  SonarMetrics,
} from "@rios0rios0/backstage-plugin-code-health-common";
import {
  DEFAULT_PRODUCTIVITY_WEIGHTS,
  NO_INTEGRATIONS,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { screen, fireEvent, within } from "@testing-library/react";
import { ContributorsTable } from "../../../src/presentation/components/contributors_table";
import { rootRouteRef } from "../../../src/routes";
import {
  ContributorBuilder,
  WakaTimeBuilder,
} from "../../builders/contributor_builder";

// Every name now links to the person's page, which the table resolves through
// `useRouteRef` — and that throws outside a Backstage app however the markup is
// wrapped. Mounting the plugin root is what gives the sub route a path to
// resolve against, which is also how the app itself renders the table.
const render = (ui: React.ReactElement) =>
  renderInTestApp(ui, { mountedRoutes: { "/": rootRouteRef } });

/**
 * A seven-day window, so every output figure is a rate over a period the test
 * can reason about. The table needs it because the score divides by it.
 */
const WINDOW = { from: "2026-08-01T00:00:00.000Z", to: "2026-08-08T00:00:00.000Z" };

const ALL_INTEGRATIONS: IntegrationCapabilities = {
  wakatime: true,
  jira: true,
  confluence: true,
};

const jiraMetrics = (
  overrides: Partial<JiraContributorMetrics> = {},
): JiraContributorMetrics => ({
  window: { from: "2026-08-01T00:00:00.000Z", to: "2026-08-08T00:00:00.000Z" },
  issuesCreated: 0,
  issuesResolved: 0,
  interactions: { comments: null, worklogEntries: null, transitions: 0, truncatedIssues: 0 },
  storyPointsEstimated: null,
  storyPointsCompleted: null,
  cycleTime: null,
  leadTime: null,
  resolvedByType: { bug: 0, story: 0, task: 0, epic: 0, other: 0 },
  reopened: 0,
  ...overrides,
});

describe("ContributorsTable", () => {
  it("should link a contributor's name to their page here", async () => {
    // given
    // The name used to lead to the catalog entity, which was the wrong
    // destination once this plugin had something of its own to say about a
    // person. The key carries a colon and a slash, so it has to travel encoded.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("Dev Eloper")
        .withKey("user:default/dev_example.com")
        .withEntityRef("user:default/dev_example.com")
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("Dev Eloper").closest("a")).toHaveAttribute(
      "href",
      "/contributors/person?key=user%3Adefault%2Fdev_example.com",
    );
  });

  it("should keep the catalog entity as a secondary link", async () => {
    // given
    // The catalog is still where ownership, group membership and the rest of
    // the person's entity live — it is just no longer what the name means.
    // A commit author with no provider account is common on Azure DevOps, so
    // the catalog icon has to stand on its own.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("Dev Eloper")
        .withEntityRef("user:default/dev_example.com")
        .withoutProfile()
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByRole("link", { name: "Open in the catalog" })).toHaveAttribute(
      "href",
      "/catalog/default/user/dev_example.com",
    );
    expect(
      screen.queryByRole("link", { name: "Open the provider profile" }),
    ).not.toBeInTheDocument();
  });

  it("should still reach the provider profile of an account with no entity", async () => {
    // given
    // Bots and commits from a personal address resolve to no entity, so the
    // provider profile is the only way out to the account itself — and the row
    // still leads to a page here, because a bot with a history is exactly the
    // row somebody needs to look into.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("ci-bot")
        .withKey("vcs:ci-bot")
        .withEntityRef(null)
        .withProfileUrl("https://github.com/ci-bot")
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("ci-bot").closest("a")).toHaveAttribute(
      "href",
      "/contributors/person?key=vcs%3Aci-bot",
    );
    expect(
      screen.getByRole("link", { name: "Open the provider profile" }),
    ).toHaveAttribute("href", "https://github.com/ci-bot");
    expect(
      screen.queryByRole("link", { name: "Open in the catalog" }),
    ).not.toBeInTheDocument();
  });

  it("should show initials when the catalog user has no picture", async () => {
    // given
    // Most directories populate a photo for only some of their people; a generic
    // silhouette would make every unphotographed contributor look identical.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("Ada Lovelace")
        .withAvatarUrl(null)
        .withEntityRef("user:default/ada")
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("AL")).toBeInTheDocument();
  });

  const defaultProps = {
    totalCount: 0,
    isLoading: false,
    window: WINDOW,
  };

  it("should render 'No contributors found.' when contributors is empty", async () => {
    // given / when
    await render(<ContributorsTable {...defaultProps} contributors={[]} />);

    // then
    expect(screen.getByText("No contributors found.")).toBeInTheDocument();
  });

  it("should render loading skeleton when isLoading is true", async () => {
    // given / when
    const { container } = await render(
      <ContributorsTable {...defaultProps} contributors={[]} isLoading />,
    );

    // then
    const skeletonRows = container.querySelectorAll("[data-testid=\"loadingRow\"]");
    expect(skeletonRows.length).toBeGreaterThan(0);
  });

  it("should render contributor rows with avatar, displayName, PR counts, and LOC", async () => {
    // given
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("alice")
        .withReviewsApproved(8)
        .withLinesOfCode(5000)
        .build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    expect(screen.getByText("alice")).toBeInTheDocument();
    expect(screen.getByText("5,000")).toBeInTheDocument();
  });

  it("should render approval rate with green color for rate >= 80", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withPrApprovalRate(85).build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    const rateEl = screen.getByText("85.0%");
    expect(rateEl.getAttribute("data-tone")).toBe("good");
  });

  it("should render approval rate with yellow color for rate >= 50 and < 80", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withPrApprovalRate(65).build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    const rateElements = screen.getAllByText("65.0%");
    const approvalRateEl = rateElements[0];
    expect(approvalRateEl.getAttribute("data-tone")).toBe("fair");
  });

  it("should render approval rate with red color for rate < 50", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withPrApprovalRate(30).build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    const rateElements = screen.getAllByText("30.0%");
    const approvalRateEl = rateElements[0];
    expect(approvalRateEl.getAttribute("data-tone")).toBe("poor");
  });

  it("should show the WakaTime columns when the integration is configured", async () => {
    // given
    // Driven by configuration, not by the data: a WakaTime that was switched on
    // this morning has collected nothing until the nightly pass, and hiding its
    // columns until then makes a working install look broken.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("alice")
        .withWakaTimeMetrics(WakaTimeBuilder.create().withTotalSeconds(3600).build())
        .build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        capabilities={{ ...NO_INTEGRATIONS, wakatime: true }}
      />,
    );

    // then
    expect(screen.getByText("Coding time")).toBeInTheDocument();
    expect(screen.getByText("Active days")).toBeInTheDocument();
    expect(screen.getByText("Branches")).toBeInTheDocument();
    expect(screen.getByText("1h")).toBeInTheDocument();
  });

  it("should show the WakaTime columns even before anything was collected", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        capabilities={{ ...NO_INTEGRATIONS, wakatime: true }}
      />,
    );

    // then
    expect(screen.getByText("Coding time")).toBeInTheDocument();
    // And the cells read as unmeasured rather than as zero hours worked.
    expect(screen.getAllByText("-").length).toBeGreaterThan(0);
  });

  it("should show the AI columns only once a row actually carries them", async () => {
    // given
    // The AI figures are collected separately and opting out of them is a
    // supported way to run WakaTime, so a screen of em dashes would read as a
    // fault rather than as a choice.
    const withAi = ContributorBuilder.create()
      .withDisplayName("alice")
      .withWakaTimeMetrics(
        WakaTimeBuilder.create()
          .withAi({ inputTokens: 1200, outputTokens: 300, linesAddedByAi: 30, linesAddedByHuman: 70 })
          .build(),
      )
      .build();
    const withoutAi = ContributorBuilder.create()
      .withDisplayName("bob")
      .withWakaTimeMetrics(WakaTimeBuilder.create().build())
      .build();
    const capabilities = { ...NO_INTEGRATIONS, wakatime: true };

    // when
    const { rerender } = await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[withoutAi]}
        totalCount={1}
        isLoading={false}
        capabilities={capabilities}
      />,
    );

    // then
    expect(screen.queryByText("AI tokens")).not.toBeInTheDocument();

    // when
    rerender(
      <ContributorsTable
        window={WINDOW}
        contributors={[withAi]}
        totalCount={1}
        isLoading={false}
        capabilities={capabilities}
      />,
    );

    // then
    expect(screen.getByText("AI tokens")).toBeInTheDocument();
    expect(screen.getByText("1.5k")).toBeInTheDocument();
    expect(screen.getByText("30%")).toBeInTheDocument();
  });

  it("should hide the WakaTime columns when the integration is not configured", async () => {
    // given
    const contributors = [
      ContributorBuilder.create()
        .withWakaTimeMetrics(WakaTimeBuilder.create().build())
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.queryByText("Coding time")).not.toBeInTheDocument();
  });

  it("should name the systems merged onto one row", async () => {
    // given
    // A total nobody can trace back to its sources is a number nobody trusts.
    const contributor = ContributorBuilder.create()
      .withDisplayName("alice")
      .withIdentities([
        { source: "vcs", sourceKey: "alice@example.com", displayName: "Alice" },
        { source: "wakatime", sourceKey: "alice", displayName: null },
      ])
      .build();

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={[contributor]} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("vcs · wakatime")).toBeInTheDocument();
  });

  it("should render contributor count", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withDisplayName("a").build(),
      ContributorBuilder.create().withDisplayName("b").build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={5}
        isLoading={false}
      />,
    );

    // then
    expect(screen.getByText(/2 of 5 contributors/)).toBeInTheDocument();
  });

  it("should show a dash in every Sonar cell of a contributor with no metrics", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withDisplayName("unmeasured").build(),
    ];
    const sonarHeaders = ["Bugs", "Smells", "Vulns", "Hotspots", "Coverage", "Dups", "Debt"];

    // when
    await render(<ContributorsTable {...defaultProps} contributors={contributors} totalCount={1} />);

    // then
    const headerCells = screen.getAllByRole("columnheader");
    const dataCells = within(screen.getAllByRole("row")[2]).getAllByRole("cell");
    for (const header of sonarHeaders) {
      const index = headerCells.findIndex((cell) => cell.textContent?.includes(header));
      expect(dataCells[index]).toHaveTextContent("-");
    }
  });

  it("should render coverage, duplications and debt when Sonar measured the contributor", async () => {
    // given
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("measured")
        .withSonarMetrics({
          bugs: 1,
          codeSmells: 2,
          securityHotspots: 3,
          vulnerabilities: 4,
          coverage: 87.5,
          duplications: 3.25,
          technicalDebt: "2h 15min",
          technicalDebtMinutes: 135,
          qualityGateStatus: "OK",
        })
        .build(),
    ];

    // when
    await render(<ContributorsTable {...defaultProps} contributors={contributors} totalCount={1} />);

    // then
    expect(screen.getByText("87.5%")).toBeInTheDocument();
    expect(screen.getByText("3.3%")).toBeInTheDocument();
    expect(screen.getByText("2h 15min")).toBeInTheDocument();
  });

  it("should leave the WakaTime cells empty for a contributor with no tracked time", async () => {
    // given
    const tracked = ContributorBuilder.create().withDisplayName("tracked").build();
    const untracked = ContributorBuilder.create().withDisplayName("untracked").build();
    const contributors = [
      {
        ...tracked,
        wakaTimeMetrics: WakaTimeBuilder.create().withTotalSeconds(9000).build(),
      },
      untracked,
    ];

    // when
    await render(
      <ContributorsTable
        {...defaultProps}
        contributors={contributors}
        totalCount={2}
        capabilities={{ ...NO_INTEGRATIONS, wakatime: true }}
      />,
    );

    // then
    expect(screen.getByText("2h 30m")).toBeInTheDocument();
    // The untracked row reads as unmeasured, never as zero hours worked.
    expect(screen.getAllByText("-").length).toBeGreaterThan(0);
  });

  it("should page through more contributors than fit on one page", async () => {
    // given
    const contributors = Array.from({ length: 30 }, (_, index) =>
      ContributorBuilder.create()
        .withDisplayName(`user-${String(index).padStart(2, "0")}`)
        .withLinesOfCode(index)
        .build(),
    );
    await render(
      <ContributorsTable {...defaultProps} contributors={contributors} totalCount={30} />,
    );

    // when
    fireEvent.click(screen.getByText("Next"));

    // then
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    // when
    fireEvent.click(screen.getByText("Previous"));

    // then
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
  });

  it("should offer the same page sizes as the repositories table, on one page or ten", async () => {
    // given
    // Under twenty-five people the controls used to vanish, which on any fleet
    // with more repositories than people read as a table that did not page.
    const contributors = Array.from({ length: 12 }, (_, index) =>
      ContributorBuilder.create()
        .withDisplayName(`user-${String(index).padStart(2, "0")}`)
        .withLinesOfCode(index)
        .build(),
    );
    await render(
      <ContributorsTable {...defaultProps} contributors={contributors} totalCount={12} />,
    );
    expect(screen.getByText("1 / 1")).toBeInTheDocument();

    // when
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "10" } });

    // then
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(12);
  });
});

describe("ContributorsTable churn and pull request columns", () => {
  it("should show net lines with the additions and deletions underneath", async () => {
    // given
    const contributors = [ContributorBuilder.create().withDisplayName("Dev").build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("+700")).toBeInTheDocument();
    expect(screen.getByText("-300")).toBeInTheDocument();
  });

  it("should count files when the provider reported no line counts", async () => {
    // given
    // Azure DevOps carries added, edited and deleted *files* and exposes no
    // line count anywhere in its REST API, so a lines column against an Azure
    // DevOps fleet reads zero on every row.
    const contributors = [
      ContributorBuilder.create().withDisplayName("Dev").withFileChurn(42).build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("files changed")).toBeInTheDocument();
    expect(screen.queryByText("+0")).not.toBeInTheDocument();
  });

  it("should show nothing at all when the provider reported no churn", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withDisplayName("Dev").withoutChurn().build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // "The provider said zero" and "the provider never said" are different
    // facts, and printing 0 for the second is the bug this cell prevents.
    expect(screen.queryByText("files changed")).not.toBeInTheDocument();
    expect(screen.queryByText("+0")).not.toBeInTheDocument();
  });

  it("should report created pull requests apart from reviewed ones", async () => {
    // given
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("Dev")
        .withPullRequests(14, 11)
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // The old single column read "Approved PRs" over a review count, which is
    // not the person's own pull requests at all.
    expect(screen.getByText("PRs created")).toBeInTheDocument();
    expect(screen.getByText("PRs approved")).toBeInTheDocument();
    expect(screen.getByText("/ 11 merged")).toBeInTheDocument();
    expect(screen.getByText("/ 10 reviewed")).toBeInTheDocument();
  });

  it("should explain the approval rate and the pipeline column", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // Both divide two numbers the heading does not name, and a reader who
    // guesses wrong reads the column backwards.
    expect(
      screen.getByRole("img", { name: /the share they approved/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /never to whoever pressed the merge button/ }),
    ).toBeInTheDocument();
  });

  it("should show the pipeline counts over the runs that reached a verdict", async () => {
    // given
    // Cancelled and skipped runs are neither, so the denominator is not the
    // number of runs.
    const contributors = [
      ContributorBuilder.create().withPipelineRuns({ runs: 10, succeeded: 6, failed: 2 }).build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.getByText("(6/8)")).toBeInTheDocument();
  });

  it("should say on every Sonar heading that the figure is the repository's, not the person's", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // Seven Sonar columns, one explanation each: a number in a "Bugs" column
    // on a row carrying a name reads as that person's bugs.
    expect(
      screen.getAllByRole("img", { name: /Sonar measures a repository, not a person/ }),
    ).toHaveLength(7);
  });
});

describe("ContributorsTable productivity column", () => {
  it("should read every figure against the team's average", async () => {
    // given
    // Half the commits and half the churn of the person above them, on a fleet
    // of two — so the score has to come out below theirs rather than against
    // some invented "forty commits is a good month".
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("busy")
        .withCommits(40)
        .withLinesOfCode(4000)
        .build(),
      ContributorBuilder.create()
        .withDisplayName("quiet")
        .withCommits(20)
        .withLinesOfCode(2000)
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={2} isLoading={false} />,
    );

    // then
    const scores = screen
      .getAllByRole("row")
      .slice(2)
      .map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(Number(scores[0])).toBeGreaterThan(Number(scores[1]));
  });

  it("should band the score and show the workings behind it", async () => {
    // given
    // A score on a row carrying somebody's name is an accusation with no
    // evidence until a reader can see which figure pulled it down.
    //
    // Two rows, because the output half of the score is now read against the
    // team's average rate: one person alone is that average by definition and
    // lands mid-band however hard they worked. The leader here is well above
    // it, which is what a "good" band has to mean.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("leader")
        .withKey("vcs:leader")
        .withCommits(20)
        .withPullRequests(10, 10)
        .withReviewsGiven(10)
        .withLinesOfCode(1000)
        .withPipelineRuns({ runs: 10, succeeded: 9, failed: 1 })
        .build(),
      ContributorBuilder.create()
        .withDisplayName("quiet")
        .withKey("vcs:quiet")
        .withCommits(1)
        .withPullRequests(1, 1)
        .withReviewsGiven(1)
        .withLinesOfCode(10)
        .build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={2}
        isLoading={false}
      />,
    );

    // then
    const cell = within(screen.getAllByRole("row")[2]).getAllByRole("cell")[1];
    const score = within(cell).getByText(/^\d+$/u);
    expect(score).toHaveAttribute("data-band", "good");
    expect(score.closest("[title]")?.getAttribute("title")).toContain(
      "9 of 10 decided runs succeeded",
    );
  });

  it("should band the only person measured as average rather than as excellent", async () => {
    // given
    // Being the sole row is not an achievement: they are the team average, and
    // the old top-figure reference used to hand them full marks for it.
    const contributors = [ContributorBuilder.create().withDisplayName("solo").build()];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    const cell = within(screen.getAllByRole("row")[2]).getAllByRole("cell")[1];
    expect(within(cell).getByText(/^\d+$/u)).toHaveAttribute("data-band", "fair");
  });

  it("should show a dash rather than a zero when nothing could be measured", async () => {
    // given
    // Nobody recorded anything in the window, which says nothing about anyone —
    // and a zero would say a great deal.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("idle")
        .withCommits(0)
        .withPullRequests(0, 0)
        .withReviewsGiven(0)
        .withoutChurn()
        .withPipelineRuns({ runs: 0, succeeded: 0, failed: 0 })
        .build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    const cell = within(screen.getAllByRole("row")[2]).getAllByRole("cell")[1];
    expect(cell).toHaveTextContent("—");
  });

  it("should open on the score, highest first", async () => {
    // given
    // The column the table exists to answer, so a reader looking for the
    // strongest quarter should not have to find and click it. Churn used to
    // lead, which put whoever moved the most lines first whatever the rest of
    // their row said.
    const contributors = [
      ContributorBuilder.create().withDisplayName("quiet").withCommits(2).build(),
      ContributorBuilder.create().withDisplayName("busy").withCommits(90).build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={2} isLoading={false} />,
    );

    // then
    expect(
      within(screen.getAllByRole("row")[2]).getAllByRole("cell")[0].textContent,
    ).toContain("busy");
  });

  it("should sort on the score", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withDisplayName("quiet").withCommits(2).build(),
      ContributorBuilder.create().withDisplayName("busy").withCommits(90).build(),
    ];
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={2} isLoading={false} />,
    );
    const leadingName = () =>
      within(screen.getAllByRole("row")[2]).getAllByRole("cell")[0].textContent;
    expect(leadingName()).toContain("busy");

    // when
    // It opens highest first, so the first click turns it around.
    fireEvent.click(screen.getByText("Productivity"));

    // then
    expect(leadingName()).toContain("quiet");
  });

  it("should keep a row nothing could score last, whichever way the column is turned", async () => {
    // given
    // Above the lowest score a dash would read as a top ranking and below it
    // as a failing grade — and the table opens on this column, so the first
    // thing a reader would otherwise see is that dash.
    // Somebody version control never saw, with no Sonar project either: every
    // component is unmeasured, so the row carries a dash rather than a zero.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("idle")
        .withIdentities([{ source: "jira", sourceKey: "acct-1", displayName: "idle" }])
        .build(),
      ContributorBuilder.create().withDisplayName("quiet").withCommits(2).build(),
      ContributorBuilder.create().withDisplayName("busy").withCommits(90).build(),
    ];
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={3} isLoading={false} />,
    );
    expect(
      within(screen.getAllByRole("row")[4]).getAllByRole("cell")[1],
    ).toHaveTextContent("—");
    // The name is the first link in the cell; the icons beside it carry
    // their own text.
    const names = () =>
      screen
        .getAllByRole("row")
        .slice(2)
        .map((row) => within(row).getAllByRole("link")[0].textContent ?? "");

    // then
    expect(names()).toEqual(["busy", "quiet", "idle"]);

    // when
    fireEvent.click(screen.getByText("Productivity"));

    // then
    expect(names()).toEqual(["quiet", "busy", "idle"]);
  });

  it("should explain what the score is composed of on its heading", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(
      screen.getByRole("img", { name: /against the team's average rate over the same period/u }),
    ).toBeInTheDocument();
  });

  it("should name the components on the heading, and only the configured ones", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        capabilities={ALL_INTEGRATIONS}
      />,
    );

    // then
    // Read off the same definitions the score is folded from, so the heading
    // cannot name a component this install does not score on — nor go stale
    // when the weights are shared out differently.
    expect(
      screen.getByRole("img", {
        name: /Coding time, Tickets resolved, Tickets that stayed done and Documentation written/u,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /shared out over whatever is configured/u }),
    ).toBeInTheDocument();
  });

  it("should leave the integration components off the heading when none is configured", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(screen.queryByRole("img", { name: /Coding time/u })).not.toBeInTheDocument();
  });

  it("should score on the integrations the caller says are configured", async () => {
    // given
    // The row carries the same Jira figures either way. Whether they count is a
    // fact about the backend's configuration, and the row cannot answer it.
    const contributors = [
      ContributorBuilder.create()
        .withDisplayName("dev")
        .withJiraMetrics(jiraMetrics({ issuesResolved: 4, reopened: 2 }))
        .build(),
    ];
    const scoreText = () =>
      within(screen.getAllByRole("row")[2]).getAllByRole("cell")[1].textContent;

    // when
    const off = await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );
    const withoutJira = scoreText();
    off.unmount();
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        capabilities={{ ...NO_INTEGRATIONS, jira: true }}
      />,
    );

    // then
    // Half of what they resolved came back, which the score only knows about
    // once somebody has told it Jira is switched on — and which pulls the
    // number down when it does. The absolute figure is lower than it used to
    // be on both sides because the only row measured is the team average.
    expect(withoutJira).toBe("57");
    expect(Number(scoreText())).toBeLessThan(Number(withoutJira));
  });
});

describe("ContributorsTable sorting", () => {
  type Describe = (contributor: ContributorBuilder) => ContributorBuilder;

  const sonar = (overrides: Partial<SonarMetrics>): SonarMetrics => ({
    bugs: 0,
    codeSmells: 0,
    securityHotspots: 0,
    vulnerabilities: 0,
    coverage: 0,
    duplications: 0,
    technicalDebt: "0min",
    technicalDebtMinutes: 0,
    qualityGateStatus: "OK",
    ...overrides,
  });

  // A heading, the way its first click sorts, a row that sorts lower and one
  // that sorts higher.
  it.each<[string, "ascending" | "descending", Describe, Describe]>([
    ["Role", "ascending", (c) => c.withRole("engineer"), (c) => c.withRole("lead")],
    ["Working days", "descending", (c) => c.withWorkingTime({ weekdays: 9 }), (c) => c.withWorkingTime({ weekdays: 10 })],
    ["PRs created", "descending", (c) => c.withPullRequests(2, 0), (c) => c.withPullRequests(10, 0)],
    ["PRs approved", "descending", (c) => c.withReviewsApproved(2), (c) => c.withReviewsApproved(10)],
    ["Code churn", "descending", (c) => c.withFileChurn(2), (c) => c.withLinesOfCode(10)],
    ["Approval rate", "descending", (c) => c.withPrApprovalRate(9), (c) => c.withPrApprovalRate(80)],
    ["Pipeline", "descending", (c) => c.withPipelineSuccessRate(9), (c) => c.withPipelineSuccessRate(80)],
    ["Bugs", "descending", (c) => c.withSonarMetrics(sonar({ bugs: 2 })), (c) => c.withSonarMetrics(sonar({ bugs: 10 }))],
    ["Smells", "descending", (c) => c.withSonarMetrics(sonar({ codeSmells: 2 })), (c) => c.withSonarMetrics(sonar({ codeSmells: 10 }))],
    ["Hotspots", "descending", (c) => c.withSonarMetrics(sonar({ securityHotspots: 2 })), (c) => c.withSonarMetrics(sonar({ securityHotspots: 10 }))],
    ["Vulns", "descending", (c) => c.withSonarMetrics(sonar({ vulnerabilities: 2 })), (c) => c.withSonarMetrics(sonar({ vulnerabilities: 10 }))],
    ["Coverage", "descending", (c) => c.withSonarMetrics(sonar({ coverage: 9 })), (c) => c.withSonarMetrics(sonar({ coverage: 80 }))],
    ["Dups", "descending", (c) => c.withSonarMetrics(sonar({ duplications: 2 })), (c) => c.withSonarMetrics(sonar({ duplications: 10 }))],
    ["Debt", "ascending", (c) => c.withSonarMetrics(sonar({ technicalDebt: "2d" })), (c) => c.withSonarMetrics(sonar({ technicalDebt: "10d" }))],
  ])("should sort on %s when its heading is clicked", async (heading, first, lower, higher) => {
    // given
    // The names run against the column, so a heading that sorted nothing, or
    // sorted on another field, is caught by one of the two clicks.
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[
          higher(ContributorBuilder.create()).withDisplayName("a-higher").build(),
          lower(ContributorBuilder.create()).withDisplayName("b-lower").build(),
        ]}
        totalCount={2}
        isLoading={false}
      />,
    );
    const names = () =>
      within(screen.getByTestId("tableBody"))
        .getAllByRole("row")
        .map((row) => within(row).getAllByRole("link")[0].textContent);
    const ascending = ["b-lower", "a-higher"];
    const descending = ["a-higher", "b-lower"];

    // when
    fireEvent.click(screen.getByText(heading));

    // then
    expect(names()).toEqual(first === "ascending" ? ascending : descending);

    // when
    fireEvent.click(screen.getByText(heading));

    // then
    expect(names()).toEqual(first === "ascending" ? descending : ascending);
  });
});

describe("ContributorsTable header tooltips", () => {
  it("should make every help tooltip reachable from the keyboard", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // Two separate failures are guarded here. An icon with no accessible name
    // is stamped `aria-hidden` by `SvgIcon`, so a screen reader is told to skip
    // it however it is labelled — `getAllByRole` would find nothing at all. And
    // an SVG has no focus event of its own, so without a tab stop the tooltip
    // never opens for anybody not using a pointer.
    // Scoped to the headings: a contributor avatar is an `img` too, and so are
    // the two icons that link a row out to the catalog and to the provider.
    const helps = screen
      .getAllByRole("columnheader")
      .flatMap((header) => within(header).queryAllByRole("img"))
      .filter((element) => element.tagName.toLowerCase() === "svg");
    // Productivity, the role beside it, five rate and count columns, and the
    // seven Sonar columns that share one explanation.
    expect(helps).toHaveLength(14);
    for (const help of helps) {
      expect(help).toHaveAttribute("tabindex", "0");
      expect(help).not.toHaveAttribute("aria-hidden", "true");
    }
  });

  it("should not promise a negative churn figure it cannot show", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    // `linesOfCode` is floored at zero, so wording that implies a negative net
    // is describing a value the column can never render.
    expect(screen.getByRole("img", { name: /floored at zero/ })).toBeInTheDocument();
  });
});

describe("ContributorsTable role column", () => {
  /** Each row's name — the first link in its first cell — against its role cell. */
  const rolesByName = (): Record<string, string> =>
    Object.fromEntries(
      screen
        .getAllByRole("row")
        .slice(2)
        .map((row) => {
          const cells = within(row).getAllByRole("cell");
          return [
            within(cells[0]).getAllByRole("link")[0].textContent ?? "",
            cells[2].textContent ?? "",
          ];
        }),
    );

  it("should say what each person is scored as", async () => {
    // given
    // The role decides which weights the score beside it was folded through,
    // so a reader comparing two scores has to be able to see one is a lead's.
    const contributors = [
      ContributorBuilder.create().withDisplayName("alice").withRole("lead").build(),
      ContributorBuilder.create().withDisplayName("bob").build(),
    ];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={2} isLoading={false} />,
    );

    // then
    expect(rolesByName()).toEqual({ alice: "Lead", bob: "Engineer" });
    expect(screen.queryByLabelText("Role of alice")).not.toBeInTheDocument();
  });

  it("should filter on the role in the words the chip uses", async () => {
    // given
    const contributors = [
      ContributorBuilder.create().withDisplayName("alice").withRole("lead").build(),
      ContributorBuilder.create().withDisplayName("bob").build(),
    ];
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={2} isLoading={false} />,
    );
    const filter = screen.getByLabelText("Filter role") as HTMLSelectElement;
    expect([...filter.options].map((option) => option.text)).toEqual([
      "All",
      "Engineer",
      "Lead",
    ]);

    // when
    fireEvent.change(filter, { target: { value: "lead" } });

    // then
    expect(Object.keys(rolesByName())).toEqual(["alice"]);
  });

  it("should let an administrator change a role from the row", async () => {
    // given
    const contributors = [ContributorBuilder.create().withDisplayName("alice").build()];
    const assigned: Array<{ key: string; role: string }> = [];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        canAssignRoles
        onAssignRole={(contributor, role) => assigned.push({ key: contributor.key, role })}
      />,
    );
    fireEvent.change(screen.getByLabelText("Role of alice"), { target: { value: "lead" } });

    // then
    expect(assigned).toEqual([{ key: "alice", role: "lead" }]);
  });

  it("should not write the role a person already has", async () => {
    // given
    const contributors = [ContributorBuilder.create().withDisplayName("alice").build()];
    const assigned: string[] = [];
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        canAssignRoles
        onAssignRole={(_contributor, role) => assigned.push(role)}
      />,
    );

    // when
    fireEvent.change(screen.getByLabelText("Role of alice"), { target: { value: "engineer" } });

    // then
    expect(assigned).toEqual([]);
  });

  it("should hold the select while a role is being written", async () => {
    // given
    const contributors = [ContributorBuilder.create().withDisplayName("alice").build()];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={1}
        isLoading={false}
        canAssignRoles
        isAssigningRole
      />,
    );

    // then
    // A second change would race the first for the same row.
    expect(screen.getByLabelText("Role of alice")).toBeDisabled();
  });

  it("should fold each row through the weights of its own role", async () => {
    // given
    // The same reviewer twice, once as a lead and once as an engineer, beside
    // the same writer: read on a lead's weights the reviewing counts for
    // forty percent of the score, on an engineer's for fifteen.
    const reviewer = ContributorBuilder.create()
      .withDisplayName("reviewer")
      .withCommits(2)
      .withPullRequests(1, 1)
      .withLinesOfCode(50)
      .withReviewsGiven(40);
    const writer = ContributorBuilder.create()
      .withDisplayName("writer")
      .withCommits(40)
      .withPullRequests(10, 10)
      .withLinesOfCode(800)
      .withReviewsGiven(2)
      .build();
    const scoreOf = (name: string): number =>
      Number(
        screen
          .getAllByRole("row")
          .slice(2)
          .map((row) => within(row).getAllByRole("cell"))
          .find((cells) => cells[0].textContent?.includes(name))?.[1].textContent,
      );

    // when
    const asLead = await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[reviewer.withRole("lead").build(), writer]}
        totalCount={2}
        isLoading={false}
      />,
    );
    const lead = scoreOf("reviewer");
    asLead.unmount();
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[reviewer.withRole("engineer").build(), writer]}
        totalCount={2}
        isLoading={false}
      />,
    );

    // then
    expect(lead).toBeGreaterThan(scoreOf("reviewer"));
  });

  it("should read the weights it is handed rather than the defaults", async () => {
    // given
    // Commits are everything for an engineer here, so the two scores are the
    // commit component alone: two thirds of full marks for the busier of two
    // and one third for the quieter, against twice the pair's mean.
    const weights = {
      ...DEFAULT_PRODUCTIVITY_WEIGHTS,
      engineer: {
        ...Object.fromEntries(
          Object.keys(DEFAULT_PRODUCTIVITY_WEIGHTS.engineer).map((id) => [id, 0]),
        ),
        commits: 1,
      } as typeof DEFAULT_PRODUCTIVITY_WEIGHTS.engineer,
    };
    const contributors = [
      ContributorBuilder.create().withDisplayName("busy").withCommits(40).build(),
      ContributorBuilder.create().withDisplayName("quiet").withCommits(20).build(),
    ];

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={contributors}
        totalCount={2}
        isLoading={false}
        weights={weights}
      />,
    );

    // then
    const scores = screen
      .getAllByRole("row")
      .slice(2)
      .map((row) => within(row).getAllByRole("cell")[1].textContent);
    expect(scores).toEqual(["67", "33"]);
  });

  it("should explain the role on its heading", async () => {
    // given
    const contributors = [ContributorBuilder.create().build()];

    // when
    await render(
      <ContributorsTable window={WINDOW} contributors={contributors} totalCount={1} isLoading={false} />,
    );

    // then
    expect(
      screen.getByRole("img", { name: /a lead is expected to review more than they write/u }),
    ).toBeInTheDocument();
  });
});

describe("ContributorsTable working days column", () => {
  const BAMBOOHR_ON: IntegrationCapabilities = { ...NO_INTEGRATIONS, bamboohr: true };

  /** Three weeks and more of a range, some of which somebody was away for. */
  const away = () =>
    ContributorBuilder.create()
      .withDisplayName("alice")
      .withWorkingTime({ weekdays: 23, holidays: 2, leaveDays: 4.5, extraDaysCounted: 1 });

  const present = () =>
    ContributorBuilder.create().withDisplayName("bob").withWorkingTime({ weekdays: 23 });

  /** The cells of the row whose first cell names somebody. */
  const cellsOf = (name: string): HTMLElement[] => {
    const row = within(screen.getByTestId("tableBody"))
      .getAllByRole("row")
      .find((candidate) => within(candidate).getAllByRole("link")[0].textContent === name);
    if (row === undefined) throw new Error(`no row for ${name}`);
    return within(row).getAllByRole("cell");
  };

  it("should put the days beside the role, with what came off them underneath", async () => {
    // given / when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[away().build(), present().build()]}
        totalCount={2}
        isLoading={false}
      />,
    );

    // then
    const [, , role, days] = cellsOf("alice");
    expect(role).toHaveTextContent("Engineer");
    expect(within(days).getByText("16.5")).toBeInTheDocument();
    expect(within(days).getByText("2 holidays · 4.5 days of leave")).toBeInTheDocument();
    // Nothing came off, so there is nothing to explain.
    expect(cellsOf("bob")[3].textContent).toBe("23");
  });

  it("should leave the column out for a backend that sends no working days", async () => {
    // given / when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[ContributorBuilder.create().build()]}
        totalCount={1}
        isLoading={false}
      />,
    );

    // then
    // A column of dashes reads as a fault, and there is nothing to read in it.
    expect(screen.queryByText("Working days")).not.toBeInTheDocument();
  });

  it("should keep a row that brings no days last, whichever way the column is turned", async () => {
    // given
    // Not known is neither the most days nor the fewest.
    const unknown = ContributorBuilder.create().withDisplayName("dora").build();
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[unknown, away().build(), present().build()]}
        totalCount={3}
        isLoading={false}
      />,
    );
    const names = () =>
      within(screen.getByTestId("tableBody"))
        .getAllByRole("row")
        .map((row) => within(row).getAllByRole("link")[0].textContent);
    expect(cellsOf("dora")[3].textContent).toBe("-");

    // when
    fireEvent.click(screen.getByText("Working days"));

    // then
    expect(names()).toEqual(["bob", "alice", "dora"]);

    // when
    fireEvent.click(screen.getByText("Working days"));

    // then
    expect(names()).toEqual(["alice", "bob", "dora"]);
  });

  it("should open the workings behind a score with the days it was read over", async () => {
    // given / when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[away().build(), present().build()]}
        totalCount={2}
        isLoading={false}
      />,
    );

    // then
    const [, productivity] = cellsOf("alice");
    const workings = within(productivity)
      .getByText(/^\d+$/u)
      .closest("[title]")
      ?.getAttribute("title")
      ?.split("\n");
    expect(workings?.[0]).toBe(
      "Over 16.5 working days: 23 weekdays less 2 holidays and 4.5 days of leave. Work on 1 day off counts as extra, on top of a full week of work.",
    );
    expect(workings?.[1]).toMatch(/^Commits: /u);
  });

  it("should show a dash, and the reason for it, on somebody away for the whole range", async () => {
    // given
    // A month of leave used to be the worst score on the table.
    const onLeave = ContributorBuilder.create()
      .withDisplayName("carol")
      .withCommits(0)
      .withWorkingTime({ weekdays: 23, leaveDays: 23 })
      .build();

    // when
    await render(
      <ContributorsTable
        window={WINDOW}
        contributors={[onLeave, present().build()]}
        totalCount={2}
        isLoading={false}
      />,
    );

    // then
    const [, productivity, , days] = cellsOf("carol");
    const score = within(productivity).getByText("—");
    expect(score.closest("[title]")?.getAttribute("title")).toMatch(
      /^Over 0 working days: 23 weekdays less 23 days of leave\./u,
    );
    expect(within(days).getByText("23 days of leave")).toBeInTheDocument();
  });

  it("should mark somebody whose BambooHR account nobody has linked, once it is configured", async () => {
    // given
    // Every weekday counts for them, a month they spent away included, and
    // nothing else on the row looks any different for it.
    const linked = away()
      .withIdentities([
        { source: "vcs", sourceKey: "alice", displayName: "alice" },
        { source: "bamboohr", sourceKey: "101", displayName: "alice" },
      ])
      .build();
    const props = {
      window: WINDOW,
      contributors: [linked, present().build()],
      totalCount: 2,
      isLoading: false,
    };

    // when
    const configured = await render(
      <ContributorsTable {...props} capabilities={BAMBOOHR_ON} />,
    );

    // then
    const mark = within(cellsOf("bob")[3]).getByText("no BambooHR account");
    expect(mark).toHaveAttribute("tabindex", "0");
    expect(mark.getAttribute("title")).toContain("on the Identities tab");
    expect(within(cellsOf("alice")[3]).queryByText("no BambooHR account")).not.toBeInTheDocument();

    // when
    configured.unmount();
    await render(<ContributorsTable {...props} />);

    // then
    // Without BambooHR nobody has an account there, which is not a gap.
    expect(screen.queryByText("no BambooHR account")).not.toBeInTheDocument();
  });

  it("should say on both headings which days this install leaves out", async () => {
    // given
    const props = {
      window: WINDOW,
      contributors: [present().build()],
      totalCount: 1,
      isLoading: false,
    };

    // when
    const configured = await render(
      <ContributorsTable {...props} capabilities={BAMBOOHR_ON} />,
    );

    // then
    expect(
      screen.getAllByRole("img", { name: /so being away lowers nothing/u }),
    ).toHaveLength(2);
    expect(
      screen.getByRole("img", { name: /which is what the productivity score divides/u }),
    ).toBeInTheDocument();

    // when
    configured.unmount();
    await render(<ContributorsTable {...props} />);

    // then
    // An install that cannot know who was away must not promise that it does.
    expect(screen.queryByRole("img", { name: /lowers nothing/u })).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("img", { name: /Holidays and leave do count as working days here/u }),
    ).toHaveLength(2);
  });
});
