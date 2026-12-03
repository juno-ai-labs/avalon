import { createContext, useContext } from 'react';

/**
 * Whether the conversation a transcript belongs to can be reached right now.
 *
 * A fact about the whole conversation that a single row needs: a turn still
 * in flight reads differently when the room it is going to cannot answer.
 * Hosts that do not provide it (a preview, a Sidekick run's read-only view)
 * read as reachable, so a row never claims a failure nobody observed.
 */
export interface ConversationConnection {
  /** The live connection dropped and an attempt to restore it has failed. */
  interrupted: boolean;
}

export const ConversationConnectionContext = createContext<ConversationConnection>({ interrupted: false });

export function useConversationConnection(): ConversationConnection {
  return useContext(ConversationConnectionContext);
}
