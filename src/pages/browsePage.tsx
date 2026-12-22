import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { ArrowUp, ChevronLeft, ChevronRight, File as FileIcon, Folder, FolderX, HardDrive } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "@/components/ui/context-menu.tsx";
import PreviewPane from "@/components/previewPane.tsx";
import { previewActions, type PreviewActionId } from "@/components/previewActions.ts";
import { useFileIcons } from "@/hooks/useFileIcons.ts";
import { useEscapeBarrier } from "@/hooks/useEscape.ts";
import { matchesCombo } from "@/data/keybindings.ts";
import { getBinding } from "@/hooks/useKeybindings.ts";
import type { MainLayoutContext } from "@/pages/mainPage.tsx";
import type { FolderListing } from "@/interfaces/browse.ts";
import type { SearchQueryT } from "@/interfaces/searchQuery.ts";

// More rows than anyone reads. Past this, typing a few letters is the way in.
const MAX_ROWS = 400;

const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function Key({ children }: { children: React.ReactNode }) {
    return (
        <kbd className="inline-flex items-center justify-center h-4.5 min-w-4.5 px-1 rounded bg-fill-080 border border-line-070 text-10 text-tone-500 font-sans">
            {children}
        </kbd>
    );
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
    return (
        <span className="flex items-center gap-1 text-10.5 text-tone-350 whitespace-nowrap">
            {keys.map(key => <Key key={key}>{key}</Key>)}
            <span className="ml-0.5">{label}</span>
        </span>
    );
}

function BarButton({ label, disabled, onClick, children }: {
    label: string;
    disabled: boolean;
    onClick: () => void;
    children: React.ReactNode;
}) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            title={label}
            aria-label={label}
            tabIndex={-1}
            className="flex items-center justify-center w-6 h-6 rounded-md text-tone-450 hover:text-tone-800 hover:bg-fill-080 disabled:opacity-30 disabled:pointer-events-none transition-colors cursor-pointer"
        >
            {children}
        </button>
    );
}

/**
 * A folder, looked around in without leaving Volt. Opened from any folder
 * result; the search box filters what's in the folder you're standing in.
 */
function Browser({ start }: { start: string }) {
    const { query, clearQuery } = useOutletContext<MainLayoutContext>();
    // Where you've been, and where in that you are: back and forward walk it.
    const [trail, setTrail] = useState({ stack: [start], at: 0 });
    const current = trail.stack[trail.at];
    const [loaded, setLoaded] = useState<{ for: string; listing: FolderListing } | null>(null);
    const [focusedIndex, setFocusedIndex] = useState(0);
    const [menuOpen, setMenuOpen] = useState(false);
    const [showPreview, setShowPreview] = useState(false);
    // The entry to land on once a folder's contents arrive: going up or back
    // highlights the folder you just came out of.
    const landOn = useRef<string | null>(null);
    const rowRefs = useRef<(HTMLElement | null)[]>([]);
    const scrollRef = useRef<HTMLDivElement>(null);
    const crumbsRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        window.electronStore.get("previewPane").then((saved: unknown) => setShowPreview(saved === true || saved === "true"));
    }, []);

    useEffect(() => {
        let cancelled = false;
        window.file.listFolder(current).then(listing => {
            if (cancelled) return;
            const wanted = landOn.current;
            landOn.current = null;
            const at = wanted ? listing.entries.findIndex(entry => samePath(entry.path, wanted)) : -1;
            setLoaded({ for: current, listing });
            setFocusedIndex(Math.max(0, at));
        });
        return () => { cancelled = true; };
    }, [current]);

    // A stale list stays on screen while the next one loads, but isn't acted on.
    const ready = loaded?.for === current;
    const listing = loaded?.listing ?? null;

    const typed = query.trim().toLowerCase();
    // A new filter starts from its first match.
    const [focusedFor, setFocusedFor] = useState(typed);
    if (focusedFor !== typed) {
        setFocusedFor(typed);
        setFocusedIndex(0);
    }

    const matches = useMemo(() => {
        const entries = listing?.entries ?? [];
        if (!typed) return entries;
        const starts = [];
        const contains = [];
        for (const entry of entries) {
            const at = entry.name.toLowerCase().indexOf(typed);
            if (at === 0) starts.push(entry);
            else if (at > 0) contains.push(entry);
        }
        return [...starts, ...contains];
    }, [listing, typed]);
    const rows = useMemo(() => matches.slice(0, MAX_ROWS), [matches]);
    const iconFor = useFileIcons(rows as SearchQueryT[]);

    const index = Math.min(focusedIndex, Math.max(0, rows.length - 1));
    const highlighted = rows[index] as SearchQueryT | undefined;

    const go = useCallback((path: string, comingFrom?: string) => {
        landOn.current = comingFrom ?? null;
        setTrail(t => ({ stack: [...t.stack.slice(0, t.at + 1), path], at: t.at + 1 }));
        clearQuery();
    }, [clearQuery]);

    const step = useCallback((by: 1 | -1) => {
        setTrail(t => {
            const at = t.at + by;
            if (at < 0 || at >= t.stack.length) return t;
            landOn.current = t.stack[t.at];
            return { ...t, at };
        });
        clearQuery();
    }, [clearQuery]);

    const parent = ready ? listing?.parent ?? null : null;
    const up = useCallback(() => {
        if (parent !== null) go(parent, current);
    }, [parent, go, current]);

    /** What Enter does: into a folder, or open a file the usual way. */
    const enter = useCallback((entry: SearchQueryT) => {
        if (!entry.path) return;
        if (entry.type === "folder") go(entry.path);
        else window.file.openPath(entry.path);
    }, [go]);

    const runAction = useCallback((id: PreviewActionId, entry: SearchQueryT) => {
        const path = entry.path ?? "";
        switch (id) {
            case "open": window.file.openPath(path); break;
            case "browse": go(path); break;
            case "openWith": window.file.openFileWith(path); break;
            case "location": window.file.openInExplorer(path); break;
            case "copyPath": navigator.clipboard.writeText(path); break;
            case "copyFile": window.file.copyFileToClipboard(path); break;
        }
    }, [go]);

    useEscapeBarrier(menuOpen);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (menuOpen || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
            if (matchesCombo(e, getBinding("toggle-preview"))) {
                e.preventDefault();
                setShowPreview(open => {
                    window.electronStore.set("previewPane", !open);
                    return !open;
                });
                return;
            }
            if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp")) {
                e.preventDefault();
                if (e.key === "ArrowUp") up();
                else step(e.key === "ArrowLeft" ? -1 : 1);
                return;
            }
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setFocusedIndex(Math.min(index + 1, Math.max(0, rows.length - 1)));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setFocusedIndex(Math.max(index - 1, 0));
            } else if (e.key === "Backspace" && !query) {
                // Nothing left to delete, so it means what it does in Explorer.
                // Not while held, though: clearing the filter with a long
                // press would carry on up through the folders above.
                e.preventDefault();
                if (!e.repeat) up();
            } else if (!query && e.key === "ArrowLeft") {
                // With an empty box the caret has nowhere to go, so the
                // arrows walk the tree instead.
                e.preventDefault();
                up();
            } else if (!ready || !highlighted) {
                return;
            } else if (!query && e.key === "ArrowRight" && highlighted.type === "folder") {
                e.preventDefault();
                enter(highlighted);
            } else if (e.key === "Enter") {
                e.preventDefault();
                // Ctrl skips the browser: the real thing, in Explorer or its own app.
                if (e.ctrlKey && highlighted.path) window.file.openPath(highlighted.path);
                else enter(highlighted);
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [menuOpen, index, rows.length, query, ready, highlighted, enter, up, step]);

    useEffect(() => {
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        const row = rowRefs.current[index];
        if (!viewport || !row) return;
        const box = viewport.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        if (rect.bottom > box.bottom) viewport.scrollTop += rect.bottom - box.bottom;
        else if (rect.top < box.top) viewport.scrollTop -= box.top - rect.top;
    }, [index, loaded]);

    // A deep path is read from its end: keep the folder you're in visible.
    useEffect(() => {
        const bar = crumbsRef.current;
        if (bar) bar.scrollLeft = bar.scrollWidth;
    }, [loaded]);

    const crumbs = listing?.crumbs ?? [];
    const count = listing ? (typed ? `${matches.length.toLocaleString()} of ${listing.entries.length.toLocaleString()}` : `${listing.total.toLocaleString()} ${listing.total === 1 ? "item" : "items"}`) : "";

    return (
        <div className="flex flex-col flex-1 min-h-0 w-full">
            <div className="shrink-0 flex items-center gap-1 px-5 pb-1.5">
                <BarButton label="Back (Alt + Left)" disabled={trail.at === 0} onClick={() => step(-1)}><ChevronLeft size={15} /></BarButton>
                <BarButton label="Forward (Alt + Right)" disabled={trail.at >= trail.stack.length - 1} onClick={() => step(1)}><ChevronRight size={15} /></BarButton>
                <BarButton label="Up a folder (Backspace)" disabled={parent === null} onClick={up}><ArrowUp size={14} /></BarButton>
                <div ref={crumbsRef} className="flex-1 min-w-0 flex items-center gap-0.5 ml-1.5 overflow-hidden whitespace-nowrap">
                    {crumbs.map((crumb, crumbIndex) => {
                        const last = crumbIndex === crumbs.length - 1;
                        return (
                            <Fragment key={crumb.path || "this-pc"}>
                                {crumbIndex > 0 && <ChevronRight size={11} className="shrink-0 text-tone-250" />}
                                <button
                                    onClick={() => { if (!last) go(crumb.path, crumbs[crumbIndex + 1]?.path); }}
                                    tabIndex={-1}
                                    className={`shrink-0 px-1.5 h-6 rounded-md text-12 transition-colors ${last ? "text-tone-850 font-medium cursor-default" : "text-tone-450 hover:text-tone-800 hover:bg-fill-080 cursor-pointer"}`}
                                >
                                    {crumb.name}
                                </button>
                            </Fragment>
                        );
                    })}
                </div>
                <span className="shrink-0 ml-2 text-10.5 text-tone-300 tabular-nums">{count}</span>
            </div>

            <div className="flex flex-1 min-h-0 w-full border-t border-line-050 pt-1">
                {listing?.error ? (
                    <div className="flex-1 flex flex-col items-center justify-center select-none px-8 text-center">
                        <div className="w-16 h-16 mb-4 rounded-xl bg-fill-030 border border-line-060 flex items-center justify-center">
                            <FolderX className="w-7 h-7 text-tone-300" strokeWidth={1.5} />
                        </div>
                        <div className="text-13 font-medium text-tone-500">{listing.error}</div>
                        <div className="text-11 text-tone-300 mt-1">Press Backspace to go up a folder.</div>
                    </div>
                ) : listing && rows.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center select-none px-8 text-center">
                        <div className="text-13 font-medium text-tone-500">{typed ? "Nothing here matches" : "This folder is empty"}</div>
                        <div className="text-11 text-tone-300 mt-1">{typed ? "Clear the box to see everything in this folder." : "Press Backspace to go up a folder."}</div>
                    </div>
                ) : (
                    <ScrollArea ref={scrollRef} className={`flex-1 min-w-0 ${showPreview ? "pl-5 pr-3" : "px-5"}`}>
                        {rows.map((entry, rowIndex) => {
                            const item = entry as SearchQueryT;
                            const isFolder = entry.type === "folder";
                            const icon = iconFor(item);
                            const isDrive = listing?.path === "";
                            return (
                                <div key={entry.path} ref={el => { rowRefs.current[rowIndex] = el; }}>
                                    <ContextMenu onOpenChange={setMenuOpen}>
                                        <ContextMenuTrigger>
                                            <button
                                                onClick={() => setFocusedIndex(rowIndex)}
                                                onDoubleClick={() => enter(item)}
                                                tabIndex={-1}
                                                className={`cursor-pointer flex items-center gap-2.5 py-1.5 px-3 rounded-lg select-none transition-colors duration-150 w-full text-left hover:bg-fill-100 ${rowIndex === index ? "bg-fill-100" : "bg-transparent"}`}
                                            >
                                                <span className="shrink-0 w-5 h-5 flex items-center justify-center">
                                                    {icon
                                                        ? <img src={icon} alt="" className="w-5 h-5 object-contain" />
                                                        : isDrive ? <HardDrive size={17} className="text-tone-400" />
                                                            : isFolder ? <Folder size={17} className="text-tone-400" />
                                                                : <FileIcon size={17} className="text-tone-400" />}
                                                </span>
                                                <span className="flex-1 min-w-0 truncate text-13 text-tone-800 leading-normal">{entry.name}</span>
                                                {isFolder && <ChevronRight size={13} className="shrink-0 text-tone-250" />}
                                            </button>
                                        </ContextMenuTrigger>
                                        <ContextMenuContent>
                                            {previewActions(item).map(({ id, label, icon: ActionIcon, divided }) => (
                                                <Fragment key={id}>
                                                    {divided && <ContextMenuSeparator />}
                                                    <ContextMenuItem onClick={() => runAction(id, item)}>
                                                        <ActionIcon />
                                                        {label}
                                                    </ContextMenuItem>
                                                </Fragment>
                                            ))}
                                        </ContextMenuContent>
                                    </ContextMenu>
                                </div>
                            );
                        })}
                        {matches.length > rows.length && (
                            <div className="px-3 py-2 text-11 text-tone-300">
                                {(matches.length - rows.length).toLocaleString()} more. Type a few letters to narrow it down.
                            </div>
                        )}
                        {listing && listing.total > listing.entries.length && !typed && (
                            <div className="px-3 pb-2 text-11 text-tone-300">
                                Only the first {listing.entries.length.toLocaleString()} of {listing.total.toLocaleString()} are listed.
                            </div>
                        )}
                    </ScrollArea>
                )}
                {showPreview && !listing?.error && (
                    <PreviewPane
                        item={ready ? highlighted ?? null : null}
                        fileIcon={highlighted ? iconFor(highlighted) : undefined}
                        activeAction={-1}
                        onAction={runAction}
                    />
                )}
            </div>

            <div className="shrink-0 flex items-center gap-4 px-5 py-1.5 border-t border-line-050">
                <Hint keys={["Enter"]} label="Open" />
                <Hint keys={["Backspace"]} label="Up" />
                <Hint keys={["Alt", "←"]} label="Back" />
                <Hint keys={["Ctrl", "Enter"]} label="Open in Explorer" />
                <span className="ml-auto"><Hint keys={["Esc"]} label="Back to search" /></span>
            </div>
        </div>
    );
}

export default function BrowsePage() {
    const [searchParams] = useSearchParams();
    const start = searchParams.get("path") ?? "";
    // Keyed, so opening a different folder from search starts a fresh trail.
    return <Browser key={start} start={start} />;
}
