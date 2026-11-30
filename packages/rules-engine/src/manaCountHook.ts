/*
  The compiler's board counts, lent to the mana-line reader (D1731).

  `fromCardData.ts` reads "Add X mana of any one color, where X is …" and knows a few counts of its
  own; `scripts.ts` knows every count the effect vocabulary reads. The two files sit on an import
  cycle, so neither can call the other at load time. This module imports nothing, so it is loaded
  before both: `scripts.ts` puts its reader here as it loads, and `fromCardData.ts` asks it when a
  card is read, long after. Without it a count `fromCardData.ts` does not read itself stays unread,
  which is the behaviour before D1731.
*/
import type { GameState, SeatIndex } from './types.js';

/** A count on a mana ability, as `AbilityDef.producesTimes` takes it. */
export type ManaCount = (state: GameState, source: string, controller: SeatIndex) => number;

export const manaCountHook: { reader: ((phrase: string, name: string) => ManaCount | null) | null } = { reader: null };
