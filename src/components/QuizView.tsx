import { useMemo, useRef, useState } from "react";
import { CircleCheck, CircleX, Volume2 } from "lucide-react";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import { gradeLexiCard } from "../db/database";
import { speakText } from "../services/tts";
import { useHorizontalSwipe } from "../hooks/useHorizontalSwipe";
import type { LexiEntry } from "../types/lexiscroll";

type QuizScope = "due" | "saved" | "mixed";
type QuizFormat =
  | "definition-to-word"
  | "word-to-definition"
  | "fill-blank"
  | "listening"
  | "true-false";

interface QuizOption {
  id: string;
  label: string;
}

interface QuizQuestion {
  entry: LexiEntry;
  format: QuizFormat;
  prompt: string;
  options: QuizOption[];
  correctOptionId: string;
  hint?: string;
}

interface AnswerState {
  selected: string;
  correct: boolean;
}

const scopes: Array<{ id: QuizScope; label: string }> = [
  { id: "due", label: "Due" },
  { id: "saved", label: "Saved" },
  { id: "mixed", label: "Mixed" },
];

const formatLabels: Record<QuizFormat, string> = {
  "definition-to-word": "DEFINITION → WORD",
  "word-to-definition": "WORD → DEFINITION",
  "fill-blank": "FILL IN THE BLANK",
  listening: "LISTENING GUESS",
  "true-false": "TRUE OR FALSE",
};

function primaryDefinition(entry: LexiEntry): string {
  return entry.meanings[0]?.definitions[0]?.definition ?? entry.definition;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeBlankSentence(entry: LexiEntry): string {
  const example = entry.examples[0] ?? "";
  const exactTerm = new RegExp(escapeRegExp(entry.term), "i");
  if (exactTerm.test(example)) {
    return example.replace(exactTerm, "_____");
  }

  if (entry.term.includes(" ")) {
    const [verb, ...particleParts] = entry.term.split(/\s+/);
    const particle = particleParts.map(escapeRegExp).join("\\s+");
    const irregular: Record<string, string> = {
      run: "run|runs|ran|running",
      go: "go|goes|went|gone|going",
      take: "take|takes|took|taken|taking",
      break: "break|breaks|broke|broken|breaking",
    };
    const verbForms = irregular[verb.toLowerCase()] ?? `${escapeRegExp(verb)}(?:s|ed|ing)?`;
    const separable = entry.nuance === "Separable"
      ? `(?:\\s+[\\w'-]+){0,3}\\s+`
      : "\\s+";
    const phrase = new RegExp(
      `\\b(?:${verbForms})${separable}${particle}\\b`,
      "i",
    );
    if (phrase.test(example)) {
      return example.replace(phrase, "_____");
    }
  }

  const termWord = new RegExp(`${escapeRegExp(entry.term)}(?:s|es|ed|ing)?`, "i");
  if (termWord.test(example)) {
    return example.replace(termWord, "_____");
  }
  return `_____ — ${entry.definition}`;
}

function makeQuestion(
  entry: LexiEntry,
  index: number,
  allEntries: LexiEntry[],
): QuizQuestion {
  const formats: QuizFormat[] = [
    "definition-to-word",
    "word-to-definition",
    "fill-blank",
    "listening",
    "true-false",
  ];
  const format = formats[index % formats.length];
  const distractors = allEntries
    .filter((candidate) => candidate.id !== entry.id)
    .slice(0, 3);

  if (format === "true-false") {
    const isTrue = index % 2 === 0 || allEntries.length < 2;
    const alternate = allEntries.find((candidate) => candidate.id !== entry.id);
    const statement = isTrue || !alternate
      ? primaryDefinition(entry)
      : primaryDefinition(alternate);
    const correctOptionId = isTrue ? "match" : "nope";
    return {
      entry,
      format,
      prompt: `${entry.term} — ${statement}`,
      options: [
        { id: "match", label: "Match" },
        { id: "nope", label: "Nope" },
      ],
      correctOptionId,
    };
  }

  const optionEntries = [entry, ...distractors];
  const rotated = optionEntries.length > 1
    ? [
        ...optionEntries.slice(index % optionEntries.length),
        ...optionEntries.slice(0, index % optionEntries.length),
      ]
    : optionEntries;

  if (format === "definition-to-word" || format === "listening") {
    return {
      entry,
      format,
      prompt:
        format === "definition-to-word"
          ? primaryDefinition(entry)
          : "Listen closely. Which word did you hear?",
      options: rotated.map((option) => ({
        id: option.id,
        label: option.term,
      })),
      correctOptionId: entry.id,
      hint:
        format === "definition-to-word" && entry.phonetic
          ? `${entry.phonetic}${entry.partOfSpeech ? ` · ${entry.partOfSpeech}` : ""}`
          : undefined,
    };
  }

  if (format === "word-to-definition") {
    return {
      entry,
      format,
      prompt: entry.term,
      options: rotated.map((option) => ({
        id: option.id,
        label: primaryDefinition(option),
      })),
      correctOptionId: entry.id,
      hint:
        entry.phonetic || entry.partOfSpeech
          ? [entry.phonetic, entry.partOfSpeech].filter(Boolean).join(" · ")
          : undefined,
    };
  }

  return {
    entry,
    format,
    prompt: makeBlankSentence(entry),
    options: rotated.map((option) => ({
      id: option.id,
      label: option.term,
    })),
    correctOptionId: entry.id,
  };
}

export default function QuizView() {
  const { entries, cards, now, refreshData } = useAppData();
  const { openProfile } = useAppNavigation();
  const [scope, setScope] = useState<QuizScope>("due");
  const [scopeSlideDirection, setScopeSlideDirection] = useState<
    "forward" | "backward" | null
  >(null);
  const [answers, setAnswers] = useState<Record<string, AnswerState>>({});
  const [dueSessionIds, setDueSessionIds] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cardsByEntry = useMemo(
    () => new Map(cards.map((card) => [card.entryId, card])),
    [cards],
  );

  const queueEntries = useMemo(() => {
    const answeredIds = new Set(Object.keys(answers));
    if (scope === "due") {
      if (dueSessionIds === null) {
        return entries.filter((entry) => {
          const card = cardsByEntry.get(entry.id);
          return Boolean(
            card &&
              card.saved &&
              !card.mastered &&
              card.fsrsCard.due.getTime() <= now,
          );
        }).sort((a, b) => {
          const aCard = cardsByEntry.get(a.id);
          const bCard = cardsByEntry.get(b.id);
          const aReviewed = (aCard?.reviewCount ?? 0) > 0;
          const bReviewed = (bCard?.reviewCount ?? 0) > 0;
          if (aReviewed !== bReviewed) {
            return aReviewed ? -1 : 1;
          }
          if (aReviewed) {
            const aDue = aCard?.fsrsCard.due.getTime() ?? 0;
            const bDue = bCard?.fsrsCard.due.getTime() ?? 0;
            return aDue - bDue;
          }
          const aUpdated = aCard?.updatedAt ?? 0;
          const bUpdated = bCard?.updatedAt ?? 0;
          return aUpdated - bUpdated ||
            (a.frequencyRank ?? Number.MAX_SAFE_INTEGER) -
              (b.frequencyRank ?? Number.MAX_SAFE_INTEGER);
        });
      }

      const entriesById = new Map(entries.map((entry) => [entry.id, entry]));
      return dueSessionIds
        .map((entryId) => entriesById.get(entryId))
        .filter((entry): entry is LexiEntry => entry !== undefined);
    }

    const inScope = entries.filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      if (answeredIds.has(entry.id)) {
        return true;
      }
      if (scope === "saved") {
        return Boolean(card?.saved && !card.mastered);
      }
      return !card?.mastered;
    });

    return inScope.sort(
      (a, b) =>
        (a.frequencyRank ?? Number.MAX_SAFE_INTEGER) -
        (b.frequencyRank ?? Number.MAX_SAFE_INTEGER),
    );
  }, [entries, cardsByEntry, scope, answers, now, dueSessionIds]);

  const questions = useMemo(
    () => queueEntries.map((entry, index) => makeQuestion(entry, index, entries)),
    [queueEntries, entries],
  );

  const selectScope = (nextScope: QuizScope) => {
    const currentScopeIndex = scopes.findIndex((item) => item.id === scope);
    const nextScopeIndex = scopes.findIndex((item) => item.id === nextScope);
    if (currentScopeIndex !== nextScopeIndex) {
      setScopeSlideDirection(
        currentScopeIndex < nextScopeIndex ? "forward" : "backward",
      );
    }
    setScope(nextScope);
    setAnswers({});
    setDueSessionIds(null);
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
  };

  const quizSwipe = useHorizontalSwipe({
    onSwipe: (direction) => {
      const index = scopes.findIndex((item) => item.id === scope);
      const nextIndex =
        direction === "left"
          ? Math.min(scopes.length - 1, index + 1)
          : Math.max(0, index - 1);
      if (nextIndex !== index) {
        selectScope(scopes[nextIndex].id);
      }
    },
  });

  const submitAnswer = async (
    question: QuizQuestion,
    selected: string,
  ) => {
    if (answers[question.entry.id]) {
      return;
    }

    if (scope === "due" && dueSessionIds === null) {
      setDueSessionIds(queueEntries.map((entry) => entry.id));
    }

    const correct = selected === question.correctOptionId;
    setAnswers((current) => ({
      ...current,
      [question.entry.id]: { selected, correct },
    }));

    try {
      await gradeLexiCard(question.entry.id, correct ? "good" : "again");
      await refreshData();
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save this review.",
      );
    }
  };

  return (
    <section className="quiz-view" aria-label="Vocabulary quiz">
      <header className="quiz-header">
        <div>
          <span className="eyebrow">ACTIVE RECALL</span>
          <h1>Quick practice</h1>
        </div>
        <div className="quiz-scope" role="tablist" aria-label="Quiz scope">
          {scopes.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={scope === item.id}
              className={scope === item.id ? "is-active" : ""}
              onClick={() => selectScope(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </header>

      <div
        key={scope}
        className={`quiz-scroller${scopeSlideDirection ? ` scope-slide-in-${scopeSlideDirection}` : ""}`}
        ref={scrollerRef}
        onTouchStart={quizSwipe.onTouchStart}
        onTouchEnd={quizSwipe.onTouchEnd}
      >
        {questions.length === 0 ? (
          <div className="quiz-empty" role="status">
            {scope === "due" ? (
              <>
                <h2>You&apos;re all caught up!</h2>
                <p>Nothing is due right now.</p>
                <button type="button" onClick={() => selectScope("saved")}>
                  Open Saved
                </button>
                <button type="button" onClick={() => selectScope("mixed")}>
                  Open Mixed
                </button>
              </>
            ) : (
              <>
                <h2>{scope === "saved" ? "No saved cards yet" : "No cards available"}</h2>
                <p>Save a few words from your feed to build a practice queue.</p>
              </>
            )}
          </div>
        ) : (
          questions.map((question, index) => {
            const answer = answers[question.entry.id];
            const isListening = question.format === "listening";
            return (
              <article
                className="quiz-card"
                key={question.entry.id}
              >
                <div className="quiz-card__topline">
                  <span className="quiz-format">
                    {formatLabels[question.format]}
                  </span>
                </div>
                <span className="quiz-count">
                  {index + 1} / {questions.length}
                </span>
                <div className="quiz-question">
                  {isListening && (
                    <button
                      type="button"
                      className="quiz-audio-button"
                      onClick={() => {
                        void speakText({ text: question.entry.term }).catch(
                          (reason: unknown) =>
                            setError(
                              reason instanceof Error
                                ? reason.message
                                : "Could not play audio.",
                            ),
                        );
                      }}
                    >
                      <Volume2 size={22} />
                      Play audio
                    </button>
                  )}
                  {question.format === "true-false" ? (
                    <>
                      <span className="quiz-question__label">Is this definition correct?</span>
                      <h2>{question.prompt}</h2>
                    </>
                  ) : (
                    <h2>{question.prompt}</h2>
                  )}
                  {question.hint && (
                    <p className="quiz-question__hint">{question.hint}</p>
                  )}
                </div>

                <div className="quiz-options">
                  {question.options.map((option) => {
                    const isCorrectOption = option.id === question.correctOptionId;
                    const isSelected = answer?.selected === option.id;
                    const resultClass = answer
                      ? isCorrectOption
                        ? "is-correct"
                        : isSelected
                          ? "is-incorrect"
                          : ""
                      : "";
                    return (
                      <button
                        key={option.id}
                        type="button"
                        className={`quiz-option ${resultClass}`}
                        disabled={Boolean(answer)}
                        onClick={() => void submitAnswer(question, option.id)}
                      >
                        <span>{option.label}</span>
                        {answer && isCorrectOption && <CircleCheck size={18} />}
                        {answer && isSelected && !answer.correct && (
                          <CircleX size={18} />
                        )}
                      </button>
                    );
                  })}
                </div>

                {answer && (
                  <div
                    className={`quiz-result${answer.correct ? " is-correct" : " is-incorrect"}`}
                    role="status"
                  >
                    <span className="quiz-result__feedback">
                      <strong>{answer.correct ? "Correct" : "Not quite"}</strong>
                      <span>FSRS · {answer.correct ? "Good" : "Again"}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => openProfile(question.entry.id)}
                    >
                      View Profile ›
                    </button>
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
      {error && (
        <p className="quiz-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
