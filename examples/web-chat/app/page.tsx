"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { AGENT_NAME } from "@/lib/chat";

export default function Home() {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function start() {
    setStarting(true);
    setError(null);
    const response = await fetch("/api/rooms", { method: "POST" });
    const body = (await response.json()) as { roomId?: string; error?: string };
    if (body.roomId === undefined) {
      setError(body.error ?? "Could not start a room.");
      setStarting(false);
      return;
    }
    router.push(`/room/${body.roomId}`);
  }

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Rally chat</CardTitle>
          <CardDescription>
            A room for a few people and one agent, {AGENT_NAME}. {AGENT_NAME} answers when someone talks to it and stays
            out of the way when people talk to each other.
          </CardDescription>
        </CardHeader>
        {error !== null && <CardContent className="text-sm text-destructive">{error}</CardContent>}
        <CardFooter>
          <Button className="w-full" onClick={start} disabled={starting}>
            {starting ? "Starting…" : "Start a room"}
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
