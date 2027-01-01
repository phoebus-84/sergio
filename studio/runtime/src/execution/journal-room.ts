// ---------------------------------------------------------------------------
// Which journals a unit's work is written in that are near their end (ADR-0142)
// ---------------------------------------------------------------------------
// A unit's own, and, in a film, that of the level it pays from: once either is
// full, its work stops. A person sets it aside before that. It costs a look at
// how long each is; only where one is near its end is anything read.
// ---------------------------------------------------------------------------

import { journalRoom } from "@studio/contracts/src/journal.mjs";
import { SELF, channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { ledgerDirOf } from "./budget.js";
import type { EpisodeRef, JournalRoom } from "./types.js";

/** As `EpisodeStatus` has them: nothing while none is near its end. */
export async function journalsNear(root: string, ref: EpisodeRef, dir: string): Promise<{ journals?: JournalRoom[] }> {
  const named = ({ channel, series, episode }: EpisodeRef): string => `${channel}/${series}/${episode}`;
  const above: [string, EpisodeRef][] = [];
  if ((ref.series !== SELF || ref.episode !== SELF) && projectKind(root, ref.channel) === "film") {
    if (ref.episode !== SELF) above.push([seriesPath(root, ref.channel, ref.series), { ...ref, episode: SELF }]);
    above.push([channelPath(root, ref.channel), { ...ref, series: SELF, episode: SELF }]);
  }
  const found = (await Promise.all([[dir, ref] as [string, EpisodeRef], ...above].map(async ([at, unit]) => ({ at, unit, room: await journalRoom(at) })))).filter(({ room }) => room !== null);
  if (found.length === 0) return {};
  // Of those above, the one it pays from alone: the others stop nothing of it. Where the budget cannot be read, that is said elsewhere.
  const ledger = found.some(({ at }) => at !== dir) ? await ledgerDirOf(root, ref).catch(() => null) : dir;
  const journals = found.filter(({ at }) => at === dir || at === ledger).map(({ unit, room }) => ({ unit: named(unit), ...room! }));
  return journals.length > 0 ? { journals } : {};
}
