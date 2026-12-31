import type { LoggerService } from "@backstage/backend-plugin-api";
import { equivalentAddressesOf } from "../entities/email_domains";
import { identityKey, type IdentityLinkRecord } from "../entities/identity";
import type { CodeHealthStore } from "../repositories/code_health_store";
import type { CatalogReader, CatalogUser } from "../services/catalog_reader";
import type { DirectoryReader } from "../services/identity_resolver";

export interface ReconcileIdentitiesOptions {
  readonly store: CodeHealthStore;
  readonly catalog: CatalogReader;
  readonly directory: DirectoryReader;
  /** Domains on which the same name before the `@` is the same person. */
  readonly equivalentEmailDomains: readonly string[];
  readonly logger: LoggerService;
}

export interface ReconcileIdentitiesResult {
  readonly observed: number;
  /** Links written, for accounts that had none and for those that had an outdated one. */
  readonly linked: number;
}

/** A person the catalog had under one name, and the name it has them under now. */
interface Renaming {
  readonly from: string;
  readonly to: string;
}

/**
 * The user an account belongs to, going by its addresses.
 *
 * Its own address settles it. The equivalent ones do only while they lead to
 * one person: with two to choose from, the choice is somebody's to make on the
 * Identities screen.
 */
const ownerOf = (
  own: string,
  equivalents: readonly string[],
  users: ReadonlyMap<string, CatalogUser>,
): CatalogUser | undefined => {
  const exact = users.get(own);
  if (exact !== undefined) return exact;

  const candidates = equivalents.flatMap((address) => users.get(address) ?? []);
  const [first] = candidates;
  return candidates.every(({ entityRef }) => entityRef === first?.entityRef) ? first : undefined;
};

/**
 * Links every account whose e-mail address matches a catalog user.
 *
 * This is the one rule allowed to link without a human, and only because it is
 * the same rule the catalog itself uses to decide who a `User` entity is: two
 * accounts on the same address are the same person, or the directory is already
 * wrong about something more important than this dashboard. An address on one of
 * the domains the operator called equivalent is held to be the same address,
 * because the operator said so.
 *
 * Everything weaker — a matching surname, a username that resembles a name — is
 * offered as a suggestion on the Identities screen and never applied here. A
 * wrong automatic merge is close to invisible: the row simply reads a little
 * high, and nothing anywhere says two people were added together.
 *
 * A manual link is never overwritten. That is enforced in the store as well as
 * here, because this task runs every half hour and quietly undoing somebody's
 * correction is the single failure that would make the screen pointless.
 */
export class ReconcileIdentities {
  constructor(private readonly options: ReconcileIdentitiesOptions) {}

  /**
   * `recheckLinks` also moves the automatic links whose user is gone.
   *
   * A directory that names people after their address renames them when the
   * address changes. The old name would keep their accounts on a row apart from
   * everything linked since, and their role with it. It costs a lookup of every
   * linked user, so the caller decides how often that is worth it.
   */
  async run(input: { now: Date; recheckLinks?: boolean }): Promise<ReconcileIdentitiesResult> {
    const { store, catalog, equivalentEmailDomains, logger } = this.options;

    const [identities, links] = await Promise.all([
      store.listIdentities(),
      store.listIdentityLinks(),
    ]);

    const linked = new Set(links.map(identityKey));
    const outdated = input.recheckLinks
      ? await this.outdatedLinks(links)
      : new Map<string, string>();
    const open = identities.flatMap((identity) => {
      const key = identityKey(identity);
      const formerRef = outdated.get(key);
      if (identity.email === null || (linked.has(key) && formerRef === undefined)) return [];
      return [
        {
          identity,
          formerRef,
          own: identity.email.toLowerCase(),
          equivalents: equivalentAddressesOf(identity.email, equivalentEmailDomains),
        },
      ];
    });

    if (open.length === 0) return { observed: identities.length, linked: 0 };

    // Only the addresses that could possibly match are looked up, so the query
    // is bounded by the number of unlinked accounts rather than by the size of
    // the directory — which is routinely thousands of entities.
    const users = await catalog.findUsersByEmail(
      open.flatMap(({ own, equivalents }) => [own, ...equivalents]),
    );

    const matched = open.flatMap(({ identity, formerRef, own, equivalents }) => {
      const user = ownerOf(own, equivalents, users);
      return user === undefined ? [] : [{ identity, formerRef, entityRef: user.entityRef }];
    });
    const renamings = matched.flatMap(({ formerRef, entityRef }) =>
      formerRef === undefined ? [] : [{ from: formerRef, to: entityRef }],
    );

    // Before the links. A pass that dies in between finds them still outdated
    // and does both again. The other way round, the role would be left behind.
    await this.carryRoles(renamings);
    for (const { identity, entityRef } of matched) {
      await store.saveIdentityLink({
        source: identity.source,
        sourceKey: identity.sourceKey,
        entityRef,
        origin: "catalog-email",
        linkedBy: null,
        linkedAt: input.now,
      });
    }

    const created = matched.length - renamings.length;
    if (created > 0) {
      const unlinked = open.filter(({ formerRef }) => formerRef === undefined).length;
      logger.info(
        `linked ${created} of ${unlinked} unlinked accounts to catalog users by e-mail`,
      );
    }
    if (renamings.length > 0) {
      logger.info(
        `moved ${renamings.length} of ${outdated.size} accounts linked to a user the catalog no ` +
          "longer has to the one their e-mail matches now",
      );
    }

    return { observed: identities.length, linked: matched.length };
  }

  /**
   * The accounts linked automatically to a user the catalog no longer has, with
   * the name of that user.
   */
  private async outdatedLinks(
    links: readonly IdentityLinkRecord[],
  ): Promise<ReadonlyMap<string, string>> {
    const automatic = links.filter(({ origin }) => origin !== "manual");
    const users = await this.options.directory.getUsersByRef(
      automatic.map(({ entityRef }) => entityRef),
    );
    return new Map(
      automatic
        .filter(({ entityRef }) => !users.has(entityRef))
        .map((link) => [identityKey(link), link.entityRef]),
    );
  }

  /**
   * Gives a renamed user the role they had under their old name.
   *
   * A role is stored under the user somebody is linked to, so left alone it
   * would apply to nobody, and a lead would be scored as an engineer overnight.
   * The latest assignment stands, as it does wherever roles are read. Accounts
   * of one old name that went to different users say nothing about whose role it
   * was, so none of them gets it.
   */
  private async carryRoles(renamings: readonly Renaming[]): Promise<void> {
    if (renamings.length === 0) return;

    const { store, logger } = this.options;
    const roles = new Map(
      (await store.listContributorRoles()).map((role) => [role.personKey, role]),
    );
    const newNames = new Map<string, Set<string>>();
    for (const { from, to } of renamings) {
      newNames.set(from, (newNames.get(from) ?? new Set<string>()).add(to));
    }

    let carried = 0;
    for (const [from, [to, ...others]] of newNames) {
      const role = roles.get(from);
      if (role === undefined || to === undefined || others.length > 0) continue;
      const current = roles.get(to);
      if (current !== undefined && current.assignedAt >= role.assignedAt) continue;

      const record = { ...role, personKey: to };
      await store.saveContributorRole(record);
      roles.set(to, record);
      carried += 1;
    }
    if (carried > 0) {
      logger.info(`assigned ${carried} roles under the new name of a user the catalog renamed`);
    }
  }
}
