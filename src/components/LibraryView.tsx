import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Plus, Search, X } from "lucide-react";
import { createEmptyCard, type Card } from "ts-fsrs";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import FeedView, { type FeedViewFilter } from "./FeedView";
import { db } from "../db/database";
import type { LexiEntry, LexiEntryType } from "../types/lexiscroll";

type LibraryScope = "saved" | "due" | "mastered";

const scopes: Array<{ id: LibraryScope; label: string }> = [
  { id: "saved", label: "Saved" },
  { id: "due", label: "Due" },
  { id: "mastered", label: "Mastered" },
];

const typeColors: Record<LexiEntryType, string> = {
  word: "word",
  idiom: "idiom",
  phrasal_verb: "phrasal",
};

interface FeedLaunch {
  scope: NonNullable<FeedViewFilter["scope"]>;
  entryId: string;
}

export default function LibraryView() {
  const { entries, cards, now, refreshData } = useAppData();
  const { registerBackAction } = useAppNavigation();
  const [scope, setScope] = useState<LibraryScope>("saved");
  const [query, setQuery] = useState("");
  const [feedLaunch, setFeedLaunch] = useState<FeedLaunch | null>(null);
  const [adding, setAdding] = useState(false);
  const [term, setTerm] = useState("");
  const [definition, setDefinition] = useState("");
  const [partOfSpeech, setPartOfSpeech] = useState("noun");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const addCardBackActionId = useId();
  const closeAddCard = useCallback(() => {
    if (!saving) {
      setAdding(false);
    }
  }, [saving]);
  useEffect(() => {
    registerBackAction(
      addCardBackActionId,
      "modal",
      adding ? closeAddCard : null,
    );
    return () => registerBackAction(addCardBackActionId, "modal", null);
  }, [addCardBackActionId, adding, closeAddCard, registerBackAction]);
  const cardsByEntry = useMemo(
    () => new Map(cards.map((card) => [card.entryId, card])),
    [cards],
  );
  const visibleEntries = useMemo(() => {
    const text = query.trim().toLowerCase();
    return entries.filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      const belongs =
        scope === "saved"
          ? card?.saved
          : scope === "due"
            ? Boolean(
                card &&
                  card.reviewCount > 0 &&
                  !card.mastered &&
                  card.fsrsCard.due.getTime() <= now,
              )
            : card?.mastered;
      return (
        belongs &&
        (!text ||
          entry.term.toLowerCase().includes(text) ||
          entry.definition.toLowerCase().includes(text))
      );
    });
  }, [entries, cardsByEntry, scope, query, now]);

  const submitCustomEntry = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedTerm = term.trim().replace(/\s+/g, " ");
    const normalizedDefinition = definition.trim();
    if (!normalizedTerm || !normalizedDefinition) {
      setError("Enter both a term and a definition.");
      return;
    }
    if (entries.some((entry) => entry.term.toLowerCase() === normalizedTerm.toLowerCase())) {
      setError("That term is already in your library.");
      return;
    }

    const slug = normalizedTerm
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const baseId = `custom-${slug || Date.now().toString(36)}`;
    let id = baseId;
    let suffix = 2;
    while (entries.some((entry) => entry.id === id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const entry: LexiEntry = {
      id,
      term: normalizedTerm,
      type: "word",
      partOfSpeech: partOfSpeech.trim() || "word",
      definition: normalizedDefinition,
      meanings: [
        {
          partOfSpeech: partOfSpeech.trim() || "word",
          definitions: [{ definition: normalizedDefinition }],
        },
      ],
      examples: [],
      tags: ["Custom"],
      source: "custom",
    };

    setSaving(true);
    try {
      await db.transaction("rw", db.entries, db.cards, async () => {
        await db.entries.add(entry);
        await db.cards.add({
          entryId: id,
          fsrsCard: createEmptyCard(new Date()) as Card,
          saved: true,
          mastered: false,
          reviewCount: 0,
          updatedAt: Date.now(),
        });
      });
      await refreshData();
      setTerm("");
      setDefinition("");
      setPartOfSpeech("noun");
      setAdding(false);
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not add this card.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="library-view" aria-label="Your library">
      <header className="library-heading">
        <div>
          <span className="eyebrow">YOUR WORDS</span>
          <h1>Library</h1>
        </div>
        <button
          className="library-add-button"
          type="button"
          onClick={() => {
            setAdding((current) => !current);
            setError(null);
          }}
        >
          {adding ? <X size={17} /> : <Plus size={17} />}
          {adding ? "Close" : "Add Card"}
        </button>
      </header>

      <div className="library-tabs" role="tablist" aria-label="Library status">
        {scopes.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={scope === item.id}
            className={scope === item.id ? "is-active" : ""}
            onClick={() => setScope(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {adding && (
        <div
          className="custom-entry-backdrop"
          onClick={() => {
            if (!saving) {
              setAdding(false);
            }
          }}
        >
          <form
            className="custom-entry-form"
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-entry-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => void submitCustomEntry(event)}
          >
            <div className="custom-entry-form__heading">
              <div>
                <span className="eyebrow">YOUR LIBRARY</span>
                <h2 id="custom-entry-title">Add a custom card</h2>
              </div>
              <button
                type="button"
                className="custom-entry-form__close"
                onClick={() => setAdding(false)}
                disabled={saving}
                aria-label="Close add card dialog"
              >
                <X size={18} />
              </button>
            </div>
            <label>
              Term
              <input
                value={term}
                onChange={(event) => setTerm(event.target.value)}
                maxLength={100}
                required
              />
            </label>
            <label>
              Part of speech
              <input
                value={partOfSpeech}
                onChange={(event) => setPartOfSpeech(event.target.value)}
                maxLength={30}
              />
            </label>
            <label>
              Definition
              <textarea
                value={definition}
                onChange={(event) => setDefinition(event.target.value)}
                maxLength={500}
                rows={3}
                required
              />
            </label>
            <button type="submit" disabled={saving}>
              {saving ? "Adding…" : "Add to library"}
            </button>
          </form>
        </div>
      )}

      <label className="library-search">
        <Search size={16} />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search your library"
          aria-label="Search your library"
        />
      </label>

      {error && (
        <p className="library-error" role="alert">
          {error}
        </p>
      )}

      <div className="library-grid">
        {visibleEntries.map((entry) => {
          const card = cardsByEntry.get(entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              className="library-tile"
              data-entry-type={entry.type}
              onClick={() => setFeedLaunch({ scope, entryId: entry.id })}
              aria-label={`Open ${entry.term} in the ${scope} feed`}
            >
              <span className={`library-tile__dot library-tile__dot--${typeColors[entry.type]}`} />
              <strong>{entry.term}</strong>
              <span>
                {card?.mastered
                  ? "Mastered"
                  : card?.saved || card?.reviewCount
                    ? "Learning"
                    : "New"}
              </span>
            </button>
          );
        })}
      </div>
      {visibleEntries.length === 0 && (
        <div className="library-empty" role="status">
          <h2>{scope === "saved" ? "No saved words yet" : "No cards here yet"}</h2>
          <p>
            {scope === "due"
              ? "Cards will appear when it’s time to review them."
              : "Use the feed to save words or mark them mastered."}
          </p>
        </div>
      )}

      {feedLaunch && (
        <div className="library-feed-overlay">
          <FeedView
            filter={{ scope: feedLaunch.scope, initialEntryId: feedLaunch.entryId }}
            onBack={() => setFeedLaunch(null)}
          />
        </div>
      )}
    </section>
  );
}
