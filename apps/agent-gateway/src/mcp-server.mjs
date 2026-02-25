import { createInterface } from 'node:readline';

import { createRuntime, invokeCapability } from './app.mjs';

/**
 * Minimal JSON-RPC over stdio MCP-style server exposing tools from implemented capabilities.
 * This is intentionally lightweight and uses the same schemas/capability catalog as the HTTP gateway.
 */

const runtime = await createRuntime();

const listImplementedTools = () =>
  runtime.capabilitiesCatalog.capabilities
    .filter(cap => cap.status === 'implemented')
    .map(cap => ({
      name: cap.mcp?.toolName ?? cap.name,
      description: cap.description,
      inputSchemaRef: cap.inputSchema,
      outputSchemaRef: cap.outputSchema,
      kind: cap.kind,
    }));

/**
 * @param {unknown} message
 */
const handleMessage = async message => {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return undefined;
  }

  const msg = /** @type {{ id?: string|number|null; method?: string; params?: any }} */ (message);
  const method = msg.method;

  if (!method) {
    return undefined;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: msg.id ?? null,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: runtime.config.serviceName,
          version: runtime.config.serviceVersion,
        },
      },
    };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id: msg.id ?? null,
      result: {
        tools: listImplementedTools().map(tool => ({
          name: tool.name,
          description: tool.description,
          inputSchema: {
            type: 'object',
            additionalProperties: true
          }
        })),
      },
    };
  }

  if (method === 'tools/call') {
    const params = msg.params ?? {};
    const toolName = params.name;
    const args = params.arguments ?? {};
    const cap = runtime.capabilitiesCatalog.capabilities.find(
      capability => (capability.mcp?.toolName ?? capability.name) === toolName,
    );

    if (!cap) {
      return {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: {
          code: -32602,
          message: `Unknown tool: ${String(toolName)}`,
        },
      };
    }

    try {
      const result = await invokeCapability(runtime, {
        kind: cap.kind,
        name: cap.name,
        input: typeof args === 'object' && args ? args : {},
        clientIp: 'mcp',
      });
      return {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(result, null, 2),
            },
          ],
        },
      };
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      return {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: {
          code: -32000,
          message: e.message,
        },
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id: msg.id ?? null,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
};

const rl = createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', line => {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }

  void handleMessage(parsed).then(response => {
    if (!response) {
      return;
    }
    process.stdout.write(`${JSON.stringify(response)}\n`);
  });
});
