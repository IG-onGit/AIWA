import { z } from 'zod';
import { AgentFrontmatterSchema } from '../schema/agent';
import { GeneratedAgentSchema } from '../chat/AgentGenerator';
import { ProfilePatchSchema, RECORD_KINDS } from '../schema/profile';
import { WorkflowSchema } from '../schema/workflow';
import type { Method } from '../shared/protocol';

const id = z.string().min(1).max(200);
const chatId = z.string().min(1).max(200);
const kind = z.enum(RECORD_KINDS);
const effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);

/** Runtime validation of every webview → host request. Methods with no params accept anything and ignore it. */
export const paramSchemas: Partial<Record<Method, z.ZodTypeAny>> = {
  'settings.set': z
    .object({
      claudePath: z.string().optional(),
      autoOpenPanel: z.boolean().optional(),
      maxConcurrency: z.number().int().min(1).max(32).optional(),
      defaultModel: z.string().optional(),
      defaultEffort: effort.optional(),
      sandbox: z.enum(['auto', 'required', 'off']).optional(),
      agentTimeoutMinutes: z.number().min(1).optional(),
      loadUserClaudeConfig: z.boolean().optional(),
      maxAttachmentMB: z.number().min(1).optional(),
    })
    .strict(),
  'data.browse': z.object({ current: z.string().max(4000).optional() }),
  'data.set': z.object({ path: z.string().min(1).max(4000) }),
  'agents.get': z.object({ id }),
  'agents.delete': z.object({ id }),
  'agents.duplicate': z.object({ id }),
  'agents.generate': z.object({ description: z.string().min(1).max(8000), current: GeneratedAgentSchema.optional() }),
  'agents.openFile': z.object({ id }),
  'agents.save': z.object({ id: id.nullable(), frontmatter: AgentFrontmatterSchema, body: z.string(), rename: z.boolean().optional() }),
  'workflows.get': z.object({ id }),
  'workflows.duplicate': z.object({ id }),
  'workflows.delete': z.object({ id }),
  'workflows.openFile': z.object({ id }),
  'workflows.rename': z.object({ id, name: z.string().min(1) }),
  'workflows.save': z.object({ workflow: WorkflowSchema }),
  'workflows.generate': z.object({ description: z.string().min(1).max(8000), current: WorkflowSchema.optional() }),
  'workflows.validate': z.object({ workflow: WorkflowSchema }),
  'profile.save': ProfilePatchSchema,
  'profile.deleteFile': z.object({ name: z.string().min(1).max(500) }),
  'profile.records': z.object({ kind }),
  // `data` is checked against the schema of its kind when it is saved.
  'profile.saveRecord': z.object({ kind, id: id.nullable(), data: z.record(z.unknown()) }),
  'profile.deleteRecord': z.object({ kind, id }),
  'profile.browseFolder': z.object({ current: z.string().max(4000).optional() }),
  'chats.create': z.object({ workflowId: id.optional() }).optional(),
  'chats.get': z.object({ id: chatId }),
  'chats.delete': z.object({ id: chatId }),
  'chats.rename': z.object({ id: chatId, title: z.string() }),
  'chats.send': z.object({
    chatId,
    mode: z.enum(['run', 'agent', 'chat']),
    workflowId: id.optional(),
    agentId: id.optional(),
    recap: z.boolean().optional(),
    profile: z.boolean().optional(),
    text: z.string().min(1),
  }),
  'chats.detach': z.object({ chatId, name: z.string().min(1).max(500) }),
  'chats.attach': z.object({ chatId, paths: z.array(z.string()).optional() }),
  'chats.setFree': z.object({
    chatId,
    model: z.string().min(1),
    effort,
    permissionMode: z.enum(['manual', 'acceptEdits', 'plan', 'auto']).optional(),
  }),
  'chats.answer': z.object({
    chatId,
    id: z.string().min(1).max(200),
    answer: z.object({
      allow: z.boolean(),
      answers: z.record(z.string()).optional(),
      remember: z.boolean().optional(),
      message: z.string().max(4000).optional(),
    }),
  }),
  'chats.stopFree': z.object({ chatId }),
  'runs.cancel': z.object({ chatId, runId: id }),
  'runs.resume': z.object({ chatId, runId: id }),
  'runs.decide': z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('approve'), chatId, runId: id, nodeId: id }),
    z.object({ kind: z.literal('reject'), chatId, runId: id, nodeId: id, feedback: z.string() }),
  ]),
  'runs.rerun': z.object({ chatId, runId: id, nodeId: id, instructions: z.string().optional() }),
  'runs.openFolder': z.object({ chatId, runId: id, nodeId: id.optional() }),
  'runs.openOutput': z.object({ chatId, runId: id, nodeId: id }),
  'runs.readOutput': z.object({ chatId, runId: id, nodeId: id }),
};
