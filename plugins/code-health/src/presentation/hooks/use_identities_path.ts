import { useRouteRef } from "@backstage/core-plugin-api";
import { rootRouteRef } from "../../routes";

/**
 * Where the Identities tab is, for a text that sends its reader there to link
 * an account.
 *
 * The tab lives directly under the plugin root, and has no route ref of its
 * own. The trailing slash the root's path may or may not carry would otherwise
 * double up in the middle of this one.
 */
export const useIdentitiesPath = (): string => {
  const rootPath = useRouteRef(rootRouteRef);
  return `${rootPath().replace(/\/$/u, "")}/identities`;
};
