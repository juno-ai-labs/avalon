import * as z from "zod";
import {
  CompactRequestSchema,
  CreateSessionSchema,
  PostEventsSchema,
  PutParticipantSchema,
  ResponsesRequestSchema,
  UpdateSessionSchema,
  UsageSchema,
} from "./api";

/** The API's version, as the OpenAPI document reports it. Kept with the package's version. */
export const RALLY_API_VERSION = "2.0.0";

/**
 * The OpenAPI 3.1 document for the Rally API, built from the same schemas
 * the server parses with, so the two cannot drift. Responses are described
 * loosely where they are a superset of OpenAI's: a generated client reads
 * the fields it knows and keeps the rest.
 */
export function buildOpenApi(version: string): Record<string, unknown> {
  const schema = (value: z.ZodType) => z.toJSONSchema(value, { target: "draft-2020-12", unrepresentable: "any", io: "input" });
  const body = (name: string) => ({
    required: true,
    content: { "application/json": { schema: { $ref: `#/components/schemas/${name}` } } },
  });
  const json = (description: string, ref?: string) => ({
    description,
    content: { "application/json": { schema: ref ? { $ref: `#/components/schemas/${ref}` } : { type: "object" } } },
  });
  const errors = {
    "400": json("The request was refused; `error.param` names the field.", "Error"),
    "401": json("The API key is missing or not valid.", "Error"),
    "402": json("The account has no credit left (hosted platform).", "Error"),
    "404": json("No such resource for this account.", "Error"),
  };
  const sessionId = { name: "session_id", in: "path", required: true, schema: { type: "string" } };
  const participantId = { name: "participant_id", in: "path", required: true, schema: { type: "string" } };

  return {
    openapi: "3.1.0",
    info: {
      title: "Rally API",
      version,
      description: "A multi-person inference and agent API. The stateless shape is a superset of the Responses API; the stateful shape keeps sessions.",
      license: { name: "AGPL-3.0-only OR LicenseRef-Rally-Commercial" },
    },
    security: [{ bearer: [] }],
    paths: {
      "/v1/responses": {
        post: {
          operationId: "createResponse",
          summary: "Create a response for a conversation with participants. Streams with `stream: true`.",
          requestBody: body("ResponsesRequest"),
          responses: { "200": json("A Responses object, or a server-sent event stream."), ...errors },
        },
      },
      "/v1/responses/compact": {
        post: {
          operationId: "compactResponse",
          summary: "Shorten a transcript into one compaction item and its unanswered tail.",
          requestBody: body("CompactRequest"),
          responses: { "200": json("The compacted output."), ...errors },
        },
      },
      "/v1/sessions": {
        post: {
          operationId: "createSession",
          requestBody: body("CreateSession"),
          responses: { "200": json("The session."), ...errors },
        },
      },
      "/v1/sessions/{session_id}": {
        parameters: [sessionId],
        get: { operationId: "getSession", responses: { "200": json("The session."), ...errors } },
        post: { operationId: "updateSession", requestBody: body("UpdateSession"), responses: { "200": json("The session, with the events the update caused."), ...errors } },
        delete: { operationId: "deleteSession", responses: { "200": json("The deletion."), ...errors } },
      },
      "/v1/sessions/{session_id}/participants/{participant_id}": {
        parameters: [sessionId, participantId],
        put: { operationId: "putParticipant", requestBody: body("PutParticipant"), responses: { "200": json("The participant."), ...errors } },
        delete: { operationId: "removeParticipant", responses: { "200": json("The removal."), ...errors } },
      },
      "/v1/sessions/{session_id}/events": {
        parameters: [sessionId],
        post: {
          operationId: "postEvents",
          summary: "Post messages, tool results or a cancel. Streams the events this request causes with `Accept: text/event-stream`.",
          requestBody: body("PostEvents"),
          responses: { "200": json("The events, as a list or a server-sent event stream."), ...errors },
        },
        get: {
          operationId: "listEvents",
          parameters: [
            { name: "after", in: "query", schema: { type: "integer" } },
            { name: "limit", in: "query", description: "Events per page. Default 500; `has_more` says whether more follow.", schema: { type: "integer", default: 500 } },
          ],
          responses: { "200": json("Stored events after the given sequence."), ...errors },
        },
      },
    },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      schemas: {
        ResponsesRequest: schema(ResponsesRequestSchema),
        CompactRequest: schema(CompactRequestSchema),
        CreateSession: schema(CreateSessionSchema),
        UpdateSession: schema(UpdateSessionSchema),
        PutParticipant: schema(PutParticipantSchema),
        PostEvents: schema(PostEventsSchema),
        Usage: schema(UsageSchema),
        Error: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["type", "code", "message"],
              properties: {
                type: { type: "string" },
                code: { type: "string" },
                param: { type: ["string", "null"] },
                message: { type: "string" },
              },
            },
          },
        },
      },
    },
  };
}
