import { z } from 'zod';

export const ChatSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
  freeChat: z
    .object({
      claudeSessionId: z.string().nullable().default(null),
      model: z.string().default('sonnet'),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
      /** manual = ask before edits and most commands, acceptEdits, plan = plan before editing, auto = run what looks low-risk. */
      permissionMode: z.enum(['manual', 'acceptEdits', 'plan', 'auto']).default('manual'),
      /** The Claude session was started in the project folder (older ones ran in the chat's own folder and cannot be resumed there). */
      projectCwd: z.boolean().default(false),
      /** The last chat message Claude's free-chat session has been told about; runs after it are added to its next prompt. */
      syncedMessageId: z.string().nullable().default(null),
    })
    .default({}),
  runs: z.array(z.string()).default([]),
});
export type Chat = z.infer<typeof ChatSchema>;

export type MessageType =
  | 'user_message'
  | 'assistant_message'
  | 'run_started'
  | 'run_event'
  | 'approval_request'
  | 'approval_decision'
  | 'run_finished'
  | 'run_output'
  | 'attachment_added'
  | 'ask_decision';

export interface ChatMessage {
  id: string;
  ts: string;
  type: MessageType;
  [k: string]: unknown;
}
