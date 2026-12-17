/** What the browser and the route handlers agree on. Nothing here is Rally's wire shape. */

export interface ChatMessage {
  id: string;
  /** A participant id, or null for the agent. */
  authorId: string | null;
  speaker: string;
  text: string;
  /** Rally judged the message was for the people, so the agent did not answer it. */
  toRoom: boolean;
}

export interface RoomUpdate {
  messages: ChatMessage[];
  /** Pass back as `after` to read only what is new. */
  after: number;
  /** The agent is working on a turn. */
  busy: boolean;
}

export const AGENT_NAME = "Atlas";
