import type { ToolDefinition } from '@shared/tools/registry'

export const subagentTools = [
  {
    type: 'function',
    function: {
      name: 'subagent',
      description: [
        'Delegate isolated research, review, or scoped coding to background subagents (up to 4 concurrent per chat).',
        'Use when broad search, multi-file reading, verbose log/test analysis, parallel independent subtasks, or fresh-eyes review would bloat main context or benefit from parallelism.',
        'Handle 1-3 known file reads/edits, simple commands, or overlapping edits to the same files directly (no worktree isolation; files is a hint only).',
        'Completed subagents automatically inject a notification into the active turn so you can call inspect for full evidence; use wait (single subagent_id or multiple subagent_ids) when you need results before replying.'
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['spawn', 'wait', 'cancel', 'inspect', 'list', 'send_message', 'followup_task', 'resume', 'interrupt'],
            description: 'Primary: spawn starts a background task (call multiple times to run in parallel); wait blocks until completion/timeout without cancelling (supports subagent_id or subagent_ids); inspect reads persisted transcript and evidence; cancel stops a task; list shows current chat tasks. Session follow-up: send_message queues info without waking an idle child; followup_task/resume starts a new run with saved context (requires task and message_id, rejects busy children); interrupt stops while preserving history.'
          },
          task: {
            type: 'string',
            description: 'Self-contained task with constraints and expected output; required for spawn, followup_task, and resume.'
          },
          role: {
            type: 'string',
            description: 'Role hint: researcher (read-heavy investigation), reviewer (independent bug/risk review), coder (scoped edits), general.'
          },
          context_mode: {
            type: 'string',
            enum: ['minimal', 'current_chat_summary'],
            description: 'Parent context to inject: minimal (task + files only) or current_chat_summary (default; last 8 truncated messages + work context).'
          },
          files: {
            type: 'array',
            items: {
              type: 'string'
            },
            description: 'File paths to inspect first (locator hint, not write isolation).'
          },
          background: {
            type: 'boolean',
            description: 'Currently always runs in background.'
          },
          subagent_id: {
            type: 'string',
            description: 'ID from spawn; required for cancel/inspect/send_message/followup_task/resume/interrupt and single-target wait.'
          },
          subagent_ids: {
            type: 'array',
            items: {
              type: 'string'
            },
            description: 'Multiple IDs from spawn for parallel wait in one call.'
          },
          message_id: { type: 'string', description: 'Stable unique ID for send_message/followup_task/resume; reuse on retry, change for new work. Max 128 characters.' },
          message: { type: 'string', description: 'Information for send_message; max 32 KiB.' },
          run_id: { type: 'string', description: 'Optional exact run for wait/inspect/cancel/interrupt; prevents affecting a newer run.' },
          after_revision: { type: 'integer', minimum: 0, description: 'For wait, return on a newer record revision, terminal state or timeout. Pair with run_id from the previous response.' },
          timeout_seconds: {
            type: 'number',
            description: 'Seconds to wait before returning status; default 30.'
          }
        },
        required: ['action'],
        $schema: 'http://json-schema.org/draft-07/schema#'
      }
    }
  }
] satisfies ToolDefinition[]

export default subagentTools
