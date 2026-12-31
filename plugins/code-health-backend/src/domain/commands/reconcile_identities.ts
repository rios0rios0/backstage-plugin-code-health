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
   * everything linked since. It costs a lookup of every linked user, so the
   * caller decides how often that is worth it.
   */
  async run(input: { now: Date; recheckLinks?: boolean }): Promise<ReconcileIdentitiesResult> {
    const { store, catalog, equivalentEmailDomains, logger } = this.options;

    const [identities, links] = await Promise.all([
      store.listIdentities(),
      store.listIdentityLinks(),
    ]);

    const linked = new Set(links.map(identityKey));
    const outdated = input.recheckLinks ? await this.outdatedLinks(links) : new Set<string>();
    const open = identities.flatMap((identity) => {
      const key = identityKey(identity);
      const isOutdated = outdated.has(key);
      if (identity.email === null || (linked.has(key) && !isOutdated)) return [];
      return [
        {
          identity,
          isOutdated,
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

    let created = 0;
    let moved = 0;
    for (const { identity, isOutdated, own, equivalents } of open) {
      const user = ownerOf(own, equivalents, users);
      if (user === undefined) continue;

      await store.saveIdentityLink({
        source: identity.source,
        sourceKey: identity.sourceKey,
        entityRef: user.entityRef,
        origin: "catalog-email",
        linkedBy: null,
        linkedAt: input.now,
      });
      if (isOutdated) moved += 1;
      else created += 1;
    }

    if (created > 0) {
      const unlinked = open.filter(({ isOutdated }) => !isOutdated).length;
      logger.info(
        `linked ${created} of ${unlinked} unlinked accounts to catalog users by e-mail`,
      );
    }
    if (moved > 0) {
      logger.info(
        `moved ${moved} of ${outdated.size} accounts linked to a user the catalog no longer has to ` +
          "the one their e-mail matches now",
      );
    }

    return { observed: identities.length, linked: created + moved };
  }

  /** The accounts linked automatically to a user the catalog no longer has. */
  private async outdatedLinks(links: readonly IdentityLinkRecord[]): Promise<ReadonlySet<string>> {
    const automatic = links.filter(({ origin }) => origin !== "manual");
    const users = await this.options.directory.getUsersByRef(
      automatic.map(({ entityRef }) => entityRef),
    );
    return new Set(automatic.filter(({ entityRef }) => !users.has(entityRef)).map(identityKey));
  }
}
