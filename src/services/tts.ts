import { Capacitor } from "@capacitor/core";
import { TextToSpeech, QueueStrategy } from "@capacitor-community/text-to-speech";
import { db } from "../db/database";
import type { TtsPreferences } from "../types/lexiscroll";

export interface TtsOptions {
  text: string;
  lang?: "en-US" | "en-GB";
  rate?: number;
  pitch?: number;
}

function getSavedPreferences(value: unknown): Partial<TtsPreferences> {
  if (
    typeof value === "object" &&
    value !== null &&
    "language" in value &&
    "rate" in value &&
    (value.language === "en-US" || value.language === "en-GB") &&
    typeof value.rate === "number" &&
    Number.isFinite(value.rate) &&
    value.rate >= 0.6 &&
    value.rate <= 1.4
  ) {
    return { language: value.language, rate: value.rate };
  }
  return {};
}

export async function speakText({
  text,
  lang,
  rate,
  pitch = 1,
}: TtsOptions): Promise<void> {
  const saved = await db.settings.get("tts");
  const preferences = getSavedPreferences(saved?.value);
  const language = lang ?? preferences?.language ?? "en-US";
  const speakingRate = rate ?? preferences?.rate ?? 1;

  if (Capacitor.isNativePlatform()) {
    await TextToSpeech.speak({
      text,
      lang: language,
      rate: speakingRate,
      pitch,
      volume: 1,
      queueStrategy: QueueStrategy.Flush,
    });
    return;
  }

  if (!("speechSynthesis" in window)) {
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = language;
  utterance.rate = speakingRate;
  utterance.pitch = pitch;
  window.speechSynthesis.speak(utterance);
}

export async function stopSpeech(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    await TextToSpeech.stop();
    return;
  }

  window.speechSynthesis?.cancel();
}
