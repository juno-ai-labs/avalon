"use client";

import { Check, Link as LinkIcon, SendHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import type { ChatMessage, RoomUpdate } from "@/lib/chat";
import { AGENT_NAME } from "@/lib/chat";
import { cn } from "@/lib/utils";

interface Me {
  participantId: string;
  name: string;
}

/** How often each browser asks for what is new. */
const POLL_MS = 1000;

export function Room({ roomId }: { roomId: string }) {
  const storageKey = `rally-chat:${roomId}`;
  const [me, setMe] = useState<Me | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem(storageKey);
    if (saved !== null) setMe(JSON.parse(saved) as Me);
    setLoaded(true);
  }, [storageKey]);

  if (!loaded) return null;
  if (me === null) {
    return (
      <Join
        roomId={roomId}
        onJoined={(joined) => {
          localStorage.setItem(storageKey, JSON.stringify(joined));
          setMe(joined);
        }}
      />
    );
  }
  return <Chat roomId={roomId} me={me} />;
}

function Join({ roomId, onJoined }: { roomId: string; onJoined: (me: Me) => void }) {
  const [name, setName] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join(event: FormEvent) {
    event.preventDefault();
    setJoining(true);
    setError(null);
    const response = await fetch(`/api/rooms/${roomId}/participants`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const body = (await response.json()) as Partial<Me> & { error?: string };
    if (!response.ok || body.participantId === undefined || body.name === undefined) {
      setError(body.error ?? "Could not join.");
      setJoining(false);
      return;
    }
    onJoined({ participantId: body.participantId, name: body.name });
  }

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <form onSubmit={join}>
          <CardHeader>
            <CardTitle>Join the room</CardTitle>
            <CardDescription>Everyone here, and {AGENT_NAME}, sees the name you pick.</CardDescription>
          </CardHeader>
          <CardContent className="py-4">
            <Input
              autoFocus
              placeholder="Your name"
              aria-label="Your name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {error !== null && <p className="mt-2 text-sm text-destructive">{error}</p>}
          </CardContent>
          <CardFooter>
            <Button className="w-full" type="submit" disabled={joining || name.trim() === ""}>
              Join
            </Button>
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}

function Chat({ roomId, me }: { roomId: string; me: Me }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  // Every browser, the sender's included, learns about messages the same way:
  // by asking for what came after the last event it has.
  useEffect(() => {
    let after = 0;
    const stop = new AbortController();
    async function poll() {
      while (!stop.signal.aborted) {
        try {
          const response = await fetch(`/api/rooms/${roomId}/events?after=${after}`, { signal: stop.signal });
          if (response.ok) {
            const update = (await response.json()) as RoomUpdate;
            after = update.after;
            setBusy(update.busy);
            if (update.messages.length > 0) {
              setMessages((seen) => {
                const known = new Set(seen.map((message) => message.id));
                return [...seen, ...update.messages.filter((message) => !known.has(message.id))];
              });
            }
          }
        } catch {
          // A dropped connection: keep the cursor and ask again next time.
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }
    void poll();
    return () => stop.abort();
  }, [roomId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, busy]);

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const sent = draft;
    const text = sent.trim();
    if (text === "") return;
    setDraft("");
    setFailed(false);
    const ok = await fetch(`/api/rooms/${roomId}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ participantId: me.participantId, text }),
    }).then((response) => response.ok, () => false);
    if (!ok) {
      // Put the message back unless something new was typed meanwhile.
      setDraft((current) => (current === "" ? sent : current));
      setFailed(true);
    }
  }

  function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter also confirms an input method's candidate; that is not a send.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) void send(event);
  }

  async function copyInvite() {
    await navigator.clipboard.writeText(location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <main className="mx-auto flex h-svh max-w-2xl flex-col p-4">
      <Card className="flex min-h-0 flex-1 flex-col">
        <CardHeader className="border-b">
          <CardTitle>Room</CardTitle>
          <CardDescription>
            You are {me.name}. Say {AGENT_NAME}'s name, or ask a question, to bring it in.
          </CardDescription>
          <Button variant="outline" size="sm" onClick={copyInvite} className="col-start-2 row-span-2 row-start-1 self-start justify-self-end">
            {copied ? <Check /> : <LinkIcon />}
            {copied ? "Copied" : "Invite"}
          </Button>
        </CardHeader>
        <ScrollArea className="min-h-0 flex-1">
          <ol className="flex flex-col gap-4 p-4" aria-label="Messages">
            {messages.map((message) => (
              <Message key={message.id} message={message} mine={message.authorId === me.participantId} />
            ))}
            {busy && (
              <li className="text-sm text-muted-foreground" aria-live="polite">
                {AGENT_NAME} is answering…
              </li>
            )}
          </ol>
          <div ref={bottom} />
        </ScrollArea>
        <CardFooter className="flex-col items-stretch gap-2 border-t">
          {failed && (
            <p className="text-sm text-destructive" role="alert">
              The message was not sent. Try again.
            </p>
          )}
          <form onSubmit={send} className="flex w-full items-end gap-2">
            <Textarea
              rows={1}
              placeholder="Message the room"
              aria-label="Message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={sendOnEnter}
              className="min-h-9 resize-none"
            />
            <Button type="submit" size="icon" aria-label="Send" disabled={draft.trim() === ""}>
              <SendHorizontal />
            </Button>
          </form>
        </CardFooter>
      </Card>
    </main>
  );
}

function Message({ message, mine }: { message: ChatMessage; mine: boolean }) {
  const agent = message.authorId === null;
  return (
    <li className={cn("flex gap-3", mine && "flex-row-reverse")}>
      <Avatar>
        <AvatarFallback className={cn(agent && "bg-primary text-primary-foreground")}>
          {message.speaker.slice(0, 1).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <div className={cn("flex max-w-[80%] flex-col gap-1", mine && "items-end")}>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{mine ? "You" : message.speaker}</span>
          {message.toRoom && <Badge variant="secondary">to the room</Badge>}
        </div>
        <p
          className={cn(
            "rounded-lg px-3 py-2 text-sm whitespace-pre-wrap",
            mine ? "bg-primary text-primary-foreground" : "bg-muted",
          )}
        >
          {message.text}
        </p>
      </div>
    </li>
  );
}
