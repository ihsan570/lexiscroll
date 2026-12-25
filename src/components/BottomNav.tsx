import {
  BookMarked,
  ChartNoAxesColumnIncreasing,
  Compass,
  House,
  Library,
} from "lucide-react";
import { useAppNavigation, type AppTab } from "./NavigationContext";

const tabs: Array<{
  id: AppTab;
  label: string;
  Icon: typeof House;
}> = [
  { id: "feed", label: "Feed", Icon: House },
  { id: "quiz", label: "Quiz", Icon: BookMarked },
  { id: "explore", label: "Explore", Icon: Compass },
  { id: "library", label: "Library", Icon: Library },
  { id: "stats", label: "Stats", Icon: ChartNoAxesColumnIncreasing },
];

export default function BottomNav() {
  const { activeTab, navigateToTab } = useAppNavigation();

  return (
    <nav
      className="bottom-nav"
      aria-label="Main navigation"
      role="tablist"
    >
      {tabs.map(({ id, label, Icon }) => (
        <button
          key={id}
          className={`bottom-nav__item${id === "explore" ? " bottom-nav__item--center" : ""}${activeTab === id ? " is-active" : ""}`}
          type="button"
          role="tab"
          aria-selected={activeTab === id}
          aria-current={activeTab === id ? "page" : undefined}
          aria-controls={`tab-panel-${id}`}
          onClick={() => navigateToTab(id)}
        >
          <span className="bottom-nav__icon">
            <Icon size={21} strokeWidth={activeTab === id ? 2.2 : 1.8} />
          </span>
          <span className="bottom-nav__label">{label}</span>
        </button>
      ))}
    </nav>
  );
}
