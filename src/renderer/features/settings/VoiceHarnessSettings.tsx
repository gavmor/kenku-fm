import React, { useEffect, useState } from "react";

import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormGroup from "@mui/material/FormGroup";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Select, { SelectChangeEvent } from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";

import {
  DEFAULT_GEMINI_LIVE_CONFIG,
  DEFAULT_GEMINI_LIVE_MODEL,
  DEFAULT_HARNESS_CONFIG,
  GeminiLiveAudioMode,
  GeminiLiveConfig,
  GeminiLiveThinkingLevel,
  HarnessConfig,
  HarnessEvent,
  HarnessState,
  LlmProviderId,
} from "../../../types/harness";

/**
 * RFC 0001 Stage 6: Settings UI for the voice-driven DJ harness.
 * API keys are sent directly to main-process `safeStorage` via IPC and never
 * stored in Redux or localStorage.
 */
export function VoiceHarnessSettings() {
  const [config, setConfig] = useState<HarnessConfig>(DEFAULT_HARNESS_CONFIG);
  const [state, setState] = useState<HarnessState>("off");
  const [sttKeyDraft, setSttKeyDraft] = useState("");
  const [llmKeyDraft, setLlmKeyDraft] = useState("");
  const [hasSttKey, setHasSttKey] = useState(false);
  const [hasLlmKey, setHasLlmKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastNote, setLastNote] = useState<string | null>(null);

  const isGeminiLive = config.llm.provider === "gemini-live";
  const geminiLive: GeminiLiveConfig = {
    ...DEFAULT_GEMINI_LIVE_CONFIG,
    ...(config.llm.geminiLive ?? {}),
  };
  const isNativeAudio = isGeminiLive && geminiLive.audioMode !== "text";

  useEffect(() => {
    let active = true;
    window.kenku
      .harnessGetState()
      .then(async (res) => {
        if (!active) return;
        setConfig(res.config);
        setState(res.state);
        setHasSttKey(await window.kenku.harnessHasSecret(res.config.stt.apiKeyRef));
        setHasLlmKey(
          res.config.llm.apiKeyRef
            ? await window.kenku.harnessHasSecret(res.config.llm.apiKeyRef)
            : false
        );
      })
      .catch((): void => undefined);

    window.kenku.on("HARNESS_EVENT", (args) => {
      const ev = args[0] as HarnessEvent | undefined;
      if (!ev) return;
      if (ev.t === "state") {
        setState(ev.state);
      } else if (ev.t === "error") {
        setLastNote(`${ev.where}: ${ev.message}`);
      } else if (ev.t === "transcript") {
        setLastNote(`${ev.speaker}: "${ev.text}"`);
      }
    });

    return () => {
      active = false;
      window.kenku.removeAllListeners("HARNESS_EVENT");
    };
  }, []);

  async function applyConfig(next: HarnessConfig) {
    setSaving(true);
    try {
      const res = await window.kenku.harnessUpdateConfig(next);
      setConfig(res.config);
      setState(res.state);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleEnabled() {
    const next = { ...config, enabled: !config.enabled };
    setConfig(next);
    await applyConfig(next);
  }

  function updateGeminiLive(patch: Partial<GeminiLiveConfig>) {
    setConfig({
      ...config,
      llm: {
        ...config.llm,
        geminiLive: {
          ...geminiLive,
          ...patch,
        },
      },
    });
  }

  async function handleSaveKeysAndConfig() {
    setSaving(true);
    try {
      const next: HarnessConfig = {
        ...config,
        stt: { ...config.stt },
        llm: {
          ...config.llm,
          ...(config.llm.geminiLive
            ? { geminiLive: { ...config.llm.geminiLive } }
            : {}),
        },
      };
      if (sttKeyDraft.trim()) {
        const stored = await window.kenku.harnessSetSecret(
          "stt_api_key",
          sttKeyDraft.trim()
        );
        setHasSttKey(stored);
        setSttKeyDraft("");
        next.stt.apiKeyRef = "stt_api_key";
      }
      if (llmKeyDraft.trim()) {
        const stored = await window.kenku.harnessSetSecret(
          "llm_api_key",
          llmKeyDraft.trim()
        );
        setHasLlmKey(stored);
        setLlmKeyDraft("");
        next.llm.apiKeyRef = "llm_api_key";
      }
      const res = await window.kenku.harnessUpdateConfig(next);
      setConfig(res.config);
      setState(res.state);
      setLastNote("Voice harness settings saved.");
    } finally {
      setSaving(false);
    }
  }

  async function applyGeminiLivePreset() {
    const next: HarnessConfig = {
      ...config,
      llm: {
        provider: "gemini-live",
        model: DEFAULT_GEMINI_LIVE_MODEL,
        apiKeyRef: hasLlmKey ? config.llm.apiKeyRef : "env:GEMINI_API_KEY",
        geminiLive: { ...DEFAULT_GEMINI_LIVE_CONFIG },
      },
    };
    setConfig(next);
    await applyConfig(next);
    setLastNote("Applied Gemini Live Native Audio preset (no STT needed).");
  }

  async function applyLocalPreset() {
    const next: HarnessConfig = {
      ...config,
      stt: {
        url: "http://127.0.0.1:8000/v1/audio/transcriptions",
        model: "whisper-1",
        apiKeyRef: "",
      },
      llm: {
        provider: "ollama-local",
        model: "llama3.1",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKeyRef: "",
      },
    };
    setConfig(next);
    await applyConfig(next);
    setLastNote("Applied local Ollama + Whisper preset.");
  }

  function handleProviderChange(event: SelectChangeEvent) {
    const provider = event.target.value as LlmProviderId;
    const defaults: Record<
      LlmProviderId,
      { model: string; baseUrl?: string; apiKeyRef?: string }
    > = {
      "gemini-live": {
        model: DEFAULT_GEMINI_LIVE_MODEL,
        baseUrl: undefined,
        apiKeyRef: "env:GEMINI_API_KEY",
      },
      "openai-compatible": {
        model: "gpt-4o-mini",
        baseUrl: "https://api.openai.com/v1",
        apiKeyRef: "env:OPENAI_API_KEY",
      },
      "ollama-local": {
        model: "llama3.1",
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKeyRef: "",
      },
      pi: {
        model: "openai/gpt-4o-mini",
        baseUrl: undefined,
        apiKeyRef: "env:OPENAI_API_KEY",
      },
    };
    setConfig({
      ...config,
      llm: {
        ...config.llm,
        provider,
        model: defaults[provider].model,
        baseUrl: defaults[provider].baseUrl,
        apiKeyRef: hasLlmKey
          ? config.llm.apiKeyRef
          : defaults[provider].apiKeyRef,
        ...(provider === "gemini-live"
          ? { geminiLive: { ...DEFAULT_GEMINI_LIVE_CONFIG } }
          : {}),
      },
    });
  }

  return (
    <Stack spacing={1} pb={1}>
      <Stack direction="row" alignItems="center" justifyContent="space-between">
        <FormGroup>
          <FormControlLabel
            control={
              <Switch
                checked={config.enabled}
                onChange={handleToggleEnabled}
                disabled={saving}
              />
            }
            sx={{ marginLeft: "-8px" }}
            label={<Typography variant="caption">Enable Voice DJ</Typography>}
          />
        </FormGroup>
        <Chip
          size="small"
          label={state}
          color={state === "off" ? "default" : "primary"}
          variant="outlined"
        />
      </Stack>

      <TextField
        margin="dense"
        size="small"
        id="harness-text-channel"
        label="Text Channel ID"
        variant="standard"
        fullWidth
        InputLabelProps={{ shrink: true }}
        value={config.textChannelId}
        onChange={(e) =>
          setConfig({ ...config, textChannelId: e.target.value })
        }
        helperText="Consent notice & DJ replies"
      />

      <TextField
        margin="dense"
        size="small"
        id="harness-wake-word"
        label="Wake Word (optional)"
        variant="standard"
        fullWidth
        InputLabelProps={{ shrink: true }}
        value={config.wakeWord ?? ""}
        onChange={(e) =>
          setConfig({ ...config, wakeWord: e.target.value || undefined })
        }
      />

      <FormControl fullWidth variant="standard" margin="dense">
        <InputLabel id="harness-provider-label">LLM Provider</InputLabel>
        <Select
          labelId="harness-provider-label"
          value={config.llm.provider}
          onChange={handleProviderChange}
          size="small"
        >
          <MenuItem value="gemini-live">Gemini Live (Native Audio)</MenuItem>
          <MenuItem value="openai-compatible">OpenAI-Compatible</MenuItem>
          <MenuItem value="ollama-local">Local (Ollama)</MenuItem>
          <MenuItem value="pi">Pi AI Catalog</MenuItem>
        </Select>
      </FormControl>

      <TextField
        margin="dense"
        size="small"
        id="harness-llm-model"
        label="Model"
        variant="standard"
        fullWidth
        InputLabelProps={{ shrink: true }}
        value={config.llm.model}
        onChange={(e) =>
          setConfig({ ...config, llm: { ...config.llm, model: e.target.value } })
        }
        helperText={
          isGeminiLive
            ? "e.g. gemini-live-1 or gemini-4-live"
            : undefined
        }
      />

      {isGeminiLive && (
        <>
          <FormControl fullWidth variant="standard" margin="dense">
            <InputLabel id="harness-gl-mode-label">Audio Pipeline</InputLabel>
            <Select
              labelId="harness-gl-mode-label"
              value={geminiLive.audioMode ?? "native-audio"}
              onChange={(e) =>
                updateGeminiLive({
                  audioMode: e.target.value as GeminiLiveAudioMode,
                })
              }
              size="small"
            >
              <MenuItem value="native-audio">
                Native 16 kHz Audio (no STT)
              </MenuItem>
              <MenuItem value="text">Text via External STT</MenuItem>
            </Select>
          </FormControl>

          <FormControl fullWidth variant="standard" margin="dense">
            <InputLabel id="harness-gl-thinking-label">
              Thinking Level
            </InputLabel>
            <Select
              labelId="harness-gl-thinking-label"
              value={geminiLive.thinkingLevel ?? ""}
              onChange={(e) =>
                updateGeminiLive({
                  thinkingLevel: (e.target.value || undefined) as
                    | GeminiLiveThinkingLevel
                    | undefined,
                })
              }
              size="small"
            >
              <MenuItem value="">Default (Fast)</MenuItem>
              <MenuItem value="MINIMAL">Minimal</MenuItem>
              <MenuItem value="LOW">Low</MenuItem>
              <MenuItem value="MEDIUM">Medium</MenuItem>
              <MenuItem value="HIGH">High</MenuItem>
            </Select>
          </FormControl>

          <FormGroup>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={geminiLive.proactiveAudio !== false}
                  onChange={(e) =>
                    updateGeminiLive({ proactiveAudio: e.target.checked })
                  }
                />
              }
              sx={{ marginLeft: "-8px" }}
              label={
                <Typography variant="caption">
                  Proactive Audio (ignore chatter)
                </Typography>
              }
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={geminiLive.contextCompression !== false}
                  onChange={(e) =>
                    updateGeminiLive({ contextCompression: e.target.checked })
                  }
                />
              }
              sx={{ marginLeft: "-8px" }}
              label={
                <Typography variant="caption">
                  Long-Session Compression
                </Typography>
              }
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={geminiLive.sessionResumption !== false}
                  onChange={(e) =>
                    updateGeminiLive({ sessionResumption: e.target.checked })
                  }
                />
              }
              sx={{ marginLeft: "-8px" }}
              label={
                <Typography variant="caption">
                  Auto-Resume on GoAway
                </Typography>
              }
            />
          </FormGroup>
        </>
      )}

      {!isNativeAudio && (
        <TextField
          margin="dense"
          size="small"
          id="harness-llm-url"
          label="LLM Base URL (optional)"
          variant="standard"
          fullWidth
          InputLabelProps={{ shrink: true }}
          value={config.llm.baseUrl ?? ""}
          onChange={(e) =>
            setConfig({
              ...config,
              llm: { ...config.llm, baseUrl: e.target.value || undefined },
            })
          }
        />
      )}

      <TextField
        margin="dense"
        size="small"
        id="harness-llm-key"
        label={
          hasLlmKey
            ? isGeminiLive
              ? "Gemini API Key (stored)"
              : "LLM API Key (stored)"
            : isGeminiLive
            ? "Gemini API Key"
            : "LLM API Key"
        }
        type="password"
        variant="standard"
        fullWidth
        autoComplete="off"
        InputLabelProps={{ shrink: true }}
        value={llmKeyDraft}
        onChange={(e) => setLlmKeyDraft(e.target.value)}
        helperText={
          isGeminiLive
            ? "Encrypted via OS safeStorage (or GEMINI_API_KEY)"
            : "Encrypted via OS safeStorage"
        }
      />

      {isNativeAudio ? (
        <Typography variant="caption" color="text.secondary">
          Gemini Live streams Discord voice directly as 16 kHz PCM — no external
          STT server required.
        </Typography>
      ) : (
        <>
          <TextField
            margin="dense"
            size="small"
            id="harness-stt-url"
            label="STT Endpoint URL"
            variant="standard"
            fullWidth
            InputLabelProps={{ shrink: true }}
            value={config.stt.url}
            onChange={(e) =>
              setConfig({ ...config, stt: { ...config.stt, url: e.target.value } })
            }
          />

          <TextField
            margin="dense"
            size="small"
            id="harness-stt-model"
            label="STT Model"
            variant="standard"
            fullWidth
            InputLabelProps={{ shrink: true }}
            value={config.stt.model}
            onChange={(e) =>
              setConfig({
                ...config,
                stt: { ...config.stt, model: e.target.value },
              })
            }
          />

          <TextField
            margin="dense"
            size="small"
            id="harness-stt-key"
            label={hasSttKey ? "STT API Key (stored)" : "STT API Key"}
            type="password"
            variant="standard"
            fullWidth
            autoComplete="off"
            InputLabelProps={{ shrink: true }}
            value={sttKeyDraft}
            onChange={(e) => setSttKeyDraft(e.target.value)}
          />
        </>
      )}

      <Button
        onClick={handleSaveKeysAndConfig}
        fullWidth
        variant="outlined"
        size="small"
        disabled={saving}
      >
        Save Voice Settings
      </Button>

      <Button
        onClick={applyGeminiLivePreset}
        fullWidth
        variant="text"
        size="small"
        disabled={saving}
      >
        Use Gemini Live (Native Audio)
      </Button>

      <Button
        onClick={applyLocalPreset}
        fullWidth
        variant="text"
        size="small"
        disabled={saving}
      >
        Use Local Preset (Ollama + Whisper)
      </Button>

      {lastNote && (
        <Typography variant="caption" color="text.secondary">
          {lastNote}
        </Typography>
      )}
    </Stack>
  );
}
