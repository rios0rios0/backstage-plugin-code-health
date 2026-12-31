import {
  LinkIdentity,
  MalformedEntityRefError,
  NotAUserReferenceError,
  UnknownIdentityError,
  UnknownUserError,
} from "../../../src/domain/commands/link_identity";
import { ListContributorSummaries } from "../../../src/domain/commands/list_contributor_summaries";
import { ListIdentities } from "../../../src/domain/commands/list_identities";
import {
  ReconcileIdentities,
  type ReconcileIdentitiesOptions,
} from "../../../src/domain/commands/reconcile_identities";
import { loadPersonDirectory } from "../../../src/domain/entities/person_directory";
import type { CatalogUser } from "../../../src/domain/services/catalog_reader";
import { DiscoveredRepositoryBuilder } from "../../builders/discovered_repository_builder";
import { EventBuilder } from "../../builders/event_builder";
import { WakaTimeMetricsBuilder } from "../../builders/wakatime_metrics_builder";
import { InMemoryCodeHealthStore } from "../../doubles/in_memory_code_health_store";
import { RecordingLogger } from "../../doubles/recording_logger";
import { StubCatalogReader } from "../../doubles/stub_catalog_reader";
import { StubDirectoryReader } from "../../doubles/stub_directory_reader";

const NOW = new Date("2026-08-10T12:00:00.000Z");
const WINDOW = {
  from: new Date("2026-08-09T00:00:00.000Z"),
  to: new Date("2026-08-11T00:00:00.000Z"),
};

const seed = async (
  identities: Array<{
    source: "vcs" | "wakatime" | "jira" | "confluence" | "bamboohr";
    sourceKey: string;
    displayName?: string | null;
    email?: string | null;
  }>,
) => {
  const store = new InMemoryCodeHealthStore();
  await store.recordObservedIdentities({
    identities: identities.map((identity) => ({
      source: identity.source,
      sourceKey: identity.sourceKey,
      displayName: identity.displayName ?? null,
      email: identity.email ?? null,
      avatarUrl: null,
      profileUrl: null,
    })),
    now: NOW,
  });
  return store;
};

describe("ListIdentities", () => {
  it("should list every observed account with its link", async () => {
    // given
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com" },
      { source: "wakatime", sourceKey: "jrios" },
    ]);
    await store.saveIdentityLink({
      source: "vcs",
      sourceKey: "dev@example.com",
      entityRef: "user:default/felipe",
      origin: "catalog-email",
      linkedBy: null,
      linkedAt: NOW,
    });

    // when
    const rows = await new ListIdentities(store, new StubDirectoryReader()).run({});

    // then
    expect(rows).toHaveLength(2);
    expect(rows[0]?.link?.entityRef).toBe("user:default/felipe");
    expect(rows[0]?.identity.firstSeenAt).toBe(NOW.toISOString());
    expect(rows[1]?.link).toBeNull();
  });

  it("should narrow the listing to one source", async () => {
    // given
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com" },
      { source: "wakatime", sourceKey: "jrios" },
    ]);

    // when
    const rows = await new ListIdentities(store, new StubDirectoryReader()).run({
      sources: ["wakatime"],
    });

    // then
    expect(rows.map((row) => row.identity.source)).toEqual(["wakatime"]);
  });

  it("should show only the accounts nobody has linked when asked", async () => {
    // given
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com" },
      { source: "wakatime", sourceKey: "jrios" },
    ]);
    await store.saveIdentityLink({
      source: "vcs",
      sourceKey: "dev@example.com",
      entityRef: "user:default/felipe",
      origin: "manual",
      linkedBy: "user:default/admin",
      linkedAt: NOW,
    });

    // when
    const rows = await new ListIdentities(store, new StubDirectoryReader()).run({
      linked: false,
    });

    // then
    expect(rows.map((row) => row.identity.sourceKey)).toEqual(["jrios"]);
  });

  it("should offer ranked suggestions for an unlinked account", async () => {
    // given
    const store = await seed([
      { source: "wakatime", sourceKey: "jrios", displayName: "Felipe Rios" },
    ]);
    const directory = new StubDirectoryReader([
      {
        entityRef: "user:default/felipe",
        displayName: "Felipe Rios",
        email: "felipe@example.com",
        picture: null,
      },
      {
        entityRef: "user:default/ana",
        displayName: "Ana Costa",
        email: "ana@example.com",
        picture: null,
      },
    ]);

    // when
    const [row] = await new ListIdentities(store, directory).run({});

    // then
    expect(row?.suggestions.map((suggestion) => suggestion.entityRef)).toEqual([
      "user:default/felipe",
    ]);
    expect(row?.suggestions[0]?.reason).toBe("same display name");
  });

  it("should offer nothing for an account that already has a link", async () => {
    // given
    // Offering alternatives beside a correct row invites somebody to change it
    // for a plausible-looking wrong one.
    const store = await seed([
      { source: "wakatime", sourceKey: "jrios", displayName: "Felipe Rios" },
    ]);
    await store.saveIdentityLink({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "user:default/felipe",
      origin: "manual",
      linkedBy: "user:default/admin",
      linkedAt: NOW,
    });
    const directory = new StubDirectoryReader([
      {
        entityRef: "user:default/felipe",
        displayName: "Felipe Rios",
        email: null,
        picture: null,
      },
    ]);

    // when
    const [row] = await new ListIdentities(store, directory).run({});

    // then
    expect(row?.suggestions).toEqual([]);
    // And the directory is not enumerated at all when nothing needs suggesting.
    expect(directory.listUserCalls).toBe(0);
  });

  it("should enumerate the directory once for the whole listing", async () => {
    // given
    // Per row it would turn a screen with two hundred unlinked accounts into
    // two hundred catalog queries.
    const store = await seed([
      { source: "wakatime", sourceKey: "one" },
      { source: "wakatime", sourceKey: "two" },
    ]);
    const directory = new StubDirectoryReader();

    // when
    await new ListIdentities(store, directory).run({});

    // then
    expect(directory.listUserCalls).toBe(1);
  });
});

describe("LinkIdentity", () => {
  it("should link an observed account to a catalog user", async () => {
    // given
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);
    const directory = new StubDirectoryReader([
      { entityRef: "user:default/felipe", displayName: "Felipe", email: null, picture: null },
    ]);

    // when
    await new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "JRios",
      entityRef: "user:default/felipe",
      linkedBy: "user:default/admin",
      now: NOW,
    });

    // then
    const [link] = await store.listIdentityLinks();
    expect(link).toEqual({
      source: "wakatime",
      // Normalised on the way in, so a link made from a differently-cased
      // spelling still matches the account the collector recorded.
      sourceKey: "jrios",
      entityRef: "user:default/felipe",
      origin: "manual",
      linkedBy: "user:default/admin",
      linkedAt: NOW,
    });
  });

  it("should store the catalog's own reference, not the one that was typed", async () => {
    // given
    // The catalog resolves `user:jdoe` with the namespace omitted just as
    // happily as the canonical form, and the stored string *is* the person key
    // — so keeping the typed one would produce a key that never joins the
    // canonical one reconciliation writes, and the same human would hold two
    // rows.
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);
    const directory = new StubDirectoryReader([
      { entityRef: "user:default/felipe", displayName: "Felipe", email: null, picture: null },
    ]);

    // when
    await new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "user:felipe",
      linkedBy: null,
      now: NOW,
    });

    // then
    const [link] = await store.listIdentityLinks();
    expect(link?.entityRef).toBe("user:default/felipe");
  });

  it("should reject a reference that is not one at all", async () => {
    // given
    // A bare name reaches the catalog's own parser, which throws rather than
    // answering — so the screen would show a 500 where it promises to say
    // plainly that the user does not exist.
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);

    // when
    const linking = new LinkIdentity(store, new StubDirectoryReader()).link({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "felipe",
      linkedBy: null,
      now: NOW,
    });

    // then
    await expect(linking).rejects.toThrow(MalformedEntityRefError);
  });

  it("should refuse a reference that names something other than a user", async () => {
    // given
    // Any kind parses, and the directory lookup would answer for a group with
    // a user-shaped record built from its name — a link stored as
    // `user:default/platform`, which is either nobody or the wrong person.
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);
    const directory = new StubDirectoryReader([
      { entityRef: "user:default/platform", displayName: "Platform", email: null, picture: null },
    ]);

    // when
    const linking = new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "group:default/platform",
      linkedBy: null,
      now: NOW,
    });

    // then
    await expect(linking).rejects.toThrow(NotAUserReferenceError);
    expect(await store.listIdentityLinks()).toEqual([]);
    expect(directory.refLookups).toEqual([]);
  });

  it("should refuse an account nobody has observed", async () => {
    // given
    // A link to an account that matches nothing looks exactly like a link that
    // worked, and the person who made it has no way to tell.
    const store = await seed([]);
    const directory = new StubDirectoryReader([
      { entityRef: "user:default/felipe", displayName: null, email: null, picture: null },
    ]);

    // when
    const linking = new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "ghost",
      entityRef: "user:default/felipe",
      linkedBy: null,
      now: NOW,
    });

    // then
    await expect(linking).rejects.toThrow(UnknownIdentityError);
    expect(await store.listIdentityLinks()).toEqual([]);
  });

  it("should refuse a user the catalog does not hold", async () => {
    // given
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);

    // when
    const linking = new LinkIdentity(store, new StubDirectoryReader()).link({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "user:default/nobody",
      linkedBy: null,
      now: NOW,
    });

    // then
    await expect(linking).rejects.toThrow(UnknownUserError);
  });

  it("should remove a link", async () => {
    // given
    const store = await seed([{ source: "wakatime", sourceKey: "jrios" }]);
    await store.saveIdentityLink({
      source: "wakatime",
      sourceKey: "jrios",
      entityRef: "user:default/felipe",
      origin: "manual",
      linkedBy: null,
      linkedAt: NOW,
    });

    // when
    await new LinkIdentity(store, new StubDirectoryReader()).unlink({
      source: "wakatime",
      sourceKey: "JRios",
    });

    // then
    expect(await store.listIdentityLinks()).toEqual([]);
  });
});

describe("ReconcileIdentities", () => {
  const reconcile = (
    store: InMemoryCodeHealthStore,
    catalog: StubCatalogReader,
    options: Partial<ReconcileIdentitiesOptions> = {},
  ) =>
    new ReconcileIdentities({
      store,
      catalog,
      directory: new StubDirectoryReader(),
      equivalentEmailDomains: [],
      logger: new RecordingLogger(),
      ...options,
    });

  const aCatalogUser = (name: string): CatalogUser => ({
    entityRef: `user:default/${name}`,
    displayName: null,
    picture: null,
  });

  it("should link an account whose e-mail matches a catalog user", async () => {
    // given
    // The same rule the catalog itself uses to decide who a `User` is, which is
    // why it is the one rule allowed to link without a human.
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com", email: "dev@example.com" },
    ]);
    const catalog = new StubCatalogReader().withUsers({
      "dev@example.com": {
        entityRef: "user:default/felipe",
        displayName: "Felipe",
        picture: null,
      },
    });

    // when
    const result = await reconcile(store, catalog).run({ now: NOW });

    // then
    expect(result.linked).toBe(1);
    const [link] = await store.listIdentityLinks();
    expect(link?.entityRef).toBe("user:default/felipe");
    expect(link?.origin).toBe("catalog-email");
    expect(link?.linkedBy).toBeNull();
  });

  it("should leave an account with no e-mail for a human to link", async () => {
    // given
    // A GitHub login and a WakaTime username carry no address, and a name
    // resemblance is not evidence enough to merge two people on.
    const store = await seed([{ source: "wakatime", sourceKey: "jrios", displayName: "Felipe" }]);
    const catalog = new StubCatalogReader().withUsers({
      "felipe@example.com": {
        entityRef: "user:default/felipe",
        displayName: "Felipe",
        picture: null,
      },
    });

    // when
    const result = await reconcile(store, catalog).run({ now: NOW });

    // then
    expect(result.linked).toBe(0);
    expect(await store.listIdentityLinks()).toEqual([]);
  });

  it("should not touch the catalog when everything is already linked", async () => {
    // given
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com", email: "dev@example.com" },
    ]);
    await store.saveIdentityLink({
      source: "vcs",
      sourceKey: "dev@example.com",
      entityRef: "user:default/felipe",
      origin: "catalog-email",
      linkedBy: null,
      linkedAt: NOW,
    });
    const catalog = new StubCatalogReader();

    // when
    const result = await reconcile(store, catalog).run({ now: NOW });

    // then
    expect(result).toEqual({ observed: 1, linked: 0 });
    expect(catalog.emailLookups).toEqual([]);
  });

  it("should never overwrite a manual link", async () => {
    // given
    // This task runs every few minutes; quietly undoing somebody's correction
    // is the single failure that would make the Identities screen pointless.
    const store = await seed([
      { source: "vcs", sourceKey: "dev@example.com", email: "dev@example.com" },
    ]);
    await store.saveIdentityLink({
      source: "vcs",
      sourceKey: "dev@example.com",
      entityRef: "user:default/right",
      origin: "manual",
      linkedBy: "user:default/admin",
      linkedAt: NOW,
    });
    const catalog = new StubCatalogReader().withUsers({
      "dev@example.com": {
        entityRef: "user:default/wrong",
        displayName: null,
        picture: null,
      },
    });

    // when
    await reconcile(store, catalog).run({ now: NOW });

    // then
    const [link] = await store.listIdentityLinks();
    expect(link?.entityRef).toBe("user:default/right");
  });

  it("should leave an account whose address matches nobody alone", async () => {
    // given
    const store = await seed([
      { source: "vcs", sourceKey: "bot@ci.local", email: "bot@ci.local" },
    ]);
    const catalog = new StubCatalogReader().withUsers({});

    // when
    const result = await reconcile(store, catalog).run({ now: NOW });

    // then
    expect(result.linked).toBe(0);
    expect(await store.listIdentityLinks()).toEqual([]);
  });

  describe("while an organisation changes its e-mail domain", () => {
    const equivalentEmailDomains = ["acme.com", "acme.io"];

    it.each([
      ["acme.com", "acme.io"],
      ["acme.io", "acme.com"],
    ])(
      "should link an account on %s when the directory has the person on %s",
      async (accountDomain, directoryDomain) => {
        // given
        // Every system moves on a day of its own, so either side can be the
        // one that is still on the old domain.
        const store = await seed([
          { source: "bamboohr", sourceKey: "101", email: `Jane@${accountDomain}` },
        ]);
        const catalog = new StubCatalogReader().withUsers({
          [`jane@${directoryDomain}`]: aCatalogUser("jane"),
        });

        // when
        const result = await reconcile(store, catalog, { equivalentEmailDomains }).run({
          now: NOW,
        });

        // then
        expect(result.linked).toBe(1);
        expect(await store.listIdentityLinks()).toEqual([
          {
            source: "bamboohr",
            sourceKey: "101",
            entityRef: "user:default/jane",
            origin: "catalog-email",
            linkedBy: null,
            linkedAt: NOW,
          },
        ]);
      },
    );

    it("should not link across domains nobody called equivalent", async () => {
      // given
      // The same name at a public provider is whoever registered it first.
      const store = await seed([
        { source: "wakatime", sourceKey: "jane", email: "jane@example.net" },
        { source: "bamboohr", sourceKey: "101", email: "jane@acme.com" },
      ]);
      const catalog = new StubCatalogReader().withUsers({
        "jane@acme.io": aCatalogUser("jane"),
      });

      // when
      const undeclared = await reconcile(store, catalog).run({ now: NOW });
      const declared = await reconcile(store, catalog, { equivalentEmailDomains }).run({
        now: NOW,
      });

      // then
      expect(undeclared.linked).toBe(0);
      expect(declared.linked).toBe(1);
      expect((await store.listIdentityLinks()).map((link) => link.source)).toEqual(["bamboohr"]);
    });

    it("should prefer the user on the account's own address", async () => {
      // given
      const store = await seed([{ source: "vcs", sourceKey: "jane", email: "jane@acme.com" }]);
      const catalog = new StubCatalogReader().withUsers({
        "jane@acme.io": aCatalogUser("jane.of.io"),
        "jane@acme.com": aCatalogUser("jane.of.com"),
      });

      // when
      await reconcile(store, catalog, { equivalentEmailDomains }).run({ now: NOW });

      // then
      const [link] = await store.listIdentityLinks();
      expect(link?.entityRef).toBe("user:default/jane.of.com");
    });

    it("should leave an account alone when its name is two people's on the other domains", async () => {
      // given
      // Either could be the right one, and a wrong merge is close to invisible.
      const store = await seed([{ source: "vcs", sourceKey: "jane", email: "jane@acme.com" }]);
      const catalog = new StubCatalogReader().withUsers({
        "jane@acme.io": aCatalogUser("jane.doe"),
        "jane@acme.dev": aCatalogUser("jane.roe"),
      });

      // when
      const result = await reconcile(store, catalog, {
        equivalentEmailDomains: ["acme.com", "acme.io", "acme.dev"],
      }).run({ now: NOW });

      // then
      expect(result.linked).toBe(0);
      expect(await store.listIdentityLinks()).toEqual([]);
    });
  });

  describe("when a linked user is no longer in the catalog", () => {
    /** An account linked to a user whose entity has been renamed since. */
    const aRenamedUser = async (origin: "manual" | "catalog-email") => {
      const store = await seed([
        { source: "vcs", sourceKey: "jane@acme.com", email: "jane@acme.com" },
      ]);
      await store.saveIdentityLink({
        source: "vcs",
        sourceKey: "jane@acme.com",
        entityRef: "user:default/jane_acme.com",
        origin,
        linkedBy: null,
        linkedAt: new Date("2026-01-01T00:00:00.000Z"),
      });
      return store;
    };
    /** The same person after the domain change: another name, and another address. */
    const theNewName = () =>
      new StubCatalogReader().withUsers({ "jane@acme.io": aCatalogUser("jane_acme.io") });
    const equivalentEmailDomains = ["acme.com", "acme.io"];

    it("should move an automatic link to the user the address belongs to now", async () => {
      // given
      // A directory that names people after their address renames every one of
      // them when the domain changes. The old name leaves its accounts on a row
      // of their own, apart from whatever was linked since.
      const store = await aRenamedUser("catalog-email");
      const logger = new RecordingLogger();

      // when
      const result = await reconcile(store, theNewName(), {
        equivalentEmailDomains,
        logger,
      }).run({ now: NOW, recheckLinks: true });

      // then
      expect(result.linked).toBe(1);
      const [link] = await store.listIdentityLinks();
      expect(link).toMatchObject({
        entityRef: "user:default/jane_acme.io",
        origin: "catalog-email",
        linkedAt: NOW,
      });
      expect(logger.at("info")).toEqual([
        "moved 1 of 1 accounts linked to a user the catalog no longer has to the one their e-mail matches now",
      ]);
    });

    describe("and an administrator had given them a role", () => {
      const OLD_NAME = "user:default/jane_acme.com";
      const NEW_NAME = "user:default/jane_acme.io";
      const aLead = (personKey: string, assignedAt: string) => ({
        personKey,
        role: "lead" as const,
        assignedBy: "user:default/admin",
        assignedAt: new Date(assignedAt),
      });

      it("should score them in the same role under the new name", async () => {
        // given
        // The role is stored under the old name. Left there it would apply to
        // nobody, and a lead would be scored as an engineer from one day to the
        // next.
        const store = await aRenamedUser("catalog-email");
        await store.saveContributorRole(aLead(OLD_NAME, "2026-02-01T00:00:00.000Z"));
        const logger = new RecordingLogger();

        // when
        await reconcile(store, theNewName(), { equivalentEmailDomains, logger }).run({
          now: NOW,
          recheckLinks: true,
        });

        // then
        expect((await loadPersonDirectory(store)).roleOf(NEW_NAME)).toBe("lead");
        // Who decided it, and when, is still what an administrator reads there.
        expect(await store.listContributorRoles()).toContainEqual(
          aLead(NEW_NAME, "2026-02-01T00:00:00.000Z"),
        );
        expect(logger.at("info")).toContain(
          "assigned 1 roles under the new name of a user the catalog renamed",
        );
      });

      it("should keep a role given under the new name since", async () => {
        // given
        const store = await aRenamedUser("catalog-email");
        await store.saveContributorRole(aLead(OLD_NAME, "2026-02-01T00:00:00.000Z"));
        await store.saveContributorRole({
          ...aLead(NEW_NAME, "2026-03-01T00:00:00.000Z"),
          role: "engineer",
        });

        // when
        await reconcile(store, theNewName(), { equivalentEmailDomains }).run({
          now: NOW,
          recheckLinks: true,
        });

        // then
        expect((await loadPersonDirectory(store)).roleOf(NEW_NAME)).toBe("engineer");
      });

      it("should take the latest role when two old names were one person", async () => {
        // given
        // A directory that went back and forth leaves two names behind.
        const store = await aRenamedUser("catalog-email");
        await store.recordObservedIdentities({
          identities: [
            {
              source: "wakatime",
              sourceKey: "jane",
              displayName: null,
              email: "jane@acme.io",
              avatarUrl: null,
              profileUrl: null,
            },
          ],
          now: NOW,
        });
        await store.saveIdentityLink({
          source: "wakatime",
          sourceKey: "jane",
          entityRef: "user:default/jane",
          origin: "catalog-email",
          linkedBy: null,
          linkedAt: NOW,
        });
        await store.saveContributorRole(aLead("user:default/jane", "2026-04-01T00:00:00.000Z"));
        await store.saveContributorRole({
          ...aLead(OLD_NAME, "2026-02-01T00:00:00.000Z"),
          role: "engineer",
        });

        // when
        await reconcile(store, theNewName(), { equivalentEmailDomains }).run({
          now: NOW,
          recheckLinks: true,
        });

        // then
        expect((await loadPersonDirectory(store)).roleOf(NEW_NAME)).toBe("lead");
      });

      it("should give it to nobody when their accounts went to different people", async () => {
        // given
        // Two accounts of one old name now match two users, so there is no
        // telling which of them the role was meant for.
        const store = await aRenamedUser("catalog-email");
        await store.recordObservedIdentities({
          identities: [
            {
              source: "wakatime",
              sourceKey: "jane",
              displayName: null,
              email: "j.doe@acme.com",
              avatarUrl: null,
              profileUrl: null,
            },
          ],
          now: NOW,
        });
        await store.saveIdentityLink({
          source: "wakatime",
          sourceKey: "jane",
          entityRef: OLD_NAME,
          origin: "catalog-email",
          linkedBy: null,
          linkedAt: NOW,
        });
        await store.saveContributorRole(aLead(OLD_NAME, "2026-02-01T00:00:00.000Z"));
        const catalog = new StubCatalogReader().withUsers({
          "jane@acme.io": aCatalogUser("jane_acme.io"),
          "j.doe@acme.io": aCatalogUser("j.doe_acme.io"),
        });

        // when
        const result = await reconcile(store, catalog, { equivalentEmailDomains }).run({
          now: NOW,
          recheckLinks: true,
        });

        // then
        expect(result.linked).toBe(2);
        const people = await loadPersonDirectory(store);
        expect(people.roleOf(NEW_NAME)).toBe("engineer");
        expect(people.roleOf("user:default/j.doe_acme.io")).toBe("engineer");
      });
    });

    it("should keep the link when the address belongs to nobody now", async () => {
      // given
      // Somebody who left. What they did stays on the row it was always on.
      const store = await aRenamedUser("catalog-email");

      // when
      const result = await reconcile(store, new StubCatalogReader()).run({
        now: NOW,
        recheckLinks: true,
      });

      // then
      expect(result.linked).toBe(0);
      const [link] = await store.listIdentityLinks();
      expect(link?.entityRef).toBe("user:default/jane_acme.com");
    });

    it("should never move a manual link", async () => {
      // given
      const store = await aRenamedUser("manual");

      // when
      const result = await reconcile(store, theNewName(), { equivalentEmailDomains }).run({
        now: NOW,
        recheckLinks: true,
      });

      // then
      expect(result.linked).toBe(0);
      const [link] = await store.listIdentityLinks();
      expect(link?.entityRef).toBe("user:default/jane_acme.com");
    });

    it("should leave a link alone while its user is still there", async () => {
      // given
      const store = await aRenamedUser("catalog-email");
      const catalog = theNewName();
      const directory = new StubDirectoryReader([
        {
          entityRef: "user:default/jane_acme.com",
          displayName: "Jane",
          email: null,
          picture: null,
        },
      ]);

      // when
      const result = await reconcile(store, catalog, { directory, equivalentEmailDomains }).run({
        now: NOW,
        recheckLinks: true,
      });

      // then
      expect(result.linked).toBe(0);
      expect(catalog.emailLookups).toEqual([]);
      const [link] = await store.listIdentityLinks();
      expect(link?.entityRef).toBe("user:default/jane_acme.com");
    });

    it("should look for missing users only when asked to", async () => {
      // given
      // Ingestion links every few minutes, and a rename can wait for discovery.
      const store = await aRenamedUser("catalog-email");
      const directory = new StubDirectoryReader();

      // when
      const result = await reconcile(store, theNewName(), {
        directory,
        equivalentEmailDomains,
      }).run({ now: NOW });

      // then
      expect(result.linked).toBe(0);
      expect(directory.refLookups).toEqual([]);
    });
  });
});

describe("the linking chain, end to end", () => {
  it("should take somebody's leave off their working days when BambooHR is on the other domain", async () => {
    // given
    // The directory moved to the new domain and BambooHR has not, so the two
    // addresses of one person differ in nothing but the domain.
    const store = await seed([
      { source: "vcs", sourceKey: "jane@acme.io", email: "jane@acme.io" },
      { source: "bamboohr", sourceKey: "101", displayName: "Jane Doe", email: "jane@acme.com" },
    ]);
    const repository = DiscoveredRepositoryBuilder.create().build();
    await store.syncRepositories({ discovered: [repository], retentionDays: 365, now: NOW });
    await store.commitIngestion({
      repositoryId: repository.id,
      events: [
        EventBuilder.commit()
          .withRepository(repository.id)
          .withActor("jane@acme.io")
          .at("2026-08-10T10:00:00.000Z")
          .build(),
      ],
      chunk: { repositoryId: repository.id, kinds: ["commit"], days: [], ingestedAt: NOW },
      status: "active",
      now: NOW,
    });
    await store.saveContributorMetrics({
      source: "bamboohr",
      day: "2026-08-11",
      capturedAt: NOW,
      metrics: new Map([["101", { leave: 1, holiday: false }]]),
    });
    const catalog = new StubCatalogReader().withUsers({
      "jane@acme.io": { entityRef: "user:default/jane", displayName: "Jane Doe", picture: null },
    });
    const rowAfterLinking = async (equivalentEmailDomains: readonly string[]) => {
      await new ReconcileIdentities({
        store,
        catalog,
        directory: new StubDirectoryReader(),
        equivalentEmailDomains,
        logger: new RecordingLogger(),
      }).run({ now: NOW });
      const [row] = await new ListContributorSummaries({
        store,
        now: () => new Date("2026-08-31T00:00:00.000Z"),
      }).run({
        from: new Date("2026-08-10T00:00:00.000Z"),
        to: new Date("2026-08-15T00:00:00.000Z"),
      });
      return { sources: row?.identities.map(({ source }) => source), time: row?.workingTime };
    };

    // when
    const before = await rowAfterLinking([]);
    const after = await rowAfterLinking(["acme.com", "acme.io"]);

    // then
    expect(before.sources).toEqual(["vcs"]);
    expect(before.time).toMatchObject({ weekdays: 5, leaveDays: 0 });
    expect(after.sources?.toSorted()).toEqual(["bamboohr", "vcs"]);
    expect(after.time).toMatchObject({ weekdays: 5, leaveDays: 1 });
  });

  it("should put a commit author and a WakaTime account on one row once both are linked", async () => {
    // given
    // The whole point of the machinery: ingestion observes the commit author,
    // reconciliation links it on the address, a person links the WakaTime
    // username the automatic rule could not, and the contributor row adds up.
    const store = new InMemoryCodeHealthStore();
    const [repository] = (
      await (async () => {
        const discovered = [DiscoveredRepositoryBuilder.create().build()];
        await store.syncRepositories({ discovered, retentionDays: 365, now: NOW });
        return discovered;
      })()
    );

    await store.commitIngestion({
      repositoryId: repository!.id,
      events: [
        EventBuilder.commit()
          .withRepository(repository!.id)
          .withActor("felipe@acme.com")
          .at("2026-08-09T10:00:00.000Z")
          .build(),
      ],
      chunk: { repositoryId: repository!.id, kinds: ["commit"], days: [], ingestedAt: NOW },
      status: "active",
      now: NOW,
    });

    // Ingestion records the accounts it met; the snapshot pass records WakaTime's.
    await store.recordObservedIdentities({
      identities: [
        {
          source: "vcs",
          sourceKey: "felipe@acme.com",
          displayName: "Felipe Rios",
          email: "felipe@acme.com",
          avatarUrl: null,
          profileUrl: null,
        },
        {
          source: "wakatime",
          sourceKey: "frios",
          displayName: "Felipe Rios",
          // No address: WakaTime reports a username, which is exactly why the
          // automatic rule cannot close this half.
          email: null,
          avatarUrl: null,
          profileUrl: null,
        },
      ],
      now: NOW,
    });
    await store.saveContributorMetrics({
      source: "wakatime",
      day: "2026-08-09",
      capturedAt: NOW,
      metrics: new Map([
        ["frios", WakaTimeMetricsBuilder.aDay("2026-08-09").withSeconds(7200).build()],
      ]),
    });

    const catalog = new StubCatalogReader().withUsers({
      "felipe@acme.com": {
        entityRef: "user:default/felipe",
        displayName: "Felipe Rios",
        picture: null,
      },
    });
    const directory = new StubDirectoryReader([
      {
        entityRef: "user:default/felipe",
        displayName: "Felipe Rios",
        email: "felipe@acme.com",
        picture: null,
      },
    ]);

    // when
    await new ReconcileIdentities({
      store,
      catalog,
      directory,
      equivalentEmailDomains: [],
      logger: new RecordingLogger(),
    }).run({ now: NOW });

    // then
    // The address matched, so the commit author is already a person; the
    // WakaTime account is still on a row of its own.
    const beforeLinking = await new ListContributorSummaries({ store, directory }).run(WINDOW);
    expect(beforeLinking.map((row) => row.key).sort()).toEqual([
      "user:default/felipe",
      "wakatime:frios",
    ]);

    // when
    // The Identities screen offers the match and somebody confirms it.
    const [row] = await new ListIdentities(store, directory).run({ linked: false });
    expect(row?.suggestions[0]?.entityRef).toBe("user:default/felipe");

    await new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "frios",
      entityRef: "user:default/felipe",
      linkedBy: "user:default/admin",
      now: NOW,
    });

    // then
    const afterLinking = await new ListContributorSummaries({ store, directory }).run(WINDOW);
    expect(afterLinking).toHaveLength(1);
    expect(afterLinking[0]).toMatchObject({
      key: "user:default/felipe",
      entityRef: "user:default/felipe",
      displayName: "Felipe Rios",
      commits: 1,
    });
    expect(afterLinking[0]?.wakaTimeMetrics?.totalSeconds).toBe(7200);
    expect(afterLinking[0]?.identities.map((identity) => identity.source).sort()).toEqual([
      "vcs",
      "wakatime",
    ]);
  });

  it("should apply a link made today to a window collected before it", async () => {
    // given
    // Links are applied when a row is built, not when a measurement is taken,
    // which is the whole reason a correction is worth making at all.
    const store = new InMemoryCodeHealthStore();
    await store.recordObservedIdentities({
      identities: [
        {
          source: "wakatime",
          sourceKey: "frios",
          displayName: "Felipe",
          email: null,
          avatarUrl: null,
          profileUrl: null,
        },
      ],
      now: NOW,
    });
    await store.saveContributorMetrics({
      source: "wakatime",
      day: "2026-08-09",
      capturedAt: NOW,
      metrics: new Map([
        ["frios", WakaTimeMetricsBuilder.aDay("2026-08-09").withSeconds(600).build()],
      ]),
    });
    const directory = new StubDirectoryReader([
      { entityRef: "user:default/felipe", displayName: "Felipe", email: null, picture: null },
    ]);

    // when
    // The link is made long after the measurement was stored.
    await new LinkIdentity(store, directory).link({
      source: "wakatime",
      sourceKey: "frios",
      entityRef: "user:default/felipe",
      linkedBy: "user:default/admin",
      now: new Date("2026-09-01T00:00:00.000Z"),
    });

    // then
    const [contributor] = await new ListContributorSummaries({ store, directory }).run(WINDOW);
    expect(contributor?.key).toBe("user:default/felipe");
    expect(contributor?.wakaTimeMetrics?.totalSeconds).toBe(600);
  });
});
