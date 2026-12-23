"""The stateful shape: sessions, participants, and the events in a session's log."""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from typing import Any, Literal

from .._models import RallyModel
from .items import AddressingResult, Item, Tool

__all__ = [
    "AsyncEventPage",
    "Budget",
    "CredentialRejectedEvent",
    "EventError",
    "EventList",
    "EventPage",
    "ItemAddedEvent",
    "ItemDoneEvent",
    "MessageRequeuedEvent",
    "Participant",
    "ParticipantDeleted",
    "ParticipantJoinedEvent",
    "ParticipantLeftEvent",
    "ParticipantResult",
    "ParticipantUpdatedEvent",
    "PendingCall",
    "RequiresActionEvent",
    "Session",
    "SessionAgent",
    "SessionDeleted",
    "SessionErrorEvent",
    "SessionEvent",
    "SessionStatusEvent",
    "SessionUsage",
    "ToolResultRejectedEvent",
    "TurnCancelledEvent",
    "TurnCompletedEvent",
    "TurnCreatedEvent",
    "TurnFailedEvent",
    "TurnInterruptedEvent",
    "TurnOutputTextDeltaEvent",
    "TurnQueuedEvent",
    "TurnUsage",
    "UnknownSessionEvent",
]


class SessionAgent(RallyModel):
    """The agent's definition: its model, instructions, tools and addressing, plus any field passed to the model."""

    model: str
    instructions: str | None
    tools: list[Tool]
    addressing: dict[str, Any] | None


class Participant(RallyModel):
    """A person in a session. An MCP tool's token is never returned."""

    id: str
    object: str | None
    name: str
    instructions: str | None
    tools: list[Tool]
    metadata: dict[str, Any] | None


class Budget(RallyModel):
    """A spending limit, in the unit of ``usage.cost``, and how much of it is used."""

    limit: float
    used: float | None


class SessionUsage(RallyModel):
    """What the session has cost, in all and by the participant each turn acted for."""

    cost: float
    by_participant: dict[str, float]


class Session(RallyModel):
    id: str
    object: str
    status: str
    """``idle``, ``in_progress``, ``requires_action``, ``budget_reached`` or ``failed``."""
    agent: SessionAgent
    participants: list[Participant]
    budget: Budget | None
    usage: SessionUsage
    last_sequence: int
    metadata: dict[str, Any]
    created_at: int


class SessionDeleted(RallyModel):
    id: str
    object: str
    deleted: bool


class _Event(RallyModel):
    """Fields every session event has. A live event (an item starting, a text delta) is not stored and has no id."""

    id: str | None
    sequence: int | None
    turn_id: str | None
    created_at: int | None


class TurnUsage(RallyModel):
    cost: float
    input_tokens: int
    output_tokens: int
    participant: str | None


class EventError(RallyModel):
    code: str
    message: str


class PendingCall(RallyModel):
    call_id: str
    expires_at: int


class ItemDoneEvent(_Event):
    """An item finished and stored. A person's message carries how it was addressed."""

    type: Literal["session.item.done"]
    item: Item
    addressing: AddressingResult | None


class ItemAddedEvent(_Event):
    """An item started. Streamed only."""

    type: Literal["session.item.added"]
    item: Item


class TurnOutputTextDeltaEvent(_Event):
    """A piece of the agent's text. Streamed only."""

    type: Literal["session.turn.output_text.delta"]
    item_id: str
    delta: str


class TurnCreatedEvent(_Event):
    type: Literal["session.turn.created"]
    on_behalf_of: str | None
    message_id: str | None


class TurnQueuedEvent(_Event):
    type: Literal["session.turn.queued"]
    on_behalf_of: str | None
    message_id: str | None
    behind: str | None


class TurnCompletedEvent(_Event):
    type: Literal["session.turn.completed"]
    usage: TurnUsage | None
    incomplete_details: dict[str, Any] | None


class TurnFailedEvent(_Event):
    type: Literal["session.turn.failed"]
    usage: TurnUsage | None
    error: EventError | None


class TurnCancelledEvent(_Event):
    type: Literal["session.turn.cancelled"]
    usage: TurnUsage | None


class TurnInterruptedEvent(_Event):
    type: Literal["session.turn.interrupted"]
    usage: TurnUsage | None
    call_ids: list[str] | None


class SessionStatusEvent(_Event):
    """The session's status changed. ``requires_action`` has its own event."""

    type: Literal["session.idle", "session.in_progress", "session.budget_reached", "session.failed"]

    @property
    def status(self) -> str:
        return self.type.removeprefix("session.")


class RequiresActionEvent(_Event):
    """The turn handed function calls to the developer and waits for their results."""

    type: Literal["session.requires_action"]
    call_ids: list[PendingCall]


class ParticipantJoinedEvent(_Event):
    type: Literal["session.participant.joined"]
    participant: Participant


class ParticipantUpdatedEvent(_Event):
    type: Literal["session.participant.updated"]
    participant: Participant


class ParticipantLeftEvent(_Event):
    type: Literal["session.participant.left"]
    participant: Participant


class ToolResultRejectedEvent(_Event):
    type: Literal["session.tool_result.rejected"]
    call_id: str
    reason: str


class MessageRequeuedEvent(_Event):
    type: Literal["session.message.requeued"]
    message_id: str


class CredentialRejectedEvent(_Event):
    """An MCP server refused a participant's token."""

    type: Literal["session.credential.rejected"]
    participant_id: str | None
    server_label: str


class SessionErrorEvent(_Event):
    """A failure after the request was accepted, in the list a non-streamed post returns.

    A streamed post raises it as :class:`rally.RallyError` instead.
    """

    type: Literal["error"]
    error: EventError


class UnknownSessionEvent(_Event):
    """An event of a type this client does not know. Every field is kept."""

    type: str


SessionEvent = (
    ItemDoneEvent
    | ItemAddedEvent
    | TurnOutputTextDeltaEvent
    | TurnCreatedEvent
    | TurnQueuedEvent
    | TurnCompletedEvent
    | TurnFailedEvent
    | TurnCancelledEvent
    | TurnInterruptedEvent
    | SessionStatusEvent
    | RequiresActionEvent
    | ParticipantJoinedEvent
    | ParticipantUpdatedEvent
    | ParticipantLeftEvent
    | ToolResultRejectedEvent
    | MessageRequeuedEvent
    | CredentialRejectedEvent
    | SessionErrorEvent
    | UnknownSessionEvent
)
"""Any event in a session's log, or a non-streamed post's answer. Narrow it with ``isinstance``.

A streamed ``error`` event is raised as :class:`rally.RallyError` instead.
"""


class ParticipantResult(Participant):
    """A participant as added or replaced, with the events that recorded it."""

    events: list[SessionEvent]


class SessionUpdated(Session):
    """A session after an update, with the events the update stored.

    A raised budget can start a queued turn here: its events, and any error
    that stopped it, are only in this answer.
    """

    events: list[SessionEvent]


class ParticipantDeleted(RallyModel):
    id: str
    object: str
    deleted: bool
    events: list[SessionEvent]


class EventList(RallyModel):
    """Session events: what a post stored and ran, or a page of the log.

    ``last_sequence`` and ``has_more`` are set on a page from
    ``events.list``; pass ``last_sequence`` as ``after`` to read on.
    """

    object: str
    data: list[SessionEvent]
    last_sequence: int | None
    has_more: bool | None

    def __iter__(self) -> Iterator[SessionEvent]:
        return iter(self.data)

    def __len__(self) -> int:
        return len(self.data)


class EventPage(EventList):
    """One page of a session's log, from ``events.list``.

    Iterating the page gives its own events. :meth:`auto_paging_iter` gives
    every event from this page to the end of the log, fetching each further
    page as the loop reaches it::

        for event in client.sessions.events.list(session.id).auto_paging_iter():
            print(event.sequence, event.type)

    A page holds the call that fetches the next one, so it cannot be
    pickled. Pickle ``page.to_dict()`` or its events.
    """

    last_sequence: int
    has_more: bool
    _fetch: Callable[[int], EventPage]

    def next_page(self) -> EventPage:
        """The page after this one, with the same ``limit``.

        It is empty when ``has_more`` is false and nothing was stored since,
        so calling it again later reads what the session did in between.
        """
        return self._fetch(self.last_sequence)

    def auto_paging_iter(self) -> Iterator[SessionEvent]:
        """Every event from this page on, across pages, oldest first."""
        page = self
        while True:
            yield from page.data
            # An empty page has nothing to read on from: with limit=0 it would be asked for again forever.
            if not page.has_more or not page.data:
                return
            page = page.next_page()


class AsyncEventPage(EventList):
    """The async form of :class:`EventPage`: ``async for`` over :meth:`auto_paging_iter`."""

    last_sequence: int
    has_more: bool
    _fetch: Callable[[int], Awaitable[AsyncEventPage]]

    async def next_page(self) -> AsyncEventPage:
        """The page after this one, with the same ``limit``."""
        return await self._fetch(self.last_sequence)

    async def auto_paging_iter(self) -> AsyncIterator[SessionEvent]:
        """Every event from this page on, across pages, oldest first."""
        page = self
        while True:
            for event in page.data:
                yield event
            if not page.has_more or not page.data:
                return
            page = await page.next_page()
