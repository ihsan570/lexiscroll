import { createContext, useContext } from "react";

export type AppTab = "feed" | "quiz" | "explore" | "library" | "stats";

export interface AppNavigation {
  activeTab: AppTab;
  navigateToTab: (tab: AppTab) => void;
  openProfile: (entryId: string, formTerm?: string) => void;
  closeProfile: () => void;
  registerBackAction: (
    id: string,
    priority: "note" | "clip" | "modal",
    action: (() => void) | null,
  ) => void;
}

export const AppNavigationContext = createContext<AppNavigation | null>(null);

export function useAppNavigation(): AppNavigation {
  const navigation = useContext(AppNavigationContext);
  if (!navigation) {
    throw new Error("useAppNavigation must be used inside the app shell.");
  }
  return navigation;
}
