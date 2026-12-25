import { createContext, useContext } from "react";
import type {
  LexiCard,
  LexiEntry,
  LexiSetting,
} from "../types/lexiscroll";

export interface AppData {
  entries: LexiEntry[];
  cards: LexiCard[];
  settings: LexiSetting[];
  now: number;
  upsertEntries: (entries: LexiEntry[]) => Promise<void>;
  refreshData: () => Promise<void>;
}

export const AppDataContext = createContext<AppData | null>(null);

export function useAppData(): AppData {
  const data = useContext(AppDataContext);
  if (!data) {
    throw new Error("useAppData must be used inside the app shell.");
  }
  return data;
}
