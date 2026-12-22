import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext, useSearchParams, useNavigate } from "react-router";
import { ClipboardList, ClipboardX, Copy, CornerDownLeft, File as FileIcon, Files, Image as ImageIcon, Link2, Pin, PinOff, StickyNote, Text, Trash2 } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu.tsx";
import { useEscapeBarrier } from "@/hooks/useEscape.ts";
import type { MainLayoutContext } from "@/pages/mainPage.tsx";
import type { ClipDetail, ClipItem } from "@/interfaces/clipboard.ts";

const URL_LIKE = /^(https?:\/\/|www\.)\S+$/i;

/** "now", "5m", "3h", "Yesterday", then a date: how long ago something was copied. */
function ago(at: number, now: number): string {
    const minutes = Math.floor((now - at) / 60000);
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    if (hours < 48) return "Yesterday";
    return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function fileSize(bytes: number): string {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1) || path;

/** What a row says: the text itself, an image's size, or the copied files' names. */
function rowLabel(item: ClipItem): string {
    if (item.kind === "text") return oneLine(item.preview);
    if (item.kind === "image") return `Image · ${item.width} × ${item.height}`;
    const first = baseName(item.paths[0]);
    return item.paths.length === 1 ? first : `${first} and ${item.paths.length - 1} more`;
}

function Key({ children }: { children: React.ReactNode }) {
    return (
        <kbd className="inline-flex items-center justify-center h-4.5 min-w-4.5 px-1 rounded bg-fill-080 border border-line-070 text-10 text-tone-500 font-sans">
            {children}
        </kbd>
    );
}

function Hint({ keys, label }: { keys: React.ReactNode[]; label: string }) {
    return (
        <span className="flex items-center gap-1 text-10.5 text-tone-350 whitespace-nowrap">
            {keys.map((key, index) => <Key key={index}>{key}</Key>)}
            <span className="ml-0.5">{label}</span>
        </span>
    );
}

function EmptyState({ icon: Icon, title, hint, children }: {
    icon: typeof ClipboardList;
    title: string;
    hint: string;
    children?: React.ReactNode;
}) {
    return (
        <div className="flex-1 flex flex-col items-center justify-center select-none px-8 text-center">
            <div className="w-16 h-16 mb-4 rounded-xl bg-fill-030 border border-line-060 flex items-center justify-center">
                <Icon className="w-7 h-7 text-tone-300" strokeWidth={1.5} />
            </div>
            <div className="text-13 font-medium text-tone-500">{title}</div>
            <div className="text-11 text-tone-300 mt-1 max-w-80 leading-relaxed">{hint}</div>
            {children}
        </div>
    );
}

/**
 * Clipboard history: everything copied lately, searchable from the same box
 * as the rest of Volt. Enter pastes into the window Volt was opened over.
 */
export default function ClipboardPage() {
    const [searchParams] = useSearchParams();
    const query = searchParams.get("query") || "";
    const navigate = useNavigate();
    const { clearQuery } = useOutletContext<MainLayoutContext>();

    const [items, setItems] = useState<ClipItem[]>([]);
    const [enabled, setEnabled] = useState(true);
    const [loaded, setLoaded] = useState(false);
    const [focusedIndex, setFocusedIndex] = useState(0);
    const [detail, setDetail] = useState<ClipDetail | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const rowRefs = useRef<(HTMLElement | null)[]>([]);
    const scrollRef = useRef<HTMLDivElement>(null);

    // A new filter starts from its first match.
    const [focusedQuery, setFocusedQuery] = useState(query);
    if (focusedQuery !== query) {
        setFocusedQuery(query);
        setFocusedIndex(0);
    }

    const refresh = useCallback(async () => {
        const result = await window.clips.list(query);
        setItems(result.items);
        setEnabled(result.enabled);
        setLoaded(true);
        setNow(Date.now());
    }, [query]);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- loading the list is the effect
        refresh();
        return window.clips.onChanged(refresh);
    }, [refresh]);

    const index = Math.min(focusedIndex, Math.max(0, items.length - 1));
    const current: ClipItem | undefined = items[index];
    const currentId = current?.id;

    // The full text or image of the highlighted row, a beat behind the
    // highlight so holding an arrow key doesn't fetch every row it passes.
    useEffect(() => {
        if (!currentId) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            const found = await window.clips.detail(currentId);
            if (!cancelled) setDetail(found);
        }, 60);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [currentId]);
    const shown = detail && detail.id === currentId ? detail : null;

    useEffect(() => {
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        const row = rowRefs.current[index];
        if (!viewport || !row) return;
        const box = viewport.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        if (rect.bottom > box.bottom) viewport.scrollTop += rect.bottom - box.bottom;
        else if (rect.top < box.top) viewport.scrollTop -= box.top - rect.top;
    }, [index]);

    const paste = useCallback((item: ClipItem) => {
        window.clips.use(item.id, true);
        clearQuery();
    }, [clearQuery]);

    const copy = useCallback(async (item: ClipItem) => {
        const done = await window.clips.use(item.id, false);
        window.electron.notify(done ? "Copied" : "Couldn't copy", done ? rowLabel(item).slice(0, 80) : "It may have been moved or deleted since.");
    }, []);

    const togglePin = useCallback((item: ClipItem) => window.clips.setPinned(item.id, !item.pinned), []);

    /** Keeps a copied piece of text for good, named after how it starts. */
    const saveAsSnippet = useCallback(async (item: ClipItem) => {
        const detail = await window.clips.detail(item.id);
        if (detail?.kind !== "text") return;
        const name = oneLine(detail.text).slice(0, 40) || "Snippet";
        const saved = await window.snippets.save({ name, text: detail.text });
        window.electron.notify(
            saved ? "Saved as a snippet" : "Couldn't save it",
            saved ? "Rename it in Settings → Snippets." : "It may be too long for a snippet.",
        );
    }, []);
    const remove = useCallback((item: ClipItem) => window.clips.remove(item.id), []);

    useEscapeBarrier(menuOpen);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (menuOpen || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setFocusedIndex(Math.min(index + 1, Math.max(0, items.length - 1)));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setFocusedIndex(Math.max(index - 1, 0));
            } else if (!current) {
                return;
            } else if (e.key === "Enter") {
                e.preventDefault();
                if (e.ctrlKey) copy(current);
                else paste(current);
            } else if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
                e.preventDefault();
                togglePin(current);
            } else if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") {
                e.preventDefault();
                remove(current);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [menuOpen, index, items.length, current, copy, paste, togglePin, remove]);

    const pinnedCount = useMemo(() => items.filter(item => item.pinned).length, [items]);

    if (!loaded) return <div className="flex-1 min-h-0" aria-hidden />;

    if (!enabled && items.length === 0) {
        return (
            <EmptyState icon={ClipboardX} title="Clipboard history is off" hint="Turn it on and Volt will remember the text and images you copy, so you can paste them again later.">
                <button
                    onClick={() => window.clips.setEnabled(true)}
                    className="mt-4 h-7 px-3 rounded-lg bg-fill-100 hover:bg-fill-150 border border-line-070 text-12 text-tone-800 cursor-pointer transition-colors"
                >
                    Turn on
                </button>
            </EmptyState>
        );
    }

    if (items.length === 0) {
        return query.trim()
            ? <EmptyState icon={ClipboardList} title="Nothing copied matches" hint="Try a different word, or clear the search to see everything." />
            : <EmptyState icon={ClipboardList} title="Nothing copied yet" hint="Copy some text or an image in any app and it will show up here." />;
    }

    return (
        <div className="flex flex-col flex-1 min-h-0 w-full">
            <div className="flex flex-1 min-h-0 w-full">
                <ScrollArea ref={scrollRef} className="flex-1 min-w-0 pl-5 pr-3">
                    {items.map((item, itemIndex) => {
                        const highlighted = itemIndex === index;
                        const label = rowLabel(item);
                        const Icon = item.kind === "image" ? ImageIcon
                            : item.kind === "files" ? (item.paths.length > 1 ? Files : FileIcon)
                                : URL_LIKE.test(label) ? Link2 : Text;
                        const thumbnail = item.kind !== "text" ? item.thumbnail : null;
                        return (
                            <div key={item.id} ref={el => { rowRefs.current[itemIndex] = el; }}>
                                {/* The line between what you pinned and what merely happened. */}
                                {itemIndex === pinnedCount && pinnedCount > 0 && <div className="my-1.5 border-t border-line-050" />}
                                <ContextMenu onOpenChange={setMenuOpen}>
                                    <ContextMenuTrigger>
                                        <button
                                            onClick={() => setFocusedIndex(itemIndex)}
                                            onDoubleClick={() => paste(item)}
                                            tabIndex={-1}
                                            className={`cursor-pointer flex items-center gap-2.5 py-2 px-3 rounded-lg select-none transition-colors duration-150 w-full text-left hover:bg-fill-100 ${highlighted ? "bg-fill-100" : "bg-transparent"}`}
                                        >
                                            {thumbnail
                                                ? <img src={thumbnail} alt="" className="shrink-0 h-6 w-9 object-cover rounded border border-line-070" />
                                                : <Icon size={18} strokeWidth={1.75} className="shrink-0 text-tone-400" />}
                                            <span className="flex-1 min-w-0 truncate text-13 text-tone-800 leading-normal">{label}</span>
                                            {item.pinned && <Pin size={11} className="shrink-0 text-tone-350" />}
                                            <span className="shrink-0 text-11 text-tone-300 tabular-nums">{ago(item.at, now)}</span>
                                        </button>
                                    </ContextMenuTrigger>
                                    <ContextMenuContent>
                                        <ContextMenuItem onClick={() => paste(item)}><CornerDownLeft /> Paste</ContextMenuItem>
                                        <ContextMenuItem onClick={() => copy(item)}><Copy /> Copy</ContextMenuItem>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem onClick={() => togglePin(item)}>
                                            {item.pinned ? <PinOff /> : <Pin />}
                                            {item.pinned ? "Unpin" : "Pin"}
                                        </ContextMenuItem>
                                        {item.kind === "text" && (
                                            <ContextMenuItem onClick={() => saveAsSnippet(item)}><StickyNote /> Save as snippet</ContextMenuItem>
                                        )}
                                        <ContextMenuItem onClick={() => remove(item)}><Trash2 /> Delete</ContextMenuItem>
                                        <ContextMenuSeparator />
                                        <ContextMenuItem variant="destructive" onClick={() => window.clips.clear(false)}>
                                            <Trash2 /> Clear everything unpinned
                                        </ContextMenuItem>
                                    </ContextMenuContent>
                                </ContextMenu>
                            </div>
                        );
                    })}
                </ScrollArea>

                <aside className="w-[46%] shrink-0 border-l border-line-070 flex flex-col min-h-0">
                    <ScrollArea className="flex-1 min-h-0">
                        <div className="p-4">
                            {current && current.kind !== "text" ? (
                                <>
                                    {/* A copied picture file is shown as the picture; other files only by name. */}
                                    {(current.kind === "image" || current.thumbnail) && (
                                        <div className="rounded-xl border border-line-070 bg-fill-030 flex items-center justify-center p-3 min-h-40">
                                            {shown && shown.kind !== "text" && shown.image
                                                ? <img src={shown.image} alt="" className="max-w-full max-h-70 object-contain rounded-md" />
                                                : current.thumbnail
                                                    ? <img src={current.thumbnail} alt="" className="max-w-full max-h-70 object-contain rounded-md opacity-70" />
                                                    : <ImageIcon size={40} strokeWidth={1.25} className="text-tone-300" />}
                                        </div>
                                    )}
                                    {current.kind === "files" && (
                                        <ul className={`space-y-1 ${current.thumbnail ? "mt-3" : ""}`}>
                                            {current.paths.map(path => (
                                                <li key={path} className="text-11.5 leading-relaxed break-all select-text">
                                                    <span className="text-tone-750">{baseName(path)}</span>
                                                    <span className="block text-tone-350">{path}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </>
                            ) : current ? (
                                <pre className="whitespace-pre-wrap break-words font-mono text-11.5 leading-relaxed text-tone-700 select-text">
                                    {shown?.kind === "text" ? shown.text : current.preview}
                                </pre>
                            ) : null}
                        </div>
                    </ScrollArea>
                    {current && (
                        <div className="shrink-0 px-4 py-2 border-t border-line-050 text-10.5 text-tone-350 flex flex-wrap gap-x-3 gap-y-0.5">
                            {current.kind === "text" ? (
                                <>
                                    <span>{current.length.toLocaleString()} characters</span>
                                    {shown?.kind === "text" && <span>{shown.text.split(/\r?\n/).length.toLocaleString()} lines</span>}
                                </>
                            ) : current.kind === "image" ? (
                                <>
                                    <span>{current.width} × {current.height}</span>
                                    <span>{fileSize(current.bytes)}</span>
                                </>
                            ) : (
                                <span>{current.paths.length === 1 ? "1 file" : `${current.paths.length} files`}</span>
                            )}
                            <span className="ml-auto">{new Date(current.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}</span>
                        </div>
                    )}
                </aside>
            </div>

            <div className="shrink-0 flex items-center gap-4 px-5 py-1.5 border-t border-line-050">
                <Hint keys={["Enter"]} label="Paste" />
                <Hint keys={["Ctrl", "Enter"]} label="Copy" />
                <Hint keys={["Ctrl", "P"]} label={current?.pinned ? "Unpin" : "Pin"} />
                <Hint keys={["Ctrl", "D"]} label="Delete" />
                {!enabled && (
                    <button onClick={() => navigate("/settings?section=settings")} className="ml-auto text-10.5 text-tone-400 hover:text-tone-700 cursor-pointer">
                        History is off. Nothing new is being saved
                    </button>
                )}
            </div>
        </div>
    );
}
