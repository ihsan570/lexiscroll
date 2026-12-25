import { useEffect, useId, useRef, useState } from "react";

const widgetScriptUrl = "https://youglish.com/public/emb/widget.js";

interface YouGlishFetchEvent {
  totalResult: number;
}

interface YouGlishWidgetOptions {
  width: number;
  height: number;
  autoStart: number;
  components: number;
  backgroundColor: string;
  textColor: string;
  linkColor: string;
  titleColor: string;
  captionColor: string;
  panelsBackgroundColor: string;
  events: {
    onFetchDone: (event: YouGlishFetchEvent) => void;
    onError: (event: unknown) => void;
  };
}

interface YouGlishWidgetInstance {
  fetch: (query: string, language: string) => void;
  close: () => void;
}

interface YouGlishApi {
  Widget: new (
    containerId: string,
    options: YouGlishWidgetOptions,
  ) => YouGlishWidgetInstance;
}

declare global {
  interface Window {
    YG?: YouGlishApi;
    onYouglishAPIReady?: () => void;
  }
}

type WidgetStatus = "loading" | "ready" | "error";

interface WidgetState {
  term: string;
  status: WidgetStatus;
}

let apiLoadPromise: Promise<void> | null = null;

function loadYouGlishApi(): Promise<void> {
  if (window.YG?.Widget) {
    return Promise.resolve();
  }
  if (apiLoadPromise) {
    return apiLoadPromise;
  }

  apiLoadPromise = new Promise<void>((resolve, reject) => {
    const existingScript = Array.from(document.scripts).find(
      (script) => script.src === widgetScriptUrl,
    );
    const script = existingScript ?? document.createElement("script");
    const previousReady = window.onYouglishAPIReady;
    let settled = false;
    let timeout = 0;

    const cleanup = () => {
      window.clearTimeout(timeout);
      script.removeEventListener("load", handleLoad);
      script.removeEventListener("error", handleError);
      if (window.onYouglishAPIReady === handleReady) {
        window.onYouglishAPIReady = previousReady;
      }
    };

    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(error);
    };

    const handleReady = () => {
      if (settled) {
        return;
      }
      try {
        previousReady?.();
      } finally {
        if (window.YG?.Widget) {
          settled = true;
          cleanup();
          resolve();
        } else {
          fail(new Error("YouGlish loaded without its widget API."));
        }
      }
    };

    const handleLoad = () => {
      if (window.YG?.Widget && !settled) {
        settled = true;
        cleanup();
        resolve();
      }
    };

    const handleError = () => {
      fail(new Error("Could not load the YouGlish widget script."));
    };

    window.onYouglishAPIReady = handleReady;
    script.addEventListener("load", handleLoad, { once: true });
    script.addEventListener("error", handleError, { once: true });
    timeout = window.setTimeout(
      () => fail(new Error("Timed out loading the YouGlish widget script.")),
      15_000,
    );

    if (existingScript) {
      if (window.YG?.Widget) {
        handleLoad();
      }
    } else {
      script.src = widgetScriptUrl;
      script.async = true;
      document.head.appendChild(script);
    }
  }).catch((error: unknown) => {
    apiLoadPromise = null;
    throw error;
  });

  return apiLoadPromise;
}

interface YouGlishWidgetProps {
  term: string;
}

export default function YouGlishWidget({ term }: YouGlishWidgetProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerId = `youglish-widget-${useId().replace(/:/g, "")}`;
  const [widgetState, setWidgetState] = useState<WidgetState>({
    term,
    status: "loading",
  });
  const status =
    widgetState.term === term ? widgetState.status : "loading";
  const externalUrl = `https://youglish.com/pronounce/${encodeURIComponent(term)}/english`;

  useEffect(() => {
    let active = true;
    let widget: YouGlishWidgetInstance | null = null;
    let fetchTimer = 0;
    let resizeTimer = 0;
    let initFrame = 0;
    let generation = 0;
    let lastWidth = 0;
    const container = wrapperRef.current;
    if (!container) {
      return;
    }

    const createTarget = () => {
      container.replaceChildren();
      const target = document.createElement("div");
      target.id = containerId;
      target.className = "youglish-widget__target";
      container.appendChild(target);
    };

    const closeWidget = () => {
      if (!widget) {
        return;
      }
      try {
        widget.close();
      } catch (error) {
        console.error("Could not close the YouGlish widget cleanly:", error);
      }
      widget = null;
    };

    const initializeWidget = () => {
      window.cancelAnimationFrame(initFrame);
      initFrame = window.requestAnimationFrame(() => {
        initFrame = 0;
        const currentContainer = wrapperRef.current;
        if (!active || !currentContainer || !window.YG?.Widget) {
          return;
        }

        const measuredWidth =
          currentContainer.getBoundingClientRect().width;
        const width = Math.max(measuredWidth, 280);
        const height = Math.max(currentContainer.clientHeight, 200);
        const widthThreshold = Math.max(12, lastWidth * 0.04);
        if (lastWidth > 0 && Math.abs(width - lastWidth) < widthThreshold) {
          return;
        }

        generation += 1;
        const widgetGeneration = generation;
        window.clearTimeout(fetchTimer);
        closeWidget();
        createTarget();
        const target = document.getElementById(containerId);
        if (!target || !currentContainer.contains(target)) {
          console.error(
            `YouGlish widget container "${containerId}" is not mounted.`,
          );
          setWidgetState({ term, status: "error" });
          return;
        }

        try {
          const mountedWidget = new window.YG.Widget(containerId, {
            width,
            height,
            autoStart: 0,
            components: 4 + 8 + 16 + 64,
            backgroundColor: "#0a0a0a",
            textColor: "#e5e7eb",
            linkColor: "#a3e635",
            titleColor: "#ffffff",
            captionColor: "#e5e7eb",
            panelsBackgroundColor: "#0a0a0a",
            events: {
              onFetchDone: (event) => {
                if (active && widgetGeneration === generation) {
                  setWidgetState({
                    term,
                    status: event.totalResult > 0 ? "ready" : "error",
                  });
                }
              },
              onError: (error) => {
                if (active && widgetGeneration === generation) {
                  console.error("YouGlish widget error:", error);
                  setWidgetState({ term, status: "error" });
                }
              },
            },
          });
          widget = mountedWidget;
          lastWidth = width;
          setWidgetState({ term, status: "loading" });

          fetchTimer = window.setTimeout(() => {
            if (!active || widgetGeneration !== generation) {
              return;
            }
            const currentTarget = document.getElementById(containerId);
            if (!currentTarget || !currentContainer.contains(currentTarget)) {
              console.error(
                `YouGlish widget container "${containerId}" is no longer mounted.`,
              );
              setWidgetState({ term, status: "error" });
              return;
            }
            try {
              setWidgetState({ term, status: "ready" });
              mountedWidget.fetch(term, "english");
            } catch (error) {
              console.error("Could not fetch YouGlish examples:", error);
              setWidgetState({ term, status: "error" });
            }
          }, 0);
        } catch (error) {
          console.error("Could not initialize the YouGlish widget:", error);
          setWidgetState({ term, status: "error" });
        }
      });
    };

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const currentContainer = wrapperRef.current;
            if (!active || !currentContainer || lastWidth === 0) {
              return;
            }
            const nextWidth = Math.max(
              currentContainer.getBoundingClientRect().width,
              280,
            );
            if (Math.abs(nextWidth - lastWidth) < Math.max(12, lastWidth * 0.04)) {
              return;
            }
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(initializeWidget, 250);
          });
    resizeObserver?.observe(container);

    loadYouGlishApi()
      .then(() => {
        if (active) {
          initializeWidget();
        }
      })
      .catch((error: unknown) => {
        if (active) {
          console.error("Could not initialize the YouGlish widget:", error);
          setWidgetState({ term, status: "error" });
        }
      });

    return () => {
      active = false;
      generation += 1;
      resizeObserver?.disconnect();
      window.clearTimeout(resizeTimer);
      window.clearTimeout(fetchTimer);
      window.cancelAnimationFrame(initFrame);
      closeWidget();
      container.replaceChildren();
    };
  }, [containerId, term]);

  return (
    <div className="youglish-widget">
      <div
        className="youglish-widget__container"
        ref={wrapperRef}
        aria-label={`YouGlish examples for ${term}`}
      />
      {status === "loading" && (
        <div className="youglish-widget__status" role="status">
          <span className="loading-dot" />
          <p>Loading real-world examples…</p>
        </div>
      )}
      {status === "error" && (
        <p className="youglish-widget__status" role="status">
          YouGlish examples could not be loaded.
        </p>
      )}
      <div className="youglish-widget__footer">
        <a
          className="youglish-widget__fallback"
          href={externalUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open in YouGlish
        </a>
        <span>Powered by YouGlish.com</span>
      </div>
    </div>
  );
}
