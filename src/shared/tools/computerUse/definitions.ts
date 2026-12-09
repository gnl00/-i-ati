import type { ToolDefinition } from '@shared/tools/registry'
import { computerUseActions } from './actions'

export const computerUseTools = [
  {
    type: 'function',
    function: {
      name: 'computer_use',
      description: [
        'Control macOS desktop apps using Code-Act JavaScript scripts instead of one action per turn.',
        'status checks helper availability/signing/permissions; request_permissions prompts for Accessibility/Screen Recording.',
        'run executes an async JS body in a persistent per-chat sandbox with `cua`, `vars`, `sleep(ms)`, and `console`; return a value to send it back.',
        'reset clears persisted `vars` and cached snapshot state; finish releases the native helper session and resets the sandbox.',
        'cua API: apps(), runningApps(), openApp(app), windows(app), state(app|{app,windowTitle?,windowId?,includeScreenshot?}),',
        'click(elementIndex|{elementIndex|x,y,snapshotId?,includeScreenshotAfter?}), clickElement(...), clickCoordinate({x,y,...}),',
        'typeText(text|{text,elementIndex?,...}, elementIndex?), setValue(elementIndex|{elementIndex,value,...}, value?),',
        'pressKey(key|{key,...}), scroll({elementIndex,direction,pages?,...}), drag({fromX,fromY,toX,toY,...}),',
        'findNode(stateOrNodes, matcher), findNodes(stateOrNodes, matcher), sleep(ms), status(), finish().',
        'Capture state before GUI actions; snapshotId defaults to the latest state(). clickCoordinate and drag use screenshot pixels and require a screenshot-backed snapshot.',
        ...Object.entries(computerUseActions).map(
          ([action, fields]) =>
            `${action}: required [${fields.required.join(', ')}]; optional [${fields.optional.join(', ')}].`
        )
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: Object.keys(computerUseActions),
            description: 'Operation: run multi-step JS code, reset sandbox, check status, request permissions, or finish session.'
          },
          code: {
            type: 'string',
            description:
              'Async JavaScript function body for action="run". Supports top-level await and return; store cross-turn state on `vars`.'
          },
          timeoutMs: {
            type: 'number',
            description:
              'Execution timeout in milliseconds for action="run" (1000-300000, default 60000).'
          }
        },
        required: ['action'],
        additionalProperties: false,
        $schema: 'http://json-schema.org/draft-07/schema#'
      }
    }
  }
] satisfies ToolDefinition[]

export default computerUseTools
