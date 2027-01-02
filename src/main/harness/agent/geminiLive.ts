import WebSocket from "ws";
import type {
  Api,
  AssistantMessage,
  Context,
  Model,
  SimpleStreamOptions,
  ToolCall,
} from "@mariozechner/pi-ai";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import type { PiAiModule } from "./piLoader";

export const DEFAULT_GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.BidiGenerateContentService.BidiGenerateContent";

interface GeminiLiveServerMessage {
  setupComplete?: Record<string, unknown>;
  serverContent?: {
    modelTurn?: {
      parts?: Array<{ text?: string }>;
    };
    turnComplete?: boolean;
  };
  toolCall?: {
    functionCalls?: Array<{
      id?: string;
      name: string;
      args?: Record<string, unknown>;
    }>;
  };
}

function toGeminiModelName(modelId: string): string {
  return modelId.startsWith("models/") ? modelId : `models/${modelId}`;
}

function buildTurnsText(context: Context): string {
  const lines: string[] = [];
  for (const msg of context.messages) {
    if (msg.role === "user") {
      const text =
        typeof msg.content === "string"
          ? msg.content
          : msg.content
              .filter((c): c is { type: "text"; text: string } => c.type === "text")
              .map((c) => c.text)
              .join("\n");
      if (text) lines.push(`User: ${text}`);
    } else if (msg.role === "assistant") {
      const parts = msg.content
        .map((c) =>
          c.type === "text"
            ? c.text
            : c.type === "toolCall"
            ? `[called ${c.name}(${JSON.stringify(c.arguments)})]`
            : ""
        )
        .filter(Boolean)
        .join(" ");
      if (parts) lines.push(`Assistant: ${parts}`);
    } else if (msg.role === "toolResult") {
      const text = msg.content
        .filter((c): c is { type: "text"; text: string } => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      lines.push(
        `Tool(${msg.toolName}${msg.isError ? " ERROR" : ""}): ${text}`
      );
    }
  }
  return lines.join("\n");
}

function emptyUsage() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/**
 * Pluggable `StreamFn` for `pi-agent-core` backed by Google's Gemini Live
 * (BidiGenerateContent) WebSocket API with native function calling.
 */
export function createGeminiLiveStreamFn(
  piAi: PiAiModule,
  options?: {
    wsBaseUrl?: string;
    timeoutMs?: number;
  }
): StreamFn {
  const wsBaseUrl = options?.wsBaseUrl || DEFAULT_GEMINI_LIVE_WS_URL;
  const timeoutMs = options?.timeoutMs ?? 25000;

  return (
    model: Model<Api>,
    context: Context,
    streamOptions?: SimpleStreamOptions
  ) => {
    const stream = piAi.createAssistantMessageEventStream();

    (async () => {
      const apiKey = streamOptions?.apiKey;
      const endpoint = new URL(model.baseUrl || wsBaseUrl);
      if (apiKey) {
        endpoint.searchParams.set("key", apiKey);
      }

      const output: AssistantMessage = {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };

      const ws = new WebSocket(endpoint.toString());
      let settled = false;
      let textIndex = -1;

      const finish = (
        reason: "stop" | "toolUse" | "error" | "aborted",
        errorMessage?: string
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
        output.stopReason = reason;
        if (errorMessage) output.errorMessage = errorMessage;
        if (reason === "error" || reason === "aborted") {
          stream.push({ type: "error", reason, error: output });
        } else {
          stream.push({ type: "done", reason, message: output });
        }
        stream.end();
      };

      const timer = setTimeout(() => {
        finish("error", `Gemini Live request timed out after ${timeoutMs} ms`);
      }, timeoutMs);

      const onAbort = () => finish("aborted", "Request aborted");
      if (streamOptions?.signal) {
        if (streamOptions.signal.aborted) {
          onAbort();
          return;
        }
        streamOptions.signal.addEventListener("abort", onAbort, { once: true });
      }

      ws.on("open", () => {
        stream.push({ type: "start", partial: output });

        const functionDeclarations = (context.tools ?? []).map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }));

        const setup: Record<string, unknown> = {
          model: toGeminiModelName(model.id),
          generationConfig: {
            responseModalities: ["TEXT"],
          },
        };
        if (context.systemPrompt) {
          setup.systemInstruction = {
            parts: [{ text: context.systemPrompt }],
          };
        }
        if (functionDeclarations.length > 0) {
          setup.tools = [{ functionDeclarations }];
        }

        ws.send(JSON.stringify({ setup }));
      });

      ws.on("message", (raw) => {
        if (settled) return;
        let msg: GeminiLiveServerMessage;
        try {
          msg = JSON.parse(raw.toString()) as GeminiLiveServerMessage;
        } catch {
          return;
        }

        if (msg.setupComplete !== undefined) {
          const promptText = buildTurnsText(context);
          ws.send(
            JSON.stringify({
              clientContent: {
                turns: [
                  {
                    role: "user",
                    parts: [{ text: promptText }],
                  },
                ],
                turnComplete: true,
              },
            })
          );
          return;
        }

        if (msg.toolCall?.functionCalls?.length) {
          for (const fc of msg.toolCall.functionCalls) {
            const call: ToolCall = {
              type: "toolCall",
              id: fc.id || `gl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
              name: fc.name,
              arguments: fc.args ?? {},
            };
            const idx = output.content.length;
            output.content.push(call);
            stream.push({ type: "toolcall_start", contentIndex: idx, partial: output });
            stream.push({
              type: "toolcall_end",
              contentIndex: idx,
              toolCall: call,
              partial: output,
            });
          }
          finish("toolUse");
          return;
        }

        if (msg.serverContent?.modelTurn?.parts) {
          for (const part of msg.serverContent.modelTurn.parts) {
            if (typeof part.text === "string" && part.text.length > 0) {
              if (textIndex === -1) {
                textIndex = output.content.length;
                output.content.push({ type: "text", text: "" });
                stream.push({
                  type: "text_start",
                  contentIndex: textIndex,
                  partial: output,
                });
              }
              const block = output.content[textIndex] as {
                type: "text";
                text: string;
              };
              block.text += part.text;
              stream.push({
                type: "text_delta",
                contentIndex: textIndex,
                delta: part.text,
                partial: output,
              });
            }
          }
        }

        if (msg.serverContent?.turnComplete) {
          if (textIndex !== -1) {
            const block = output.content[textIndex] as {
              type: "text";
              text: string;
            };
            stream.push({
              type: "text_end",
              contentIndex: textIndex,
              content: block.text,
              partial: output,
            });
          }
          finish("stop");
        }
      });

      ws.on("error", (err) => {
        finish("error", err.message || "Gemini Live WebSocket error");
      });

      ws.on("close", (code, reason) => {
        if (!settled) {
          finish(
            "error",
            `Gemini Live WebSocket closed unexpectedly (${code}${
              reason?.length ? `: ${reason.toString()}` : ""
            })`
          );
        }
      });
    })().catch((err) => {
      stream.push({
        type: "error",
        reason: "error",
        error: {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: emptyUsage(),
          stopReason: "error",
          errorMessage: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        },
      });
      stream.end();
    });

    return stream;
  };
}
