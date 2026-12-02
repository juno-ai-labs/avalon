import { BillingAdminMutationSchema, BillingCatalogMutationSchema, InspectOrgBillingSchema, InspectBillingCatalogSchema, BillingMutationResultSchema } from "@rally/contracts/billing-admin";
import { inspectOrgBilling } from "./services/billing-admin";
import { inspectBillingCatalog } from "./services/billing-catalog";
import { BillingCreditsSchema, OverageCreditSchema, TrialMonthsGrantSchema } from "@rally/contracts/billing";
import { readOverageCredits } from "./services/overage-credits";
import { grantOverageCredit, expireOverageCredit, grantTrialMonths } from "./services/billing-coordination";
import { readOrganizationSettings, updateOrganizationSettings } from "./services/organization-settings";
import { publishWorkspaceSync } from "./services/workspace-realtime-service";
import { readOrganizationUsage, setWorkspacePlan, publishOrganizationUsage } from "./services/usage-metering";
import { provisionUserPassword, revokeUserPassword } from "./services/password-login-service";
import { setUserShadowBan } from "./services/shadow-ban";
import { RegionSchema } from "@rally/contracts/regions";
import { asArtifactId, asSubstreamId, asWorkspaceId } from "@rally/contracts";
import {
  GrantEngineeringTrialMonthsInputSchema,
  InspectEngineeringCreditsInputSchema, GrantEngineeringCreditInputSchema, ExpireEngineeringCreditInputSchema,
  InspectEngineeringOrgSettingsInputSchema,
  UpdateEngineeringOrgSettingsInputSchema,
  EngineeringOrgSettingsResultSchema,
  InspectEngineeringUsageInputSchema,
  ChangeEngineeringPlanInputSchema,
  EngineeringUsageResultSchema,
  type EngineeringUsageResult,
  type EngineeringOrgSettingsResult,
  EngineeringPasswordUserInputSchema,
  EngineeringProvisionPasswordResultSchema,
  EngineeringRevokePasswordResultSchema,
  SetEngineeringUserShadowBanInputSchema,
  EngineeringUserShadowBanResultSchema,
  type EngineeringUserShadowBanResult,
  type EngineeringProvisionPasswordResult,
  type EngineeringRevokePasswordResult,
  ArtifactInspectionInputSchema,
  ArtifactSqlInspectionInputSchema,
  D1SqlInspectionInputSchema,
  SendEngineeringMessageInputSchema,
  SendEngineeringMessageResultSchema,
  ReadEngineeringConversationInputSchema,
  EngineeringTextResultSchema,
  type SendEngineeringMessageResult,
  ArchiveEngineeringSidekickInputSchema,
  ArchiveEngineeringSidekickResultSchema,
  type ArchiveEngineeringSidekickResult,
  AddEngineeringOrgMemberInputSchema,
  AddEngineeringOrgMemberResultSchema,
  type AddEngineeringOrgMemberResult,
  ArchiveEngineeringCanvasInputSchema,
  ArchiveEngineeringCanvasResultSchema,
  type ArchiveEngineeringCanvasResult,
  SetEngineeringSidekickPausedInputSchema,
  SetEngineeringSidekickPausedResultSchema,
  type SetEngineeringSidekickPausedResult,
  RetireEngineeringOrgInputSchema,
  RetireEngineeringOrgResultSchema,
  type RetireEngineeringOrgResult,
  type EngineeringTextResult,
  CreateEngineeringOrgInputSchema,
  CreateEngineeringOrgResultSchema,
  type CreateEngineeringOrgResult,
  EngineeringArtifactListLookupSchema,
  EngineeringOperatorSchema,
  EngineeringArtifactTargetLookupSchema,
  EngineeringD1SqlResultSchema,
  EngineeringSidekickListLookupSchema,
  EngineeringSqlLookupSchema,
  EngineeringConversationTargetLookupSchema,
  EngineeringWorkspaceTargetLookupSchema,
  EngineeringCanvasListLookupSchema,
  ListEngineeringWorkspacesInputSchema,
  ListEngineeringWorkspacesResultSchema,
  SearchEngineeringOrganizationsInputSchema,
  SearchEngineeringOrganizationsResultSchema,
  SearchEngineeringUsersInputSchema,
  SearchEngineeringUsersResultSchema,
  ConversationSqlInspectionInputSchema,
  ConversationInspectionInputSchema,
  WorkspaceInspectionInputSchema,
  WorkspaceSqlInspectionInputSchema,
  type EngineeringInspectionRpcBinding,
  type EngineeringArtifactListLookup,
  type EngineeringArtifactTargetLookup,
  type EngineeringD1SqlResult,
  type EngineeringSidekickListLookup,
  type EngineeringSqlLookup,
  type EngineeringConversationTargetLookup,
  type EngineeringWorkspaceTargetLookup,
  type EngineeringCanvasListLookup,
  type ListEngineeringWorkspacesResult,
  type SearchEngineeringOrganizationsResult,
  type SearchEngineeringUsersResult,
  type InspectionSqlValue,
} from "@rally/contracts/engineering-inspection";
import { zodDiagnosticCode } from "@rally/contracts/zod-diagnostics";
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import {
  artifactHostDOName,
  conversationObjectName,
  workspaceDOName,
} from "./durable-objects/names";
import { base64 } from "./durable-objects/internally-inspectable-durable-object";
import {
  resolveInspectionWorkspaceRoute,
  resolveInspectionWorkstreamRoute,
  searchInspectionOrganizations,
  searchInspectionUsers,
  type InspectionWorkspaceRoute,
  type InspectionWorkstreamRoute,
} from "./engineering-inspection-routes";
import type { Env } from "./env";
import {
  durableObjectStubForArtifact,
  durableObjectStubForWorkspace,
  workspacePlacementAffinity,
} from "./lib/durable-object-namespace";
import { parseRpcInput } from "./lib/rpc-contracts";
import { ApiError, asApiError } from "./lib/api-error";
import { WORKSTREAM_DO_SERVING_CONTRACT_VERSION } from "./services/workstream-authority";
import { createEngineeringOrg } from "./services/engineering-creation";
import { sendEngineeringMessage, readEngineeringConversation } from "./services/engineering-messages";
import { auditedEngineeringWrite } from "./services/engineering-audit";
import { archiveEngineeringSidekick, setEngineeringSidekickPaused } from "./services/engineering-sidekicks";
import { addEngineeringOrgMember } from "./services/engineering-members";
import { archiveEngineeringCanvas } from "./services/engineering-canvases";
import { retireWorkspaceForOperator } from "./services/workspace-retirement-service";

const WorkspaceInventoryRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  region: RegionSchema,
  placement_affinity: z.string(),
  authority_state: z.string().nullable(),
});

const CanvasDirectoryRowSchema = z.strictObject({
  canvas_id: z.string(),
  title: z.string(),
  visibility: z.string(),
  created_by_user_id: z.string(),
  created_at: z.number().int().nonnegative(),
  updated_at: z.number().int().nonnegative(),
});

const ArtifactRegistryRowSchema = z.strictObject({
  artifact_id: z.string(),
  workstream_id: z.string(),
  resource_id: z.string(),
  mode: z.string(),
  stateful: z.number().int().min(0).max(1),
  current_version: z.number().int().positive(),
  hostname_stub: z.string().nullable(),
  updated_at: z.number().int().nonnegative(),
});

const SidekickDirectoryRowSchema = z.strictObject({
  automation_id: z.string(),
  lifecycle: z.string(),
  scope: z.string(),
  owning_workstream_id: z.string().nullable(),
  title: z.string(),
  next_run_at: z.number().int().nullable(),
  projected_at: z.number().int().nonnegative(),
});

/** D1 returns a BLOB as an array of byte values; the result shape names it a blob. */
function d1InspectionValue(value: unknown): InspectionSqlValue {
  return Array.isArray(value)
    ? { type: "blob", base64: base64(Uint8Array.from(value as number[]).buffer) }
    : value as InspectionSqlValue;
}

async function workspaceStub(env: Env, workspaceId: string) {
  const brandedWorkspaceId = asWorkspaceId(workspaceId);
  return durableObjectStubForWorkspace(
    env,
    env.WORKSPACE_DOS,
    workspaceId,
    workspaceDOName(env.AVALON_REGION, brandedWorkspaceId),
  );
}

/**
 * A Canvas's or Sidekick's conversation, by the parent's id, in this
 * workspace. A route becomes active only after the parent's anchor and its
 * main conversation exist, and a child is reached only once its parent has
 * registered it, so this check cannot materialize an absent object.
 */
async function resolveInspectionConversationRoute(
  env: Env,
  input: { workspaceId: string; conversationId: string; substreamId?: string | undefined },
  expectedGeneration?: number,
): Promise<InspectionWorkstreamRoute | null> {
  const route = await resolveInspectionWorkstreamRoute(env, input.conversationId, expectedGeneration);
  if (!route || route.workspace_id !== input.workspaceId) return null;
  const substreamId = input.substreamId ?? "0";
  if (substreamId === "0") return route;
  const known = await inspectionSubstreamIds(env, route);
  return known.includes(substreamId) ? route : null;
}

/**
 * Every conversation a parent hosted by the Organization object has heard
 * from. A Canvas and a Sidekick both keep theirs in the hosted conversation
 * tables, keyed by the parent's id.
 */
async function inspectionSubstreamIds(env: Env, route: InspectionWorkstreamRoute): Promise<string[]> {
  const workspace = await workspaceStub(env, route.workspace_id);
  const hosted = await workspace.runInspectionSql({
    sql: `SELECT substream_id FROM sidekick_child_projections WHERE sidekick_id = ?
          UNION SELECT substream_id FROM sidekick_children WHERE sidekick_id = ?`,
    bindings: [route.workstream_id, route.workstream_id],
  });
  return hosted.rows.map((row) => String(row.substream_id));
}

/**
 * An artifact is fenced by its workspace: ArtifactHostDO's name carries no
 * workspace segment at all, so nothing about the name itself proves the caller
 * may reach it, and every artifact UUID in the account is a valid object name.
 *
 * `artifact_registry` lives in WorkspaceDO beside the resource authority rather
 * than in D1, and it is the only place that says which artifacts a workspace
 * has. An unregistered UUID is refused here rather than materializing an empty
 * supervisor.
 *
 * **Membership here does not imply the object, and knowingly so.**
 * `resource-bridge.ts` writes this registry row and only then calls
 * `pointArtifactAtVersion`, which is what initializes the supervisor —
 * deliberately last, so that serving never points at bytes a viewer cannot yet
 * read. Between those two calls, and permanently if the second never returns,
 * a registered artifact has no supervisor, and running SQL against it creates
 * an empty one.
 *
 * That window is left open rather than closed by reordering the publish path,
 * which would make the pointer commit before the row that describes it, or by a
 * readiness column, which is a WorkspaceDO migration and a product write for an
 * operator console's benefit. What an operator sees in the gap is a supervisor
 * with schema and no `artifact_state` row — which is the diagnosis of exactly
 * that half-finished publish, so the refusal it would take to hide it would
 * cost more than it saves. `docs/engineering-mcp.md` states the exception.
 */
async function resolveInspectionArtifactRoute(
  env: Env,
  input: { workspaceId: string; artifactId: string },
  expectedGeneration?: number,
): Promise<InspectionWorkspaceRoute | null> {
  const route = await resolveInspectionWorkspaceRoute(
    env,
    input.workspaceId,
    expectedGeneration,
  );
  if (!route) return null;
  const workspace = await workspaceStub(env, input.workspaceId);
  const registry = await workspace.runInspectionSql({
    sql: `SELECT artifact_id FROM artifact_registry
           WHERE artifact_id = ? AND workspace_id = ?`,
    bindings: [input.artifactId, input.workspaceId],
  });
  return registry.rows.length === 0 ? null : route;
}

/**
 * Private regional data-plane surface for the Access-protected engineering MCP.
 * Its intended callers are the private regional Service Bindings on the MCP
 * Worker; no product HTTP route exposes this entrypoint.
 */
export class EngineeringInspectionBridge extends WorkerEntrypoint<Env>
  implements EngineeringInspectionRpcBinding {

  async inspectOrgBilling(input: unknown) {
    return this.productOperation("inspectOrgBilling", async () => inspectOrgBilling(this.env, InspectOrgBillingSchema.parse(input)));
  }
  async administerOrgBilling(input: unknown, operator: unknown) {
    return this.productOperation("administerOrgBilling", async () => {
      const request = BillingAdminMutationSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "administer_billing", orgId: request.orgId, operationId: request.operationId,
      }, async () => BillingMutationResultSchema.parse(await this.env.BILLING_COORDINATORS.getByName(`${this.env.AVALON_REGION}:billing:${request.orgId}`).administer(request.orgId, request)),
      result => ({ resourceType: result.resourceType, resourceId: result.resourceId, status: result.status }));
    });
  }
  async inspectBillingCatalog(input: unknown) {
    return this.productOperation("inspectBillingCatalog", async () => {
      const request = InspectBillingCatalogSchema.parse(input);
      if (request.region !== this.env.AVALON_REGION) throw new Error("billing_region_mismatch");
      return inspectBillingCatalog(this.env);
    });
  }
  async administerBillingCatalog(input: unknown, operator: unknown) {
    return this.productOperation("administerBillingCatalog", async () => {
      const request = BillingCatalogMutationSchema.parse(input);
      if (request.region !== this.env.AVALON_REGION) throw new Error("billing_region_mismatch");
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "configure_billing", operationId: request.operationId,
      }, async () => BillingMutationResultSchema.parse(await this.env.BILLING_COORDINATORS.getByName(`${this.env.AVALON_REGION}:billing:catalog`).configure(request)),
      result => ({ resourceType: result.resourceType, resourceId: result.resourceId, revision: result.revision }));
    });
  }

  async sendMessage(input: unknown, operator: unknown): Promise<SendEngineeringMessageResult> {
    return this.productOperation("sendMessage", async () => {
      const request = SendEngineeringMessageInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "send_message", orgId: request.orgId, representedUserId: request.userId,
        operationId: request.operationId, conversationId: request.conversationId,
      }, async () => SendEngineeringMessageResultSchema.parse(await sendEngineeringMessage(this.env, request)),
      (result) => ({ turnId: result.receipt.turn.turnId, deliveryState: result.receipt.deliveryState }));
    });
  }

  async setSidekickPaused(input: unknown, operator: unknown): Promise<SetEngineeringSidekickPausedResult> {
    return this.productOperation("setSidekickPaused", async () => {
      const request = SetEngineeringSidekickPausedInputSchema.parse(input);
      // Pause and resume are idempotent, so there is no caller recovery key;
      // a fresh ID still pairs this call's attempt and result audit rows.
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: request.paused ? "pause_sidekick" : "resume_sidekick", orgId: request.orgId,
        representedUserId: request.userId, operationId: crypto.randomUUID(), sidekickId: request.sidekickId,
      }, async () => SetEngineeringSidekickPausedResultSchema.parse(await setEngineeringSidekickPaused(this.env, request)),
      (result) => ({ lifecycle: result.lifecycle }));
    });
  }

  async archiveSidekick(input: unknown, operator: unknown): Promise<ArchiveEngineeringSidekickResult> {
    return this.productOperation("archiveSidekick", async () => {
      const request = ArchiveEngineeringSidekickInputSchema.parse(input);
      // Archiving an archived Sidekick changes nothing, so as with pause there is no caller recovery key.
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "archive_sidekick", orgId: request.orgId,
        representedUserId: request.userId, operationId: crypto.randomUUID(), sidekickId: request.sidekickId,
      }, async () => ArchiveEngineeringSidekickResultSchema.parse(await archiveEngineeringSidekick(this.env, request)),
      (result) => ({ lifecycle: result.lifecycle }));
    });
  }

  async addOrgMember(input: unknown, operator: unknown): Promise<AddEngineeringOrgMemberResult> {
    return this.productOperation("addOrgMember", async () => {
      const request = AddEngineeringOrgMemberInputSchema.parse(input);
      // Adding someone already a member is refused rather than repeated, so
      // there is no caller recovery key; a fresh ID pairs the audit rows.
      const operationId = crypto.randomUUID();
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "add_org_member", orgId: request.orgId, representedUserId: request.adminUserId, operationId,
      }, async () => AddEngineeringOrgMemberResultSchema.parse(await addEngineeringOrgMember(this.env, request, operationId)),
      (result) => ({ memberUserId: result.member.userId, role: result.member.role, emailDelivery: result.emailDelivery }));
    });
  }

  async archiveCanvas(input: unknown, operator: unknown): Promise<ArchiveEngineeringCanvasResult> {
    return this.productOperation("archiveCanvas", async () => {
      const request = ArchiveEngineeringCanvasInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "archive_canvas", orgId: request.orgId,
        representedUserId: request.userId, operationId: crypto.randomUUID(), conversationId: request.canvasId,
      }, async () => ArchiveEngineeringCanvasResultSchema.parse(await archiveEngineeringCanvas(this.env, request)),
      () => ({}));
    });
  }

  async inspectOrganizationSettings(input: unknown): Promise<EngineeringOrgSettingsResult> {
    return this.productOperation("inspectOrganizationSettings", async () => {
      const { orgId } = InspectEngineeringOrgSettingsInputSchema.parse(input);
      return EngineeringOrgSettingsResultSchema.parse(await readOrganizationSettings(this.env, orgId));
    });
  }

  async updateOrganizationSettings(input: unknown, operator: unknown): Promise<EngineeringOrgSettingsResult> {
    return this.productOperation("updateOrganizationSettings", async () => {
      const request = UpdateEngineeringOrgSettingsInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "update_org_settings", orgId: request.orgId, operationId: crypto.randomUUID(),
      }, async () => {
        const result = await updateOrganizationSettings(this.env, request.orgId, request.modelSelectorVisible);
        // Publish even on an idempotent retry, repairing a previous uncertain publication.
        await publishWorkspaceSync(this.env, request.orgId, ["workspace_profile"]);
        return EngineeringOrgSettingsResultSchema.parse(result);
      }, () => ({ modelSelectorVisible: request.modelSelectorVisible }));
    });
  }

  async grantTrialMonths(input: unknown, operator: unknown) {
    return this.productOperation("grantTrialMonths", async () => {
      const { orgId, ...request } = GrantEngineeringTrialMonthsInputSchema.parse(input);
      const trusted = EngineeringOperatorSchema.parse(operator);
      if (!(await this.resolveWorkspace({ workspaceId: orgId })).found) throw new Error("engineering_organization_not_found");
      return auditedEngineeringWrite(this.env, trusted, {
        action: "grant_trial_months", orgId, operationId: request.operationId,
      }, async () => TrialMonthsGrantSchema.parse(await grantTrialMonths(this.env, orgId, request)),
      (result) => ({ subscriptionId: result.subscriptionId, months: result.months, trialEndsAt: result.trialEndsAt }));
    });
  }

  async inspectOverageCredits(input: unknown) {
    return this.productOperation("inspectOverageCredits", async () => {
      const { orgId, operationId } = InspectEngineeringCreditsInputSchema.parse(input);
      if (!(await this.resolveWorkspace({ workspaceId: orgId })).found) throw new Error("engineering_organization_not_found");
      return BillingCreditsSchema.parse(await readOverageCredits(this.env, orgId, operationId));
    });
  }

  async grantOverageCredit(input: unknown, operator: unknown) {
    return this.productOperation("grantOverageCredit", async () => {
      const { orgId, ...request } = GrantEngineeringCreditInputSchema.parse(input);
      const trusted = EngineeringOperatorSchema.parse(operator);
      if (!(await this.resolveWorkspace({ workspaceId: orgId })).found) throw new Error("engineering_organization_not_found");
      return auditedEngineeringWrite(this.env, trusted, {
        action: "grant_overage_credit", orgId, operationId: request.operationId,
      }, async () => OverageCreditSchema.parse(await grantOverageCredit(this.env, orgId, request)),
      (result) => ({ grantId: result.id, amountCents: result.amountCents, expiresAt: result.expiresAt }));
    });
  }

  async expireOverageCredit(input: unknown, operator: unknown) {
    return this.productOperation("expireOverageCredit", async () => {
      const request = ExpireEngineeringCreditInputSchema.parse(input);
      const trusted = EngineeringOperatorSchema.parse(operator);
      if (!(await this.resolveWorkspace({ workspaceId: request.orgId })).found) throw new Error("engineering_organization_not_found");
      return auditedEngineeringWrite(this.env, trusted, {
        action: "expire_overage_credit", orgId: request.orgId, operationId: `expire:${request.grantId}`,
      }, async () => OverageCreditSchema.parse(await expireOverageCredit(this.env, request.orgId, request.grantId)),
      (result) => ({ grantId: result.id, expiresAt: result.expiresAt }));
    });
  }

  async inspectOrganizationUsage(input: unknown): Promise<EngineeringUsageResult> {
    return this.productOperation("inspectOrganizationUsage", async () => {
      const { orgId } = InspectEngineeringUsageInputSchema.parse(input);
      const target = await this.resolveWorkspace({ workspaceId: orgId });
      if (!target.found) throw new Error("engineering_organization_not_found");
      const usage = await readOrganizationUsage(this.env, orgId, Date.now());
      if (!usage) throw new Error("engineering_organization_not_found");
      return EngineeringUsageResultSchema.parse({ region: this.env.AVALON_REGION, orgId, usage });
    });
  }

  async changeOrganizationPlan(input: unknown, operator: unknown): Promise<EngineeringUsageResult> {
    return this.productOperation("changeOrganizationPlan", async () => {
      const request = ChangeEngineeringPlanInputSchema.parse(input);
      const trusted = EngineeringOperatorSchema.parse(operator);
      const target = await this.resolveWorkspace({ workspaceId: request.orgId });
      if (!target.found) throw new Error("engineering_organization_not_found");
      return auditedEngineeringWrite(this.env, trusted, {
        action: "change_usage_plan", orgId: request.orgId, operationId: crypto.randomUUID(),
      }, async () => {
        if (!await setWorkspacePlan(this.env, request.orgId, request.plan, Date.now(), true)) throw new Error("engineering_organization_not_found");
        this.ctx.waitUntil(publishOrganizationUsage(this.env, request.orgId));
        const usage = await readOrganizationUsage(this.env, request.orgId, Date.now());
        if (!usage) throw new Error("engineering_organization_not_found");
        return EngineeringUsageResultSchema.parse({ region: this.env.AVALON_REGION, orgId: request.orgId, usage });
      }, () => ({ plan: request.plan }));
    });
  }

  async retireOrg(input: unknown, operator: unknown): Promise<RetireEngineeringOrgResult> {
    return this.productOperation("retireOrg", async () => {
      const request = RetireEngineeringOrgInputSchema.parse(input);
      const trusted = EngineeringOperatorSchema.parse(operator);
      // Ace's own door, so the D1 fence and the graph walk are the same; no
      // user is represented, since an operator closes it.
      // A pass is resumable rather than idempotent: a fresh ID pairs this
      // call's audit rows, and the walk resumes from what it recorded.
      return auditedEngineeringWrite(this.env, trusted, {
        action: "retire_org", orgId: request.orgId, operationId: crypto.randomUUID(),
      }, async () => RetireEngineeringOrgResultSchema.parse({
        region: this.env.AVALON_REGION,
        workspaceId: request.orgId,
        ...await retireWorkspaceForOperator(this.env, request.orgId, { operatorId: trusted.subject }),
      }), (result) => ({ complete: result.complete, remaining: result.remaining }));
    });
  }

  async readConversation(input: unknown): Promise<EngineeringTextResult> {
    return this.productOperation("readConversation", async () => EngineeringTextResultSchema.parse(
      await readEngineeringConversation(this.env, ReadEngineeringConversationInputSchema.parse(input)),
    ));
  }
  private async productOperation<T>(name: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      // RPC strips ZodError issues and ApiError properties. Preserve the reason
      // as a diagnostic code, without putting names, prompts or emails in logs.
      // Every bridge method runs inside this, reads included: a list whose
      // row schema rejected a stored row reached the MCP as a bare Error and
      // was logged `tool_failed`, with the field it rejected lost.
      // The label is snake_case because the MCP reads a message as a code only
      // when `isDiagnosticCode` admits it, and that wants `[a-z][a-z0-9_]*`:
      // `listCanvases_invalid:…` crossed the hop and was still `tool_failed`.
      const schemaCode = zodDiagnosticCode(error, name.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`));
      if (schemaCode) throw new Error(schemaCode, { cause: error });
      // An object's ApiError arrives as a plain Error after its RPC hop.
      const api = asApiError(error);
      if (api) throw new Error(`engineering_operation_failed:${api.code}`, { cause: error });
      throw error;
    }
  }

  async provisionUserPassword(input: unknown, operator: unknown): Promise<EngineeringProvisionPasswordResult> {
    return this.productOperation("provisionUserPassword", async () => {
      const request = EngineeringPasswordUserInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "provision_user_password", representedUserId: request.userId, operationId: crypto.randomUUID(),
      }, async () => EngineeringProvisionPasswordResultSchema.parse(await provisionUserPassword(this.env, request.userId)),
      () => ({ passwordEnabled: true }));
    });
  }

  async revokeUserPassword(input: unknown, operator: unknown): Promise<EngineeringRevokePasswordResult> {
    return this.productOperation("revokeUserPassword", async () => {
      const request = EngineeringPasswordUserInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "revoke_user_password", representedUserId: request.userId, operationId: crypto.randomUUID(),
      }, async () => EngineeringRevokePasswordResultSchema.parse(await revokeUserPassword(this.env, request.userId)),
      () => ({ passwordEnabled: false }));
    });
  }

  async setUserShadowBan(input: unknown, operator: unknown): Promise<EngineeringUserShadowBanResult> {
    return this.productOperation("setUserShadowBan", async () => {
      const request = SetEngineeringUserShadowBanInputSchema.parse(input);
      if (request.region !== this.env.AVALON_REGION) throw new ApiError(409, "region_mismatch", "The user must be named in the region that holds their row");
      // Setting and lifting are both idempotent, so there is no caller recovery key; a fresh ID pairs the audit rows.
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "set_user_shadow_ban", representedUserId: request.userId, operationId: crypto.randomUUID(),
      }, async () => EngineeringUserShadowBanResultSchema.parse({
        region: this.env.AVALON_REGION, ...await setUserShadowBan(this.env, request),
      }), (result) => ({ shadowBannedAt: result.shadowBannedAt, reason: request.reason }));
    });
  }

  async createOrg(input: unknown, operator: unknown): Promise<CreateEngineeringOrgResult> {
    return this.productOperation("createOrg", async () => {
      const request = CreateEngineeringOrgInputSchema.parse(input);
      return auditedEngineeringWrite(this.env, EngineeringOperatorSchema.parse(operator), {
        action: "create_org", orgId: request.operationId, representedUserId: request.creatorUserId,
        operationId: request.operationId,
      }, async () => CreateEngineeringOrgResultSchema.parse(await createEngineeringOrg(this.env, request)),
      (result) => ({ orgId: result.orgId }));
    });
  }

  async listWorkspaces(input: Record<string, never>): Promise<ListEngineeringWorkspacesResult> {
    return this.productOperation("listWorkspaces", async () => {
      parseRpcInput(ListEngineeringWorkspacesInputSchema, input, "listWorkspaces");
      const result = await this.env.DB.prepare(
        `SELECT workspace.id, workspace.name, workspace.slug, workspace.region,
                workspace.placement_affinity,
                CASE
                  WHEN control.phase = 'durable_object_open'
                   AND control.serving_contract_version >= control.required_serving_contract_version
                   AND control.required_serving_contract_version <= ?
                  THEN 'active'
                  ELSE NULL
                END AS authority_state
           FROM workspaces workspace
           LEFT JOIN workstream_authority_control control
             ON control.id = 1
          WHERE workspace.region = ?
          ORDER BY workspace.name COLLATE NOCASE, workspace.id`,
      ).bind(WORKSTREAM_DO_SERVING_CONTRACT_VERSION, this.env.AVALON_REGION).all<unknown>();
      const rows = z.array(WorkspaceInventoryRowSchema).parse(result.results ?? []);
      return ListEngineeringWorkspacesResultSchema.parse({
        region: this.env.AVALON_REGION,
        items: rows.map((row) => ({
          workspaceId: row.id,
          name: row.name,
          slug: row.slug,
          region: row.region,
          placementAffinity: row.placement_affinity,
          authorityState: row.authority_state,
        })),
      });
    });
  }

  async searchOrganizations(input: unknown): Promise<SearchEngineeringOrganizationsResult> {
    return this.productOperation("searchOrganizations", async () =>
      this.searchOrganizationsUnchecked(parseRpcInput(SearchEngineeringOrganizationsInputSchema, input, "searchOrganizations")));
  }

  private async searchOrganizationsUnchecked(
    filter: z.infer<typeof SearchEngineeringOrganizationsInputSchema>,
  ): Promise<SearchEngineeringOrganizationsResult> {
    const rows = await searchInspectionOrganizations(this.env, filter);
    return SearchEngineeringOrganizationsResultSchema.parse({
      region: this.env.AVALON_REGION,
      items: rows.map((row) => ({
        workspaceId: row.id,
        name: row.name,
        slug: row.slug,
        region: row.region,
        plan: row.plan,
        createdAt: row.created_at,
        abandonedAt: row.abandoned_at,
        memberCount: row.member_count,
        lastSeenAt: row.last_seen_at,
      })),
    });
  }

  async searchUsers(input: unknown): Promise<SearchEngineeringUsersResult> {
    return this.productOperation("searchUsers", async () =>
      this.searchUsersUnchecked(parseRpcInput(SearchEngineeringUsersInputSchema, input, "searchUsers")));
  }

  private async searchUsersUnchecked(
    filter: z.infer<typeof SearchEngineeringUsersInputSchema>,
  ): Promise<SearchEngineeringUsersResult> {
    const rows = await searchInspectionUsers(this.env, filter);
    return SearchEngineeringUsersResultSchema.parse({
      region: this.env.AVALON_REGION,
      items: rows.map((row) => ({
        userId: row.id,
        name: row.name,
        email: row.email,
        region: this.env.AVALON_REGION,
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        ...(row.shadow_banned_at ? { shadowBannedAt: row.shadow_banned_at } : {}),
        organizations: row.memberships.map((membership) => ({
          workspaceId: membership.workspace_id,
          name: membership.name,
          slug: membership.slug,
          role: membership.role,
          accessClass: membership.access_class,
          status: membership.status,
          lastSeenAt: membership.last_seen_at,
        })),
      })),
    });
  }

  async listCanvases(input: unknown): Promise<EngineeringCanvasListLookup> {
    return this.productOperation("listCanvases", async () => {
      const request = parseRpcInput(WorkspaceInspectionInputSchema, input, "listCanvases");
      if (!await resolveInspectionWorkspaceRoute(this.env, request.workspaceId)) {
        return { found: false };
      }
      const workspace = await workspaceStub(this.env, request.workspaceId);
      const result = await workspace.runInspectionSql({
        sql: `SELECT canvas_id, title, visibility, created_by_user_id, created_at, updated_at
                FROM canvas_directory
               WHERE workspace_id = ?
               ORDER BY updated_at DESC, canvas_id`,
        bindings: [request.workspaceId],
      });
      return EngineeringCanvasListLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          items: z.array(CanvasDirectoryRowSchema).parse(result.rows).map((row) => ({
            workspaceId: request.workspaceId,
            canvasId: row.canvas_id,
            region: this.env.AVALON_REGION,
            title: row.title,
            visibility: row.visibility,
            createdByUserId: row.created_by_user_id,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          })),
        },
      });
    });
  }

  async listSidekicks(input: unknown): Promise<EngineeringSidekickListLookup> {
    return this.productOperation("listSidekicks", async () => {
      const request = parseRpcInput(WorkspaceInspectionInputSchema, input, "listSidekicks");
      if (!await resolveInspectionWorkspaceRoute(this.env, request.workspaceId)) {
        return { found: false };
      }
      const workspace = await workspaceStub(this.env, request.workspaceId);
      // Every lifecycle, deleted included: the object outlives the product row,
      // and a deleted Sidekick is a common inspection target.
      const result = await workspace.runInspectionSql({
        sql: `SELECT automation_id, lifecycle, scope, owning_workstream_id, title,
                     next_run_at, projected_at
                FROM automation_directory
               WHERE workspace_id = ?
               ORDER BY title COLLATE NOCASE, automation_id`,
        bindings: [request.workspaceId],
      });
      return EngineeringSidekickListLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          items: z.array(SidekickDirectoryRowSchema).parse(result.rows).map((row) => ({
            workspaceId: request.workspaceId,
            sidekickId: row.automation_id,
            region: this.env.AVALON_REGION,
            lifecycle: row.lifecycle,
            scope: row.scope,
            owningWorkstreamId: row.owning_workstream_id,
            title: row.title,
            nextRunAt: row.next_run_at,
            projectedAt: row.projected_at,
          })),
        },
      });
    });
  }

  async listArtifacts(input: unknown): Promise<EngineeringArtifactListLookup> {
    return this.productOperation("listArtifacts", async () => {
      const request = parseRpcInput(WorkspaceInspectionInputSchema, input, "listArtifacts");
      if (!await resolveInspectionWorkspaceRoute(this.env, request.workspaceId)) {
        return { found: false };
      }
      const workspace = await workspaceStub(this.env, request.workspaceId);
      const result = await workspace.runInspectionSql({
        sql: `SELECT artifact_id, workstream_id, resource_id, mode, stateful,
                     current_version, hostname_stub, updated_at
                FROM artifact_registry
               WHERE workspace_id = ?
               ORDER BY updated_at DESC, artifact_id`,
        bindings: [request.workspaceId],
      });
      return EngineeringArtifactListLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          items: z.array(ArtifactRegistryRowSchema).parse(result.rows).map((row) => ({
            workspaceId: request.workspaceId,
            artifactId: row.artifact_id,
            region: this.env.AVALON_REGION,
            workstreamId: row.workstream_id,
            resourceId: row.resource_id,
            mode: row.mode,
            stateful: row.stateful === 1,
            currentVersion: row.current_version,
            hostnameStub: row.hostname_stub,
            updatedAt: row.updated_at,
          })),
        },
      });
    });
  }

  async resolveWorkspace(input: unknown): Promise<EngineeringWorkspaceTargetLookup> {
    return this.productOperation("resolveWorkspace", async () => {
      const request = parseRpcInput(WorkspaceInspectionInputSchema, input, "resolveWorkspace");
      const route = await resolveInspectionWorkspaceRoute(this.env, request.workspaceId);
      if (!route) return { found: false };
      return EngineeringWorkspaceTargetLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          authorityGeneration: route.authority_generation,
        },
      });
    });
  }

  async resolveConversation(input: unknown): Promise<EngineeringConversationTargetLookup> {
    return this.productOperation("resolveConversation", async () => {
      const request = parseRpcInput(ConversationInspectionInputSchema, input, "resolveConversation");
      const route = await resolveInspectionConversationRoute(this.env, request);
      if (!route) return { found: false };
      return EngineeringConversationTargetLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          conversationId: request.conversationId,
          authorityGeneration: route.authority_generation,
        },
      });
    });
  }

  async resolveArtifact(input: unknown): Promise<EngineeringArtifactTargetLookup> {
    return this.productOperation("resolveArtifact", async () => {
      const request = parseRpcInput(ArtifactInspectionInputSchema, input, "resolveArtifact");
      const route = await resolveInspectionArtifactRoute(this.env, request);
      if (!route) return { found: false };
      return EngineeringArtifactTargetLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          artifactId: request.artifactId,
          authorityGeneration: route.authority_generation,
        },
      });
    });
  }

  async runWorkspaceSql(input: unknown): Promise<EngineeringSqlLookup> {
    return this.productOperation("runWorkspaceSql", async () => {
      const request = parseRpcInput(WorkspaceSqlInspectionInputSchema, input, "runWorkspaceSql");
      if (!await resolveInspectionWorkspaceRoute(
        this.env,
        request.workspaceId,
        request.authorityGeneration,
      )) return { found: false };
      const workspace = await workspaceStub(this.env, request.workspaceId);
      return EngineeringSqlLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          workstreamId: null,
          substreamId: null,
          result: await workspace.runInspectionSql(request.query),
        },
      });
    });
  }

  /** A Canvas's or Sidekick's main conversation object, named by the parent's id. */
  async runConversationSql(input: unknown): Promise<EngineeringSqlLookup> {
    return this.productOperation("runConversationSql", async () => {
      const request = parseRpcInput(ConversationSqlInspectionInputSchema, input, "runConversationSql");
      const route = await resolveInspectionConversationRoute(this.env, request, request.authorityGeneration);
      if (!route) return { found: false };
      const conversation = await durableObjectStubForWorkspace(
        this.env,
        this.env.SUBSTREAM_AGENTS,
        request.workspaceId,
        conversationObjectName(this.env.AVALON_REGION, request.workspaceId, request.conversationId,
          asSubstreamId(request.substreamId ?? "0")),
      );
      return EngineeringSqlLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          // The storage names of a conversation's address: its parent's id and Main.
          workstreamId: request.conversationId,
          substreamId: request.substreamId ?? "0",
          result: await conversation.runInspectionSql(request.query),
        },
      });
    });
  }

  async runArtifactSql(input: unknown): Promise<EngineeringSqlLookup> {
    return this.productOperation("runArtifactSql", async () => {
      const request = parseRpcInput(ArtifactSqlInspectionInputSchema, input, "runArtifactSql");
      if (!await resolveInspectionArtifactRoute(
        this.env,
        request,
        request.authorityGeneration,
      )) return { found: false };
      // The workspace's own affinity, the way the publish path passes it. The
      // platform honours a location hint only on an object's first lookup and a
      // registered artifact has had one, so this changes nothing here — but
      // passing the fallback would be a lie about where the object belongs.
      const artifact = durableObjectStubForArtifact(
        this.env,
        this.env.ARTIFACT_HOSTS,
        artifactHostDOName(this.env.AVALON_REGION, asArtifactId(request.artifactId)),
        await workspacePlacementAffinity(this.env, request.workspaceId),
      );
      return EngineeringSqlLookupSchema.parse({
        found: true,
        value: {
          region: this.env.AVALON_REGION,
          workspaceId: request.workspaceId,
          workstreamId: null,
          substreamId: null,
          artifactId: request.artifactId,
          result: await artifact.runInspectionSql(request.query),
        },
      });
    });
  }

  /**
   * Arbitrary SQL against one of this region's D1 databases. D1 has no
   * authority generation to fence on: the binding is the database. Given
   * several statements, D1 runs them all and answers with the last one's.
   */
  async runD1Sql(input: unknown): Promise<EngineeringD1SqlResult> {
    const request = parseRpcInput(D1SqlInspectionInputSchema, input, "runD1Sql");
    const result = await this.env[request.database]
      .prepare(request.query.sql)
      .bind(...request.query.bindings)
      .all<Record<string, unknown>>();
    const rows = result.results.map((row) => Object.fromEntries(
      Object.entries(row).map(([column, value]) => [column, d1InspectionValue(value)]),
    ));
    return EngineeringD1SqlResultSchema.parse({
      region: this.env.AVALON_REGION,
      database: request.database,
      result: {
        columns: Object.keys(rows[0] ?? {}),
        rows,
        rowsRead: result.meta.rows_read,
        rowsWritten: result.meta.rows_written,
      },
    });
  }
}
