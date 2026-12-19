"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { getCtx, type Ctx } from "../../lib/services/ctx";
import * as contacts from "../../lib/services/contacts";
import * as tasks from "../../lib/services/tasks";
import * as undo from "../../lib/services/undo";
import * as files from "../../lib/services/files";
import * as team from "../../lib/services/team";
import * as messages from "../../lib/services/messages";
import * as invites from "../../lib/services/invites";
import { safeMessage } from "../../lib/safe-error";
import * as settings from "../../lib/services/settings";
import * as cadence from "../../lib/services/cadence";
import * as autoEmail from "../../lib/services/autoEmail";
import * as replies from "../../lib/services/replies";
import * as performance from "../../lib/services/performance";
import * as reviews from "../../lib/services/reviews";
import * as workflows from "../../lib/services/workflows";

// Thin wrappers: build ctx, call a service, refresh the pages.
export type ActionResult = { ok: true; message: string; id?: string; undo?: string } | { ok: false; error: string };

async function run(fn: (ctx: Ctx) => Promise<{ message: string; id?: string; undo?: string }>): Promise<ActionResult> {
  const ctx = await getCtx();
  try {
    const res = await fn(ctx);
    revalidatePath("/", "layout");
    return { ok: true, ...res };
  } catch (e) {
    if (e instanceof ZodError) return { ok: false, error: e.issues[0]?.message ?? "Check the form." };
    return { ok: false, error: safeMessage(e) };
  }
}

const formObj = (f: FormData) => Object.fromEntries([...f.entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]));

export async function createContactAction(f: FormData) {
  return run((ctx) => contacts.createContact(ctx, formObj(f)));
}
export async function updateContactAction(f: FormData) {
  return run((ctx) => contacts.updateContact(ctx, formObj(f)));
}
export async function moveStageAction(id: string, stageId: string) {
  return run((ctx) => contacts.moveStage(ctx, { id, stageId }));
}
export async function assignOwnerAction(id: string, ownerId: string) {
  return run((ctx) => contacts.assignOwner(ctx, { id, ownerId }));
}
export async function claimLeadAction(id: string) {
  return run((ctx) => contacts.claimContact(ctx, { id }));
}
export async function markRepliedAction(id: string) {
  return run((ctx) => contacts.markReplied(ctx, { id }));
}
export async function logActivityAction(f: FormData) {
  return run((ctx) => contacts.logActivity(ctx, formObj(f)));
}
export async function deleteContactAction(id: string) {
  return run((ctx) => contacts.deleteContact(ctx, { id }));
}
export async function completeTaskAction(id: string, url?: string) {
  return run((ctx) => tasks.completeTask(ctx, { id, url }));
}
export async function snoozeTaskAction(id: string) {
  return run((ctx) => tasks.snoozeTask(ctx, { id }));
}
export async function decideAction(id: string, choice: "recycle" | "dnc") {
  return run((ctx) => tasks.decide(ctx, { id, choice }));
}
export async function createReminderAction(f: FormData) {
  return run((ctx) => tasks.createReminder(ctx, formObj(f)));
}
export async function undoAction(token: string) {
  return run((ctx) => undo.applyUndo(ctx, token));
}
export async function uploadFileAction(f: FormData) {
  return run((ctx) => files.uploadFile(ctx, { contactId: f.get("contactId"), file: f.get("file") }));
}
export async function deleteFileAction(id: string) {
  return run((ctx) => files.deleteFile(ctx, { id }));
}
export async function updateTaskAction(f: FormData) {
  return run((ctx) => tasks.updateTask(ctx, formObj(f)));
}
export async function deleteTaskAction(id: string) {
  return run((ctx) => tasks.deleteTask(ctx, { id }));
}
export async function findDuplicatesAction(name: string, phone: string) {
  const ctx = await getCtx();
  try {
    return await contacts.findDuplicates(ctx, { name, phone });
  } catch {
    return [];
  }
}
export async function setTemporaryPasswordAction(f: FormData) {
  return run((ctx) => team.setTemporaryPassword(ctx, formObj(f)));
}
export async function saveMessageTemplateAction(f: FormData) {
  return run((ctx) => messages.saveMessageTemplate(ctx, formObj(f)));
}
export async function deleteMessageTemplateAction(id: string) {
  return run((ctx) => messages.deleteMessageTemplate(ctx, { id }));
}
export async function inviteMemberAction(f: FormData) {
  return run((ctx) => invites.inviteMember(ctx, formObj(f)));
}
export async function revokeInviteAction(id: string) {
  return run((ctx) => invites.revokeInvite(ctx, { id }));
}
export async function setVisibilityAction(f: FormData) {
  return run((ctx) => settings.setVisibility(ctx, formObj(f)));
}

export async function saveCadenceAction(input: { steps: { day: number; channel: string }[] }) {
  return run((ctx) => cadence.saveCadence(ctx, input));
}
export async function saveStageTimingAction(input: { stages: { id: string; checkinDays?: number; resurfaceDays?: number }[] }) {
  return run((ctx) => cadence.saveStageTiming(ctx, input));
}
export async function setWorkspaceAutoEmailAction(on: boolean) {
  return run((ctx) => autoEmail.setWorkspaceAutoEmail(ctx, { on }));
}
export async function setContactAutoEmailAction(id: string, on: boolean) {
  return run((ctx) => autoEmail.setContactAutoEmail(ctx, { id, on }));
}
export async function sendBusinessEmailAction(input: { id: string; subject: string; body: string }) {
  return run((ctx) => autoEmail.sendBusinessEmail(ctx, input));
}
export async function setAutoEmailForManyAction(ids: string[], on: boolean) {
  return run((ctx) => autoEmail.setAutoEmailForMany(ctx, { ids, on }));
}
export async function saveEmailFooterAction(f: FormData) {
  return run((ctx) => autoEmail.saveEmailFooter(ctx, formObj(f)));
}
export async function disconnectGoogleAction() {
  return run((ctx) => autoEmail.disconnectGoogle(ctx));
}
export async function checkRepliesNowAction() {
  return run((ctx) => replies.checkMyRepliesNow(ctx));
}

export async function setGoalsAction(input: { userId: string; goals: { metric: string; target: number }[] }) {
  return run((ctx) => performance.setGoals(ctx, input));
}

export async function startReviewAction(day: string) {
  return run((ctx) => reviews.startReview(ctx, { day }));
}
export async function saveReviewAction(input: { id: string; notes?: string; blockers?: string; memberNotes?: Record<string, string> }) {
  return run((ctx) => reviews.saveReview(ctx, input));
}
export async function addCommitmentAction(input: { reviewId: string; userId: string; text: string; dueDate: string }) {
  return run((ctx) => reviews.addCommitment(ctx, input));
}
export async function removeCommitmentAction(id: string) {
  return run((ctx) => reviews.removeCommitment(ctx, { id }));
}
export async function completeReviewAction(id: string) {
  return run((ctx) => reviews.completeReview(ctx, { id }));
}

export async function requestDemoAction(id: string) {
  return run((ctx) => workflows.requestDemo(ctx, { id }));
}
export async function cancelWorkflowAction(id: string) {
  return run((ctx) => workflows.cancelRun(ctx, { id }));
}
export async function saveWorkflowSettingsAction(input: { steps: { key: string; to: "owner" | "user"; userId: string | null; dueDays: number }[] }) {
  return run((ctx) => workflows.saveWorkflowSettings(ctx, input));
}
export async function setTaskBlockedAction(id: string, reason: string) {
  return run((ctx) => tasks.setTaskBlocked(ctx, { id, reason }));
}
export async function reassignTaskAction(id: string, ownerId: string) {
  return run((ctx) => tasks.reassignTask(ctx, { id, ownerId }));
}
export async function saveWorkflowAction(input: { name: string; definition: unknown }) {
  return run((ctx) => workflows.saveWorkflow(ctx, input));
}
export async function createBlankWorkflowAction() {
  return run((ctx) => workflows.createBlankWorkflow(ctx));
}
export async function addStarterStepsAction() {
  return run((ctx) => workflows.addStarterSteps(ctx));
}
