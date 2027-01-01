// The Ralph factory's web contract (`@earendil-works/pi-roam/v1/web/mobrienv.ralph`): its session side view's token,
// so another page part can open a session's factory beside its transcript (`useSessionSide().open`).

import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { plugin } from "@earendil-works/pi-roam/v1/web";

/** The plugin's names on the page: its side entry's token. */
const ralphWeb = plugin("mobrienv.ralph");

/**
 * The Factory pane, a side entry of `SessionParts`: the loop state of the folder the session's conversation works in
 * (`~side/mobrienv.ralph.factory/<conversation>`), read-only. None is the conversation the view is bound to.
 */
export const FactorySidePane = ralphWeb.sidePart<ConversationKey | undefined>("factory");
