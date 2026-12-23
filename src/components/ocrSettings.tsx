import { useCallback, useEffect, useState } from "react";
import { Check, Download, Loader2, ScanText, Trash2, X } from "lucide-react";

type Choice = {
    id: OcrEngine;
    name: string;
    /** What you get, in a line. */
    about: string;
};

const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024 / 1024))} MB`;

/**
 * Which reader "Copy text from screen" uses. One ships with Volt; two better
 * ones are downloaded on request; the last hands the snip to the AI already
 * set up for chat.
 */
export default function OcrSettings() {
    const [state, setState] = useState<OcrState | null>(null);
    const [progress, setProgress] = useState<{ pack: OcrPack; done: number; total: number } | null>(null);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        // A download may already be running: this page is made anew each time
        // Settings is opened, and a download carries on while Volt is hidden.
        window.ocr.state().then(now => {
            setState(now);
            if (now.installing) setProgress(now.installing);
        });
        const offProgress = window.ocr.onDownloadProgress(setProgress);
        // The end of a download is heard here, not from the call that began
        // it: that call may have been made by a page that's gone since.
        const offFinished = window.ocr.onDownloadFinished(result => {
            setProgress(null);
            setState(result.state);
            if (!result.ok && result.detail !== "Download cancelled.") setProblem(result.detail ?? "The download failed.");
        });
        return () => { offProgress(); offFinished(); };
    }, []);

    const choose = useCallback(async (engine: OcrEngine) => {
        setProblem(null);
        setState(await window.ocr.setEngine(engine));
    }, []);

    const download = useCallback(async (pack: OcrPack) => {
        setProblem(null);
        setProgress({ pack, done: 0, total: 0 });
        const result = await window.ocr.install(pack);
        // Refused before it began (another one is running): nothing was
        // started, so no "finished" follows to clear this.
        if (!result.ok && result.detail === "Another download is already running.") {
            setState(result.state);
            setProgress(result.state.installing);
        }
    }, []);

    const remove = useCallback(async (pack: OcrPack) => {
        setProblem(null);
        setState(await window.ocr.remove(pack));
    }, []);

    if (!state) return null;

    const choices: Choice[] = [
        { id: "tesseract", name: "Standard", about: "Built in. Reads ordinary text and most code well, in about half a second." },
        { id: "ppocr-small", name: "Better", about: "More accurate on code and symbols, and just as quick." },
        { id: "ppocr-medium", name: "Best", about: "The most accurate on this computer. Quick with a graphics card, a couple of seconds without one." },
        {
            id: "ai",
            name: state.ai.available ? `AI (${state.ai.label})` : "AI",
            about: !state.ai.available
                ? "Set up Claude or Codex under AI to use this."
                : state.ai.paid
                    ? "The most accurate of all. A few seconds per snip, each one charged to your API key, and the snip is sent to the AI."
                    : "The most accurate of all. A few seconds per snip, and the snip is sent to the AI.",
        },
    ];

    return (
        <div data-setting="text-recognition" className="rounded-xl bg-fill-025 border border-line-050 px-4 py-3.5">
            <div className="flex gap-3 items-start">
                <ScanText size={15} strokeWidth={1.7} className="shrink-0 mt-px text-tone-300" />
                <div className="min-w-0">
                    <h3 className="text-12.5 font-medium tracking-tight text-tone-850">Text from Screen</h3>
                    <p className="text-11 text-tone-400 leading-relaxed mt-0.5">
                        What reads the text when you snip part of the screen. Any snip can be re-read by AI from its card.
                    </p>
                </div>
            </div>

            <div className="mt-3 space-y-1">
                {choices.map(choice => {
                    const pack = choice.id === "ppocr-small" || choice.id === "ppocr-medium" ? choice.id : null;
                    const info = pack ? state.packs[pack] : null;
                    const usable = pack ? !!info?.installed : choice.id === "ai" ? state.ai.available : true;
                    const selected = state.engine === choice.id;
                    const downloading = !!pack && progress?.pack === pack;
                    const fraction = downloading && progress!.total ? progress!.done / progress!.total : 0;
                    return (
                        <div
                            key={choice.id}
                            className={`flex items-center gap-3 px-3 py-2 rounded-lg border transition-colors ${
                                selected ? "bg-fill-060 border-line-090" : "border-transparent hover:bg-fill-040"
                            }`}
                        >
                            <button
                                onClick={() => usable && choose(choice.id)}
                                disabled={!usable}
                                aria-pressed={selected}
                                className={`flex-1 min-w-0 flex items-center gap-3 text-left ${usable ? "cursor-pointer" : "cursor-default"}`}
                            >
                                <span className={`shrink-0 w-3.5 h-3.5 rounded-full border flex items-center justify-center ${
                                    selected ? "border-ink bg-ink" : usable ? "border-tone-350" : "border-tone-220"
                                }`}>
                                    {selected && <Check size={9} strokeWidth={3} className="text-surface" />}
                                </span>
                                <span className="min-w-0">
                                    <span className={`block text-12 font-medium ${usable ? "text-tone-800" : "text-tone-450"}`}>{choice.name}</span>
                                    <span className="block text-11 text-tone-400 leading-relaxed">{choice.about}</span>
                                    {downloading && (
                                        <span className="mt-1.5 flex items-center gap-2">
                                            <span className="flex-1 h-1 rounded-full bg-fill-150 overflow-hidden">
                                                <span className="block h-full rounded-full bg-ink/75 transition-[width] duration-150" style={{ width: `${Math.round(fraction * 100)}%` }} />
                                            </span>
                                            <span className="shrink-0 text-10.5 text-tone-400 tabular-nums">
                                                {progress!.total ? `${megabytes(progress!.done)} of ${megabytes(progress!.total)}` : "Starting"}
                                            </span>
                                        </span>
                                    )}
                                </span>
                            </button>

                            {pack && info && !info.installed && !downloading && (
                                <button
                                    onClick={() => download(pack)}
                                    disabled={progress !== null}
                                    className="shrink-0 flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-line-080 text-11 text-tone-550 hover:text-tone-850 hover:bg-fill-050 disabled:opacity-40 transition-colors cursor-pointer"
                                >
                                    <Download size={11} />
                                    {megabytes(info.downloadBytes)}
                                </button>
                            )}
                            {downloading && (
                                <button
                                    onClick={() => window.ocr.cancelInstall()}
                                    title="Cancel the download"
                                    aria-label="Cancel the download"
                                    className="shrink-0 flex items-center justify-center w-7 h-7 rounded-md text-tone-400 hover:text-tone-800 hover:bg-fill-060 transition-colors cursor-pointer"
                                >
                                    {progress!.total ? <X size={12} /> : <Loader2 size={12} className="animate-spin" />}
                                </button>
                            )}
                            {pack && info?.installed && (
                                <button
                                    onClick={() => remove(pack)}
                                    title={`Delete this download (${megabytes(info.totalBytes)})`}
                                    aria-label="Delete this download"
                                    className="shrink-0 flex items-center justify-center w-7 h-7 rounded-md text-tone-300 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                                >
                                    <Trash2 size={12} />
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
            {problem && <p className="mt-2 text-11 text-amber-300/80">{problem}</p>}
        </div>
    );
}
