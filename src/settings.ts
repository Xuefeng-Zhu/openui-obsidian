import { PluginSettingTab, Setting } from "obsidian";
import type OpenUIPlugin from "./main";

export interface OpenUISettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  confirmVaultWrites: boolean;
  persistState: boolean;
  renderThrottleMs: number;
}

export const defaultSettings: OpenUISettings = {
  baseUrl: "https://api.tokenfactory.nebius.com/v1",
  apiKey: "",
  model: "Qwen/Qwen3-30B-A3B-Instruct-2507",
  temperature: 0.7,
  maxTokens: 8192,
  confirmVaultWrites: true,
  persistState: true,
  renderThrottleMs: 80,
};

function numeric(value: unknown, min: number, max: number, integer: boolean) {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  if (typeof n === "number" && Number.isFinite(n) && n >= min && n <= max && (!integer || Number.isInteger(n))) return n;
}

export function loadSettings(value: unknown): OpenUISettings {
  const data = (value ?? {}) as Partial<OpenUISettings>;
  return {
    baseUrl: typeof data.baseUrl === "string" && data.baseUrl.trim() ? data.baseUrl.trim() : defaultSettings.baseUrl,
    apiKey: typeof data.apiKey === "string" ? data.apiKey.trim() : "",
    model: typeof data.model === "string" && data.model.trim() ? data.model.trim() : defaultSettings.model,
    temperature: numeric(data.temperature, 0, 2, false) ?? defaultSettings.temperature,
    maxTokens: numeric(data.maxTokens, 1, Number.MAX_SAFE_INTEGER, true) ?? defaultSettings.maxTokens,
    confirmVaultWrites: typeof data.confirmVaultWrites === "boolean" ? data.confirmVaultWrites : defaultSettings.confirmVaultWrites,
    persistState: typeof data.persistState === "boolean" ? data.persistState : defaultSettings.persistState,
    renderThrottleMs: numeric(data.renderThrottleMs, 0, 5000, true) ?? defaultSettings.renderThrottleMs,
  };
}

export class OpenUISettingTab extends PluginSettingTab {
  constructor(private readonly plugin: OpenUIPlugin) { super(plugin.app, plugin); }

  display() {
    this.containerEl.empty();
    const settings = this.plugin.settings;
    const row = (name: string) => new Setting(this.containerEl).setName(name);
    row("Base URL").addText((input) => input.setValue(settings.baseUrl)
      .onChange((value) => this.plugin.updateSettings({ baseUrl: value })));
    row("API key").setDesc("Stored in this vault’s OpenUI plugin data.").addText((input) => {
      input.inputEl.type = "password";
      input.inputEl.autocomplete = "off";
      input.setValue(settings.apiKey).onChange((value) => this.plugin.updateSettings({ apiKey: value }));
    });
    row("Model").addText((input) => input.setValue(settings.model)
      .onChange((value) => this.plugin.updateSettings({ model: value })));
    const numberRow = (key: "temperature" | "maxTokens" | "renderThrottleMs", name: string, min: number, max: number, step: number) => {
      row(name).addText((input) => {
        Object.assign(input.inputEl, { type: "number", min: String(min), max: String(max), step: String(step) });
        input.setValue(String(settings[key])).onChange((value) => {
          const parsed = numeric(value, min, max, step === 1);
          input.inputEl.setCustomValidity(parsed === undefined ? "Enter a number in the supported range." : "");
          if (parsed !== undefined) this.plugin.updateSettings({ [key]: parsed });
        });
      });
    };
    numberRow("temperature", "Temperature", 0, 2, 0.1);
    numberRow("maxTokens", "Max tokens", 1, Number.MAX_SAFE_INTEGER, 1);
    row("Confirm before vault writes").addToggle((toggle) => toggle.setValue(settings.confirmVaultWrites)
      .onChange((value) => this.plugin.updateSettings({ confirmVaultWrites: value })));
    row("Persist state").addToggle((toggle) => toggle.setValue(settings.persistState)
      .onChange((value) => this.plugin.updateSettings({ persistState: value })));
    numberRow("renderThrottleMs", "Render throttle (ms)", 0, 5000, 1);
  }
}
