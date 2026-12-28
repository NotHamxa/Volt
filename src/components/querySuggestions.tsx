import { Label } from "@/components/ui/label.tsx";
import { SystemCommandIcon } from "@/utils/systemCommandIcon.tsx";
import { Fragment, useEffect, useLayoutEffect, useState, useMemo, useCallback, memo, useRef } from "react";
import {
    Folder,
    File,
    AppWindowIcon,
    FileText,
    FileImage,
    FileVideo,
    FileAudio,
    FileArchive,
    FileCode,
    FileSpreadsheet,
    PinOff,
    Pin,
    Download,
    Monitor,
    Bolt,
    ArrowDownToLine,
    CodeXml,
    Globe,
    Search,
    SearchX,
    Sparkles,
    Calculator,
    Ruler,
    Coins,
    Clock,
    CalendarDays,
    ClipboardList,
    Camera,
    ScanText,
    StickyNote,
    Volume2,
    VolumeX,
    Sun,
    Play,
    SkipForward,
    SkipBack,
    type LucideIcon
} from "lucide-react";
import { FaRegFilePdf, FaRegFileWord, FaRegFilePowerpoint, FaFolderOpen } from "react-icons/fa6";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger
} from "@/components/ui/context-menu.tsx";
import { SearchQueryT } from "@/interfaces/searchQuery.ts";
import { resolveBang, toHistoryEntry, openSearch, searchWith, ResolvedSearch } from "@/scripts/bangs.ts";

/** The web fallback row: the display entry plus the bang it resolved from. */
type WebEntry = { entry: SearchQueryT; resolved: ResolvedSearch };

/**
 * Favicon with a real fallback. Remounted per `src` (via a key at the call
 * site) so the failure flag resets when the row changes.
 */
const FaviconOrIcon = ({ src, children }: { src: string | null; children: React.ReactNode }) => {
    const [failed, setFailed] = useState(false);
    if (!src || failed) return <>{children}</>;
    return (
        <img
            src={src}
            alt=""
            className="w-6 h-6 shrink-0 rounded"
            onError={() => setFailed(true)}
        />
    );
};
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import { getQueryData } from "@/scripts/query.ts";
import type { ProcessedQueryResult } from "@/scripts/query.ts";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Google } from "@/components/icons/google.tsx";
import { useEscape, useEscapeBarrier } from "@/hooks/useEscape.ts";
import { positionalArgs } from "@/utils/commandArgs.ts";
import { matchesCombo } from "@/data/keybindings.ts";
import { getBinding } from "@/hooks/useKeybindings.ts";
import PreviewPane from "@/components/previewPane.tsx";
import { COMMAND_TYPES, diskPath, previewActions, type PreviewActionId } from "@/components/previewActions.ts";
import { useFileIcons } from "@/hooks/useFileIcons.ts";
import { cachedFavicon, linkFavicon } from "@/utils/linkFavicons.ts";
import { setBrowseOrigin } from "@/utils/browseOrigin.ts";
import { useOutletContext, useNavigate } from "react-router";
import type { MainLayoutContext } from "@/pages/mainPage.tsx";

interface IQuerySuggestions {
    query: string;
    clearQuery: () => void;
    logoMap: Map<string, string>;
}

type QueryComponentProps = {
    item: SearchQueryT;
    highlighted?: boolean;
    pinApp?: (app: SearchQueryT) => void;
    unPinApp?: (app: SearchQueryT) => void;
    isAppPinned?: boolean;
    logo?: string;
    /** Windows file-type icon for files and folders. */
    fileIcon?: string;
    triggerContextMenu?: boolean;
    onContextMenuOpenChange?: (open: boolean) => void;
    /**
     * Runs one of the result's actions. A click is "open", the same thing
     * Enter does: argument entry, confirmation and ranking included.
     */
    onAction?: (id: PreviewActionId, item: SearchQueryT) => void;
};

/**
 * A callback that keeps one identity for the component's lifetime but always
 * runs the latest render's version, so memoised rows never hold a stale one.
 */
function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    const ref = useRef(fn);
    useLayoutEffect(() => { ref.current = fn; });
    return useCallback((...args: A) => ref.current(...args), []);
}

const getFileIcon = (path: string) => {
    const extension = path.split(".").pop()?.toLowerCase() || "";

    switch (extension) {
        case "txt":
        case "md":
            return <FileText size={24} />;
        case "jpg":
        case "jpeg":
        case "png":
        case "gif":
        case "webp":
            return <FileImage size={24} />;
        case "mp4":
        case "mkv":
        case "mov":
            return <FileVideo size={24} />;
        case "mp3":
        case "wav":
            return <FileAudio size={24} />;
        case "zip":
        case "rar":
        case "7z":
            return <FileArchive size={24} />;
        case "js":
        case "ts":
        case "html":
        case "css":
        case "json":
        case "py":
        case "cpp":
            return <FileCode size={24} />;
        case "xls":
        case "xlsx":
            return <FileSpreadsheet size={24} />;
        case "doc":
        case "docx":
            return <FaRegFileWord size={24} />;
        case "ppt":
        case "pptx":
            return <FaRegFilePowerpoint size={24} />;
        case "pdf":
            return <FaRegFilePdf size={24} />;
        case "msi":
            return <ArrowDownToLine size={24} />
        default:
            return <File size={24} />;
    }
};

const getSpecialFolderIcon = (name: string) => {
    switch (name) {
        case "Downloads":
            return <Download size={24} />
        case "Documents":
            return <FaFolderOpen size={24} />
        case "Desktop":
            return <Monitor size={24} />
        default:
            return <Folder size={24} />
    }
}

function getParentFolders(p: string): string {
    const normalized = p.replace(/\\/g, '/');
    const segments = normalized.split('/').filter(Boolean);

    if (segments.length <= 2) {
        return segments[0] || '';
    }
    return "../" + segments.slice(segments.length - 3, segments.length - 1).join('/');
}

const getLogoKey = (item: SearchQueryT) => `${item.path ?? ""}|${item.appId ?? ""}`;

/** "https://www.github.com/x" → "github.com": how a link result is described. */
function linkHost(url: string): string {
    try {
        return new URL(url).hostname.replace(/^www\./, "");
    } catch {
        return url;
    }
}

/** A pinned link's favicon, as the home screen's dock shows it. */
function LinkFavicon({ url }: { url: string }) {
    const [src, setSrc] = useState<string | null>(() => cachedFavicon(url) ?? null);
    useEffect(() => {
        let cancelled = false;
        linkFavicon(url).then(found => { if (!cancelled) setSrc(found); });
        return () => { cancelled = true; };
    }, [url]);
    return src
        ? <img className="w-6 h-6 object-contain rounded" src={src} alt="" />
        : <Globe size={22} className="text-tone-400" />;
}

const isSameApp = (a: SearchQueryT, b: SearchQueryT) => {
    return (
        a.appId === b.appId &&
        a.path === b.path &&
        a.name === b.name &&
        a.type === b.type &&
        a.source === b.source
    );
};

const QueryComponent = memo(({
                                 item,
                                 highlighted = false,
                                 isAppPinned = false,
                                 logo,
                                 fileIcon,
                                 pinApp = () => { },
                                 unPinApp = () => { },
                                 triggerContextMenu = false,
                                 onContextMenuOpenChange,
                                 onAction,
                             }: QueryComponentProps) => {
    const { name, type, path } = item;

    const [isFocused, setIsFocused] = useState(false);

    const triggerRef = useRef<HTMLSpanElement>(null);

    const handleFocus = useCallback(() => setIsFocused(true), []);
    const handleBlur = useCallback(() => setIsFocused(false), []);

    useEffect(() => {
        if (triggerContextMenu && triggerRef.current) {
            const el = triggerRef.current;
            const rect = el.getBoundingClientRect();
            const event = new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2,
            });
            el.dispatchEvent(event);
        }
    }, [triggerContextMenu]);

    // The list owns opening: argument entry and the confirmation dialog for
    // commands, the browser for links. A click can't take a different route.
    const handleClick = useCallback(() => onAction?.("open", item), [onAction, item]);

    const actions = useMemo(() => previewActions(item), [item]);

    const handlePinToggle = useCallback(() => {
        if (isAppPinned) {
            unPinApp(item);
        } else {
            pinApp(item);
        }
    }, [isAppPinned, item, pinApp, unPinApp]);

    const icon = useMemo(() => {
        if (type === "app") {
            return logo ? (
                <img className="w-6 h-6 object-contain" src={logo} alt="" />
            ) : (
                <AppWindowIcon size={24} />
            );
        }
        if (type === "folder") {
            if (item.source) return getSpecialFolderIcon(item.name);
            return fileIcon ? <img className="w-6 h-6 object-contain" src={fileIcon} alt="" /> : <Folder size={24} />;
        }
        if (type === "file" && path) {
            return fileIcon ? <img className="w-6 h-6 object-contain" src={fileIcon} alt="" /> : getFileIcon(path);
        }
        if (type === "setting") {
            return <Bolt size={24} />;
        }
        if (type === "snippet") {
            return <StickyNote size={22} className="text-tone-500" />;
        }
        if (type === "control") {
            const ControlIcon = path === "mute" ? VolumeX
                : path === "media:next" ? SkipForward
                    : path === "media:previous" ? SkipBack
                        : Play;
            return <ControlIcon size={22} className="text-tone-500" />;
        }
        if (type === "view") {
            const ViewIcon = path === "action:ai-screenshot" ? Camera
                : path === "action:screen-text" ? ScanText
                    : path?.startsWith("/settings") ? StickyNote
                        : ClipboardList;
            return <ViewIcon size={22} className="text-tone-500" />;
        }
        if (type === "link" && path) {
            return <LinkFavicon url={path} />;
        }
        if (type === "command" || type === "commandConfirm" || type === "commandOpen" || type === "commandConfirmOpen") {
            if (item.action) return <SystemCommandIcon action={item.action} size={22} className="text-tone-500" />;
            return <CodeXml size={24} />;
        }
        return null;
    }, [type, logo, fileIcon, path, item.source, item.name, item.action]);

    const labelText = useMemo(() => {
        // Folders too: in one mixed list, where a thing lives is what tells
        // two namesakes apart.
        if ((type === "file" || type === "folder") && path) return getParentFolders(path);
        if (type === "app") return "Application";
        if (type === "setting") return "Setting";
        if (type === "view") return "Volt";
        if (type === "snippet") return "Snippet";
        if (type === "control") return "System";
        if (type === "link" && path) return `Link · ${linkHost(path)}`;
        if (type === "commandOpen" || type === "commandConfirmOpen") return "Command (opens terminal)";
        if (type === "command" || type === "commandConfirm") return item.action ? "System" : "Command";
        return "";
    }, [type, path, item.action]);

    const buttonContent = (
        <button
            onClick={handleClick}
            onFocus={handleFocus}
            onBlur={handleBlur}
            tabIndex={0}
            className={`cursor-pointer flex items-center justify-between py-2 px-3 rounded-lg select-none transition-colors duration-150 gap-3 w-full hover:bg-fill-100 ${
                (highlighted || isFocused) ? "bg-fill-100" : "bg-transparent"
            } ${isFocused ? "outline -outline-offset-1 outline-ink/[0.18]" : "outline-none"}`}
        >
            {/* min-w-0 lets the name shrink; without it the flex item keeps its
                content width and a long file name wraps to a second line,
                which left rows at uneven heights and centred the text. */}
            <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="shrink-0 flex items-center">{icon}</span>
                {/* leading-normal overrides Label's leading-none: a line box the
                    exact height of the font, plus truncate's overflow-hidden,
                    clipped every descender, the y in "PyCharm" lost its tail.
                    The 24px icon still sets the row height, so this costs
                    nothing in layout. */}
                <Label className="block truncate min-w-0 leading-normal">{name}</Label>
            </div>
            <Label className="shrink-0 ml-auto max-w-[38%] block truncate opacity-70 text-12 leading-normal cursor-default">
                {labelText}
            </Label>
        </button>
    );

    return (
        <>
            <ContextMenu onOpenChange={onContextMenuOpenChange}>
                <ContextMenuTrigger ref={triggerRef}>
                    <Tooltip delayDuration={300}>
                        <TooltipTrigger asChild>
                            {buttonContent}
                        </TooltipTrigger>
                        {/* Now that names are cut off, the tooltip carries the
                            whole one, it used to show the path for files only,
                            which left a long app name unreadable anywhere. */}
                        <TooltipContent side="top" className="max-w-135">
                            <span className="block break-all">{name}</span>
                            {path && type !== "setting" && path !== name && (
                                <span className="block break-all opacity-60 text-11 mt-0.5">{path}</span>
                            )}
                        </TooltipContent>
                    </Tooltip>
                </ContextMenuTrigger>
                {/* The same actions the preview pane lists for this result, so
                    the menu never offers one that can't work: no "Open file
                    location" for a command's script or a link's address. */}
                <ContextMenuContent>
                    {actions.map(({ id, label, icon: ActionIcon, divided }) => (
                        <Fragment key={id}>
                            {divided && <ContextMenuSeparator />}
                            <ContextMenuItem onClick={() => onAction?.(id, item)}>
                                <ActionIcon />
                                {label}
                            </ContextMenuItem>
                        </Fragment>
                    ))}
                    {type === "app" && <>
                        <ContextMenuSeparator />
                        <ContextMenuItem onClick={handlePinToggle}>
                            {isAppPinned ? <PinOff /> : <Pin />}
                            {isAppPinned ? "Unpin from Start" : "Pin to Start"}
                        </ContextMenuItem>
                    </>}
                </ContextMenuContent>
            </ContextMenu>
        </>
    );
}, (prevProps, nextProps) => {
    // The callbacks are stable in practice (see useStableCallback), so
    // comparing them costs nothing and a changed one is never missed.
    return (
        prevProps.highlighted === nextProps.highlighted &&
        isSameApp(prevProps.item, nextProps.item) &&
        prevProps.isAppPinned === nextProps.isAppPinned &&
        prevProps.logo === nextProps.logo &&
        prevProps.fileIcon === nextProps.fileIcon &&
        prevProps.triggerContextMenu === nextProps.triggerContextMenu &&
        prevProps.pinApp === nextProps.pinApp &&
        prevProps.unPinApp === nextProps.unPinApp &&
        prevProps.onContextMenuOpenChange === nextProps.onContextMenuOpenChange &&
        prevProps.onAction === nextProps.onAction
    );
});

const ANSWER_ICONS: Record<NonNullable<SearchQueryT["kind"]>, LucideIcon> = {
    calc: Calculator,
    unit: Ruler,
    currency: Coins,
    time: Clock,
    date: CalendarDays,
};

/**
 * A worked-out answer: a sum, a conversion, a time somewhere else. Taller
 * than a result row because it's read rather than recognised: how the query
 * was understood sits above the answer, so a misreading is obvious.
 */
const AnswerRow = memo(({ item, highlighted, onAction }: {
    item: SearchQueryT;
    highlighted: boolean;
    onAction: (id: PreviewActionId, item: SearchQueryT) => void;
}) => {
    const Icon = ANSWER_ICONS[item.kind ?? "calc"] ?? Calculator;
    return (
        <button
            onClick={() => onAction("open", item)}
            tabIndex={0}
            className={`cursor-pointer flex items-center justify-between py-2 px-3 mb-1 rounded-lg select-none transition-colors duration-150 gap-3 w-full border border-line-070 hover:bg-fill-100 ${
                highlighted ? "bg-fill-100" : "bg-fill-030"
            }`}
        >
            <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="shrink-0 w-6 h-6 flex items-center justify-center">
                    <Icon size={20} strokeWidth={1.75} className="text-tone-400" />
                </span>
                <div className="min-w-0 text-left">
                    {item.detail && <div className="text-11 text-tone-400 truncate leading-normal">{item.detail}</div>}
                    <div className="text-15 font-medium text-tone-850 truncate leading-snug">{item.name}</div>
                </div>
            </div>
            <div className="shrink-0 ml-auto text-right">
                <div className="text-12 text-tone-500 opacity-70 leading-normal">{item.source}</div>
                <div className={`text-10 text-tone-300 leading-normal transition-opacity ${highlighted ? "opacity-100" : "opacity-0"}`}>
                    Enter to copy
                </div>
            </div>
        </button>
    );
});

/** The controls that have a level, drawn as a slider instead of a plain row. */
const levelControl = (item: SearchQueryT | undefined): LevelControl | null =>
    item?.type === "control" && (item.path === "volume" || item.path === "brightness") ? item.path : null;

const LEVEL_STEP = 5;

/**
 * Volume or brightness: a row you adjust rather than open. Left and Right
 * move it while it's highlighted, and the bar takes a click or a drag.
 */
const ControlRow = memo(({ item, highlighted, state, onSet, onAction }: {
    item: SearchQueryT;
    highlighted: boolean;
    /** Undefined until the current level has been read. */
    state: ControlLevel | undefined;
    onSet: (kind: LevelControl, level: number) => void;
    onAction: (id: PreviewActionId, item: SearchQueryT) => void;
}) => {
    const kind = item.path as LevelControl;
    const barRef = useRef<HTMLDivElement>(null);
    const dragging = useRef(false);
    const muted = kind === "volume" && !!state?.muted;
    const Icon = kind === "brightness" ? Sun : muted ? VolumeX : Volume2;
    // A number typed after the name ("volume 40") is where Enter will put it.
    const target = item.detail ? Number(item.detail) : null;

    const levelAt = (clientX: number) => {
        const box = barRef.current?.getBoundingClientRect();
        if (!box || !box.width) return null;
        return Math.round(Math.max(0, Math.min(1, (clientX - box.left) / box.width)) * 100);
    };
    const drag = (e: React.PointerEvent) => {
        const level = levelAt(e.clientX);
        if (level !== null) onSet(kind, level);
    };

    const hint = !highlighted || !state?.supported ? ""
        : target !== null ? `Enter to set ${target}%`
            : kind === "volume" ? `← → to adjust, Enter to ${muted ? "unmute" : "mute"}`
                : "← → to adjust";

    return (
        <div
            onClick={() => { if (target !== null) onAction("open", item); }}
            className={`flex items-center justify-between py-2 px-3 rounded-lg select-none transition-colors duration-150 gap-3 w-full ${
                highlighted ? "bg-fill-100" : "bg-transparent"
            }`}
        >
            <div className="flex items-center gap-2 min-w-0 shrink-0">
                <span className="shrink-0 w-6 h-6 flex items-center justify-center">
                    <Icon size={20} strokeWidth={1.75} className="text-tone-500" />
                </span>
                <Label className="block truncate leading-normal">{item.name}</Label>
                {hint && <span className="text-10.5 text-tone-300 truncate">{hint}</span>}
            </div>
            {state && !state.supported ? (
                <span className="shrink-0 text-12 text-tone-350">
                    {kind === "brightness" ? "This screen's brightness isn't set by Windows" : "No sound device"}
                </span>
            ) : (
                <div className="flex items-center gap-2.5 flex-1 min-w-0 justify-end">
                    {/* Taller than the bar it draws, so it's easy to hit. */}
                    <div
                        ref={barRef}
                        onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); drag(e); }}
                        onPointerMove={e => { if (dragging.current) drag(e); }}
                        onPointerUp={() => { dragging.current = false; }}
                        onClick={e => e.stopPropagation()}
                        className="relative flex-1 max-w-56 h-5 flex items-center cursor-pointer"
                    >
                        <div className="w-full h-1.5 rounded-full bg-fill-150 overflow-hidden">
                            <div
                                className={`h-full rounded-full ${muted ? "bg-tone-300" : "bg-ink/75"}`}
                                style={{ width: `${state?.level ?? 0}%` }}
                            />
                        </div>
                    </div>
                    <span className="shrink-0 w-11 text-right text-12 text-tone-600 tabular-nums">
                        {!state ? "" : muted ? "Muted" : `${state.level}%`}
                    </span>
                </div>
            )}
        </div>
    );
});

/** Asks before running a command marked as needing confirmation. */
function ConfirmCommandDialog({ pending, onConfirm, onCancel }: {
    pending: PendingCommand | null;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    // Keeps showing the last command while the dialog animates closed.
    const [shown, setShown] = useState(pending);
    if (pending && pending !== shown) setShown(pending);
    const values = Object.entries(shown?.argValues ?? {});
    return (
        <Dialog open={!!pending} onOpenChange={open => { if (!open) onCancel(); }}>
            <DialogContent className="sm:max-w-106.25 bg-surface">
                <DialogHeader>
                    <DialogTitle>Confirm Command</DialogTitle>
                    <DialogDescription className="text-tone-400">
                        Are you sure you want to run this command?
                    </DialogDescription>
                </DialogHeader>
                <div className="py-2">
                    <code className="block w-full p-3 rounded-lg text-sm font-mono break-all bg-fill-040 border border-line-070 text-tone-700">
                        {shown?.item.name}
                        {values.map(([key, value]) => (
                            <span key={key} className="block text-tone-450 mt-1">{key} = {value}</span>
                        ))}
                    </code>
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={onCancel}
                        className="border-line-100 text-tone-450 hover:text-tone-650"
                    >
                        Cancel (Esc)
                    </Button>
                    <Button
                        onClick={onConfirm}
                        variant="destructive"
                    >
                        Run Command (Enter)
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

type PendingCommand = { item: SearchQueryT; argValues?: Record<string, string> };

// Leading edge after a pause, then at most one search per this many ms while typing.
const SEARCH_DEBOUNCE_MS = 80;

// Stable per result, so rows keep their state across keystrokes instead of
// remounting whenever their position shifts.
const rowKey = (item: SearchQueryT) => `${item.type}|${item.path ?? ""}|${item.appId ?? ""}|${item.name}`;

export default function QuerySuggestions({ query, clearQuery, logoMap }: IQuerySuggestions) {
    const [pinnedApps, setPinnedApps] = useState<SearchQueryT[]>([])
    const [isCmdCommand, setIsCmdCommand] = useState<boolean>(false)
    const [cmdCommand, setCmdCommand] = useState<string>("")
    const [focusedIndex, setFocusedIndex] = useState<number>(0);
    // A new query starts from its top result, not wherever the last one's
    // highlight was. Adjusted during render so no frame shows the old index.
    const [focusedQuery, setFocusedQuery] = useState(query);
    if (focusedQuery !== query) {
        setFocusedQuery(query);
        setFocusedIndex(0);
    }
    const [pendingCommand, setPendingCommand] = useState<PendingCommand | null>(null);
    const [triggeredContextMenuIndex, setTriggeredContextMenuIndex] = useState<number>(-1);
    const [isContextMenuOpen, setIsContextMenuOpen] = useState<boolean>(false);
    const blockNextEnterRef = useRef(false);
    const scrollAreaRef = useRef<HTMLDivElement>(null);
    const itemRefs = useRef<(HTMLElement | null)[]>([]);
    const [results, setResults] = useState<SearchQueryT[]>([]);
    // The query the current `results` actually belong to, so a pending search
    // is distinguishable from a search that genuinely found nothing.
    const [resolvedFor, setResolvedFor] = useState<string | null>(null);
    const [webSuggestions, setWebSuggestions] = useState<string[]>([]);
    const suggestionCountRef = useRef(0);
    const { enterArgMode } = useOutletContext<MainLayoutContext>();
    const navigate = useNavigate();
    const openAi = useCallback((q: string) => {
        navigate(`/ai?prompt=${encodeURIComponent(q)}`);
        clearQuery();
    }, [navigate, clearQuery]);

    // Pin and unpin read the list from here, so two in a row before a
    // re-render don't each start from the same old list.
    const pinnedAppsRef = useRef<SearchQueryT[]>([]);
    const updatePinnedApps = useCallback((list: SearchQueryT[]) => {
        pinnedAppsRef.current = list;
        setPinnedApps(list);
    }, []);

    useEffect(() => {
        const reloadPinnedApps = async () => {
            const pApps = await window.electronStore.get("pinnedApps")
            let list: SearchQueryT[] = [];
            try { list = pApps ? JSON.parse(pApps) : []; } catch { /* corrupt value: treat as none */ }
            updatePinnedApps(Array.isArray(list) ? list : []);
        }
        reloadPinnedApps();
        window.addEventListener("pinnedAppsChanged", reloadPinnedApps);
        // A catalog pass rewrites pins to match the current apps; without this,
        // the next pin/unpin here would save the old list back over it.
        const offCacheReload = window.electron.onCacheReload(reloadPinnedApps);
        return () => {
            window.removeEventListener("pinnedAppsChanged", reloadPinnedApps);
            offCacheReload();
        };
    }, [updatePinnedApps]);

    const lastSearchAtRef = useRef(0);
    useEffect(() => {
        let cancelled = false;

        const words = query.trim().split(" ");
        const lastWord = words[words.length - 1];
        const hasBang = lastWord.startsWith("!cmd");
        const searchTerm = hasBang ? words.slice(0, -1).join(" ") : query;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setIsCmdCommand(hasBang);

        if (hasBang) {
            setCmdCommand(searchTerm);
            return;
        }


        const getData = async () => {
            lastSearchAtRef.current = performance.now();
            const result: ProcessedQueryResult | null = await getQueryData(query.trim());
            if (cancelled) return;

            // Marked resolved even on failure, or a search that errored would
            // leave the list blank forever instead of falling back to the web
            // and AI rows. The old query's results must not pass for this one's.
            setResolvedFor(query.trim());
            setResults(result?.results ?? []);

            // Keep the highlight in range as results shrink.
            const localCount = result?.results.length ?? 0;
            // Read the live suggestion count from a ref rather than a dep, so
            // suggestions arriving don't re-trigger the search IPC.
            // Web row + AI row + however many suggestions are showing.
            const webCount = query.trim() ? 2 + suggestionCountRef.current : 0;
            setFocusedIndex(index => (index >= localCount + webCount ? 0 : index));
        };

        // A search costs a few ms, so the first keystroke after a pause runs
        // one at once; a burst of typing still coalesces into a trailing one.
        const idle = performance.now() - lastSearchAtRef.current > SEARCH_DEBOUNCE_MS;
        const timer = setTimeout(getData, idle ? 0 : SEARCH_DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [query]);

    // The web fallback. Always present so the web is one Enter away, but it
    // only outranks local results when the user typed an explicit bang.
    const webEntry = useMemo<WebEntry | null>(() => {
        if (isCmdCommand) return null;
        const resolved = resolveBang(query);
        if (!resolved) return null;
        return {
            entry: {
                name: resolved.isDirectUrl
                    ? resolved.searchTerm
                    : resolved.hasExplicitBang && resolved.searchTerm
                        ? `${resolved.bang.s}: ${resolved.searchTerm}`
                        : resolved.searchTerm,
                type: "webSearch",
                path: resolved.url,
                source: resolved.isDirectUrl ? (resolved.host ?? "web") : resolved.bang.s,
            },
            resolved,
        };
    }, [query, isCmdCommand]);

    // Sits beside the web row: the same "always one Enter away" idea, for the
    // AI window rather than the browser. Skipped for typed addresses, where the
    // destination is already known.
    const aiEntry = useMemo<SearchQueryT | null>(() => {
        const trimmed = query.trim();
        if (!trimmed || isCmdCommand) return null;
        if (webEntry?.resolved.isDirectUrl) return null;
        return { name: trimmed, type: "askAi", path: "", source: "AI" };
    }, [query, isCmdCommand, webEntry]);

    // An explicit bang or a typed-out address means the user has already told
    // us where they're going, so it takes the top slot ahead of any local guess.
    // Unless the query was a sum: "sqrt(2.5)" parses as a web address too, and
    // the answer is what was being asked for.
    const promoteWeb = Boolean(webEntry && (webEntry.resolved.hasExplicitBang || webEntry.resolved.isDirectUrl))
        && results[0]?.type !== "answer";

    // Autocomplete only when the user has signalled web intent with a bang,
    // otherwise every app search would pull in remote suggestions.
    useEffect(() => {
        let cancelled = false;
        const resolved = webEntry?.resolved ?? null;
        // Always offered, so the list is never one row above a screen of empty
        // space. Skipped only for typed addresses, where the destination is
        // already known and suggestions would be noise.
        const term = resolved?.searchTerm?.trim() ?? "";
        const wanted = Boolean(term) && !resolved?.isDirectUrl;

        const timer = setTimeout(async () => {
            if (!wanted) {
                if (!cancelled) setWebSuggestions([]);
                return;
            }
            const raw = await window.electron.getGoogleSuggestions(term);
            if (cancelled) return;
            const cleaned = raw
                .map(s => s.replace(/<\/?b>/g, "").trim())
                .filter(s => s && s.toLowerCase() !== term.toLowerCase());
            // Five, not eight: these are guesses at what you might have meant,
            // and a column of them taller than the real results makes the
            // panel look like the search failed.
            setWebSuggestions([...new Set(cleaned)].slice(0, 5));
        }, 250);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [webEntry]);

    // Past searches are surfaced as inline completion in the input, so these
    // rows are remote suggestions only.
    const webBlockEntries = useMemo<SearchQueryT[]>(() => {
        if (!webEntry || !webSuggestions.length) return [];
        return webSuggestions.map(s => ({
            name: s,
            type: "webSuggestion",
            path: searchWith(webEntry.resolved.bang, s).searchUrl,
            source: webEntry.resolved.bang.s,
        }));
    }, [webSuggestions, webEntry]);

    /**
     * The tail of the list: the two ways to leave Volt with this query, then
     * Google's guesses at it.
     *
     * Ask AI used to sit last, below every suggestion, which stranded it a
     * long way from the row it belongs beside, with eight suggestions it was
     * pushed to the bottom edge of the panel. It is a sibling of the web row,
     * not a footnote to the autocomplete, so it now sits directly under it.
     */
    const webBlockSize = (webEntry ? 1 : 0) + (aiEntry ? 1 : 0) + webBlockEntries.length;

    // A promoted web block sits above the local results, so every local index
    // shifts by the whole block's size.
    const localOffset = promoteWeb ? webBlockSize : 0;

    useEffect(() => {
        suggestionCountRef.current = webBlockEntries.length;
    }, [webBlockEntries.length]);

    const allResults = useMemo<SearchQueryT[]>(() => {
        const web = webEntry ? [webEntry.entry] : [];
        const ai = aiEntry ? [aiEntry] : [];
        const block = [...web, ...ai, ...webBlockEntries];
        return promoteWeb ? [...block, ...results] : [...results, ...block];
    }, [results, webEntry, promoteWeb, webBlockEntries, aiEntry]);

    const iconFor = useFileIcons(results);

    // Two results can share every identifying field (two settings with one
    // name and page); the repeat gets a suffix so keys stay unique.
    const rowKeys = useMemo(() => {
        const seen = new Map<string, number>();
        return results.map(item => {
            const key = rowKey(item);
            const n = seen.get(key) ?? 0;
            seen.set(key, n + 1);
            return n ? `${key}#${n}` : key;
        });
    }, [results]);

    const handleContextMenuOpenChange = useCallback((open: boolean) => {
        setIsContextMenuOpen(open);
        if (!open) {
            blockNextEnterRef.current = true;
        }
    }, []);

    // Esc on an open context menu should close it (Radix self-handles), not
    // also navigate the page back.
    useEscapeBarrier(isContextMenuOpen);

    // A history row reopens its own recorded URL; a suggestion row runs against
    // whichever bang is currently active.
    const openBlockEntry = useCallback((item: SearchQueryT) => {
        if (webEntry) openSearch(searchWith(webEntry.resolved.bang, item.name));
    }, [webEntry]);

    // Single entry point for running a command. Guards against a second Enter
    // landing while the first is still in flight, and clears the query on
    // success so the same command can't be fired again from a stale list.
    // Teaches ranking what this query meant: the item opened for it gets
    // boosted the next time the same thing (or less of it) is typed. Reads the
    // query through a ref so the callback, and the memoised rows it's passed
    // to, stay stable across keystrokes.
    const queryRef = useRef(query);
    useEffect(() => { queryRef.current = query; }, [query]);
    const recordChoice = useCallback((item: SearchQueryT) => {
        window.electron.recordChoice(queryRef.current.trim(), item);
    }, []);

    const runningRef = useRef(false);
    const runCommand = useCallback(async (item: SearchQueryT, argValues?: Record<string, string>) => {
        if (runningRef.current) return;
        runningRef.current = true;
        // The guard is only there to swallow a double Enter. A command that
        // never settles must not lock out every later one.
        const release = setTimeout(() => { runningRef.current = false; }, 1000);
        try {
            recordChoice(item);

            // Dismiss first. Waiting for the command to finish held the launcher
            // open for as long as the work took, which for anything slow read as a
            // hang. Any confirmation dialog has already been answered by here.
            clearQuery();
            window.electron.hideWindow();

            // The window is hidden, not destroyed, so this still resolves and can
            // report a failure that would otherwise vanish with the dismissal.
            const result = await window.apps.executeCommand(item, argValues);
            if (!result?.ok) {
                window.electron.notify(`${item.name} failed`, result?.detail ?? "The command did not run.");
            }
        } catch (err) {
            window.electron.notify(`${item.name} failed`, (err as Error)?.message ?? "The command did not run.");
        } finally {
            clearTimeout(release);
            runningRef.current = false;
        }
    }, [clearQuery, recordChoice]);

    // Commands marked as needing confirmation ask first, however they were
    // started: Enter, a click, or the preview pane.
    const runOrConfirm = useCallback((item: SearchQueryT, argValues?: Record<string, string>) => {
        if (item.type === "commandConfirm" || item.type === "commandConfirmOpen") {
            setPendingCommand({ item, argValues });
        } else {
            runCommand(item, argValues);
        }
    }, [runCommand]);

    const confirmPending = useCallback(() => {
        if (!pendingCommand) return;
        setPendingCommand(null);
        runCommand(pendingCommand.item, pendingCommand.argValues);
    }, [pendingCommand, runCommand]);
    const cancelPending = useCallback(() => setPendingCommand(null), []);
    useEscape(cancelPending, !!pendingCommand);

    // Hybrid arg flow: positional values are whatever follows the command's
    // name in the query (quotes supported). If all required args are covered,
    // run directly; otherwise transition into the inline arg-entry bar
    // pre-filled with whatever was parsed.
    const runCommandRequest = useCallback((item: SearchQueryT) => {
        if (!item.args || item.args.length === 0) {
            runOrConfirm(item);
            return;
        }
        const tokens = positionalArgs(query, item.name);
        const initial: Record<string, string> = {};
        item.args.forEach((a, i) => {
            const fromQuery = tokens[i];
            if (fromQuery !== undefined) initial[a.name] = fromQuery;
        });
        const missingRequired = item.args.some(a => {
            const v = initial[a.name];
            const has = (v ?? a.defaultValue ?? "").trim().length > 0;
            return a.required && !has;
        });
        if (!missingRequired && tokens.length >= item.args.length) {
            runOrConfirm(item, initial);
            return;
        }
        enterArgMode(item, initial);
    }, [query, enterArgMode, runOrConfirm]);

    // Where the volume and brightness stand, read when one of them is in the
    // results and kept in step as they're moved.
    const [levels, setLevels] = useState<Partial<Record<LevelControl, ControlLevel>>>({});
    const levelsRef = useRef(levels);
    useEffect(() => { levelsRef.current = levels; }, [levels]);
    const shownControls = useMemo(
        () => [...new Set(results.map(levelControl).filter((kind): kind is LevelControl => kind !== null))].sort().join(","),
        [results],
    );
    useEffect(() => {
        if (!shownControls) return;
        let cancelled = false;
        for (const kind of shownControls.split(",") as LevelControl[]) {
            window.controls.get(kind).then(state => {
                if (!cancelled) setLevels(current => ({ ...current, [kind]: state }));
            });
        }
        return () => { cancelled = true; };
    }, [shownControls]);

    // The bar moves at once; the answer that follows is what was really set.
    const setLevel = useStableCallback((kind: LevelControl, level: number) => {
        const wanted = Math.max(0, Math.min(100, Math.round(level)));
        const known = levelsRef.current[kind];
        if (known && !known.supported) return;
        setLevels(current => ({ ...current, [kind]: { ...(current[kind] ?? { supported: true }), level: wanted } }));
        window.controls.set(kind, wanted).then(state => setLevels(current => ({ ...current, [kind]: state })));
    });

    /** Runs a result the way Enter does. Shared with the preview pane's Open button. */
    const activate = useCallback(async (item: SearchQueryT) => {
        if (COMMAND_TYPES.has(item.type)) {
            runCommandRequest(item);
        } else if (item.type === "webSearch" && webEntry) {
            await openSearch(toHistoryEntry(webEntry.resolved));
        } else if (item.type === "answer") {
            // Copied, then out of the way: the answer is wanted somewhere else.
            await navigator.clipboard.writeText(item.path ?? item.name);
            window.electron.notify("Copied", item.path ?? item.name);
            clearQuery();
            window.electron.hideWindow();
        } else if (item.type === "control" && item.path) {
            const kind = levelControl(item);
            if (kind && item.detail) {
                // "volume 40": go there.
                setLevel(kind, Number(item.detail));
            } else if (kind === "volume" || item.path === "mute") {
                const state = await window.controls.toggleMute();
                setLevels(current => ({ ...current, volume: state }));
                // The slider shows what happened. The plain row has nothing
                // to show it with, so it says so and gets out of the way.
                if (item.path === "mute") {
                    window.electron.notify(state.muted ? "Muted" : "Unmuted", state.supported ? `Volume ${state.level}%` : "No sound device");
                    clearQuery();
                    window.electron.hideWindow();
                }
            } else if (item.path.startsWith("media:")) {
                recordChoice(item);
                clearQuery();
                await window.controls.media(item.path.slice("media:".length) as "playpause" | "next" | "previous");
            }
        } else if (item.type === "snippet" && item.appId) {
            // Onto the screen as a card, not onto the clipboard: Volt gets
            // out of the way and the card stays to be copied from.
            recordChoice(item);
            clearQuery();
            await window.snippets.show(item.appId);
        } else if (item.type === "view" && item.path) {
            // One of Volt's own pages. The search box empties so the page
            // starts unfiltered rather than searching for its own name.
            recordChoice(item);
            if (item.path.startsWith("action:")) {
                // Something Volt does rather than somewhere it goes.
                clearQuery();
                window.electron.runGlobalAction(item.path.slice("action:".length));
                return;
            }
            navigate(item.path, { replace: true });
            clearQuery();
        } else if (item.type === "askAi") {
            openAi(item.name);
        } else if (item.type === "webSuggestion") {
            openBlockEntry(item);
        } else if (item.type === "link" && item.path) {
            recordChoice(item);
            window.electron.openExternal(item.path);
        } else if (item.type === "app") {
            recordChoice(item);
            await window.apps.openApp(item);
        } else if (item.path) {
            recordChoice(item);
            window.file.openPath(item.path);
        }
    }, [runCommandRequest, webEntry, openAi, openBlockEntry, recordChoice, clearQuery, navigate, setLevel]);

    /**
     * Turns the list into a browser for a folder. The search that led here is
     * remembered, so Escape comes back to it.
     */
    const openBrowser = useCallback((item: SearchQueryT) => {
        if (!item.path) return;
        recordChoice(item);
        setBrowseOrigin(queryRef.current);
        navigate(`/browse?path=${encodeURIComponent(item.path)}`, { replace: true });
        clearQuery();
    }, [recordChoice, navigate, clearQuery]);

    const [showPreview, setShowPreview] = useState(false);
    useEffect(() => {
        // Stored as a boolean, though the store's typing says string.
        window.electronStore.get("previewPane").then((saved: unknown) => setShowPreview(saved === true || saved === "true"));
    }, []);
    const togglePreview = useCallback(() => {
        setShowPreview(open => {
            window.electronStore.set("previewPane", !open);
            return !open;
        });
    }, []);

    // Keyboard focus in the preview pane belongs to one highlighted row of one
    // query, so moving the list or typing hands it back to the list by itself.
    const focusKey = `${query}|${focusedIndex}`;
    const [previewFocus, setPreviewFocus] = useState<{ key: string; action: number } | null>(null);
    const previewFocused = showPreview && previewFocus?.key === focusKey;

    const runPreviewAction = useCallback((id: PreviewActionId, item: SearchQueryT) => {
        const path = item.path ?? "";
        switch (id) {
            case "open": activate(item); break;
            case "browse": openBrowser(item); break;
            case "admin": recordChoice(item); window.apps.openApp(item, true); break;
            case "openWith": window.file.openFileWith(path); break;
            // An app is found through its shortcut or exe, not always `path`.
            case "location": window.file.openInExplorer(diskPath(item)); break;
            case "copyPath": navigator.clipboard.writeText(diskPath(item)); break;
            case "copyFile": window.file.copyFileToClipboard(path); break;
            // A link's address and a command's script both live in `path`.
            case "copyLink":
            case "copyText":
            case "copyCommand": navigator.clipboard.writeText(path); break;
            case "editSnippet": navigate("/settings?section=snippets"); break;
            case "editCommand": navigate("/settings?section=commands"); break;
        }
    }, [activate, recordChoice, navigate, openBrowser]);

    const handleKeyDown = useCallback(async (e: KeyboardEvent) => {
        if (isContextMenuOpen) return;
        // The confirmation dialog has the keyboard: Enter runs (whichever of
        // its buttons has focus), Esc is handled by useEscape.
        if (pendingCommand) {
            if (e.key === "Enter") {
                e.preventDefault();
                confirmPending();
            }
            return;
        }
        if (matchesCombo(e, getBinding("toggle-preview"))) {
            e.preventDefault();
            togglePreview();
            return;
        }

        const highlightedItem = allResults[focusedIndex];
        if (showPreview && !isCmdCommand && highlightedItem) {
            const actions = previewActions(highlightedItem);
            if (previewFocused) {
                // Up/Down walk the pane's actions; Left goes back to the list.
                if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    setPreviewFocus(null);
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    setPreviewFocus({ key: focusKey, action: Math.min(Math.max(previewFocus!.action + step, 0), actions.length - 1) });
                } else if (e.key === "Enter") {
                    e.preventDefault();
                    const action = actions[previewFocus!.action];
                    if (action) runPreviewAction(action.id, highlightedItem);
                }
                if (["ArrowLeft", "ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
            } else if (e.key === "ArrowRight" && !e.defaultPrevented && actions.length) {
                // Only from the end of the search text, so Right still moves
                // the caret while editing. An accepted completion arrives
                // here already default-prevented.
                const input = e.target instanceof HTMLInputElement ? e.target : null;
                if (!input || (input.selectionStart === input.value.length && input.selectionEnd === input.value.length)) {
                    e.preventDefault();
                    setPreviewFocus({ key: focusKey, action: 0 });
                    return;
                }
            }
        }
        if (e.key === "Enter" && blockNextEnterRef.current) {
            blockNextEnterRef.current = false;
            return;
        }

        if (e.key === "ArrowDown" && focusedIndex < allResults.length - 1) {
            setFocusedIndex(prev => prev + 1);
        } else if (e.key === "ArrowUp" && focusedIndex > 0) {
            setFocusedIndex(prev => prev - 1);
        } else if (e.key === "Enter" && e.ctrlKey && allResults[focusedIndex]?.type === "folder" && resolvedFor === query.trim()) {
            // Into the folder, here, rather than out to Explorer.
            e.preventDefault();
            openBrowser(allResults[focusedIndex]);
        } else if (e.key === "Enter" && e.shiftKey && allResults[focusedIndex]) {
            e.preventDefault();
            setTriggeredContextMenuIndex(focusedIndex);
            setTimeout(() => setTriggeredContextMenuIndex(-1), 100);
        } else if (e.key === "Enter" && isCmdCommand) {
            window.electron.executeCmd(cmdCommand);
            clearQuery();
        } else if (e.key === "Enter" && query.trim() && resolvedFor !== query.trim()) {
            // The list on screen belongs to an older query, or to none yet,
            // right after the window opens and the user types fast. Running
            // its highlighted row would open the wrong thing and teach ranking
            // that it was meant, so act on the top result for what's typed.
            e.preventDefault();
            const q = query.trim();
            const fresh = await getQueryData(q);
            if (!fresh || queryRef.current.trim() !== q) return;
            setResults(fresh.results);
            setResolvedFor(q);
            setFocusedIndex(0);
            const top = (promoteWeb ? webEntry?.entry : fresh.results[0]) ?? webEntry?.entry ?? aiEntry;
            if (top) await activate(top);
        } else if (e.key === "Enter" && allResults[focusedIndex]) {
            const item = allResults[focusedIndex];
            // Commands open their own UI (argument entry, confirmation) or
            // dismiss the window; the Enter must not also reach it.
            if (COMMAND_TYPES.has(item.type)) e.preventDefault();
            await activate(item);
        }
    }, [isContextMenuOpen, pendingCommand, confirmPending, togglePreview, focusedIndex, allResults, isCmdCommand, cmdCommand,
        clearQuery, activate, query, resolvedFor, promoteWeb, webEntry, aiEntry,
        showPreview, previewFocused, previewFocus, focusKey, runPreviewAction, openBrowser]);

    useEffect(() => {
        window.addEventListener("keydown", handleKeyDown);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [handleKeyDown]);

    // Left and Right move a highlighted slider. Caught on the way down, ahead
    // of the search box, which would otherwise take Right to accept its
    // greyed-out completion and Left to move the caret.
    const sliderKind = isContextMenuOpen || pendingCommand ? null : levelControl(allResults[focusedIndex]);
    useEffect(() => {
        if (!sliderKind) return;
        const onArrow = (e: KeyboardEvent) => {
            if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.ctrlKey || e.altKey || e.metaKey) return;
            const state = levelsRef.current[sliderKind];
            if (!state?.supported) return;
            e.preventDefault();
            e.stopPropagation();
            // Shift for a finer step.
            const step = (e.shiftKey ? 1 : LEVEL_STEP) * (e.key === "ArrowRight" ? 1 : -1);
            setLevel(sliderKind, state.level + step);
        };
        window.addEventListener("keydown", onArrow, true);
        return () => window.removeEventListener("keydown", onArrow, true);
    }, [sliderKind, setLevel]);

    const pinApp = useStableCallback((app: SearchQueryT) => {
        const current = pinnedAppsRef.current;
        if (!current.find((a) => isSameApp(a, app))) {
            const updated = [...current, app];
            window.electronStore.set("pinnedApps", JSON.stringify(updated));
            updatePinnedApps(updated);
            window.dispatchEvent(new CustomEvent("pinnedAppsChanged"));
            clearQuery();
        }
    });

    const unPinApp = useStableCallback((app: SearchQueryT) => {
        const updated = pinnedAppsRef.current.filter((a) => !isSameApp(a, app));
        window.electronStore.set("pinnedApps", JSON.stringify(updated));
        updatePinnedApps(updated);
        window.dispatchEvent(new CustomEvent("pinnedAppsChanged"));
    });

    // Changes with the query; rows get one identity for their whole life.
    const runRowAction = useStableCallback(runPreviewAction);

    const pinnedAppKeys = useMemo(() => {
        const set = new Set<string>();
        for (const a of pinnedApps) {
            set.add(`${a.appId}|${a.path}|${a.name}|${a.type}|${a.source}`);
        }
        return set;
    }, [pinnedApps]);

    const isAppPinned = useCallback((app: SearchQueryT): boolean => {
        return pinnedAppKeys.has(`${app.appId}|${app.path}|${app.name}|${app.type}|${app.source}`);
    }, [pinnedAppKeys]);

    useEffect(() => {
        const viewport = scrollAreaRef.current?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]');
        const item = itemRefs.current[focusedIndex];
        if (!viewport || !item) return;
        const viewportRect = viewport.getBoundingClientRect();
        const itemRect = item.getBoundingClientRect();
        if (itemRect.bottom > viewportRect.bottom) {
            viewport.scrollTop += itemRect.bottom - viewportRect.bottom;
        } else if (itemRect.top < viewportRect.top) {
            viewport.scrollTop -= viewportRect.top - itemRect.top;
        }
    }, [focusedIndex]);

    /** The web and AI rows plus the autocomplete, rendered as one unit. */
    const renderWebBlock = (startIndex: number) => {
        if (!webEntry) return null;
        const aiIndex = startIndex + 1;
        const firstSuggestion = aiIndex + (aiEntry ? 1 : 0);
        return (
            <>
                {renderWebRow(startIndex)}
                {aiEntry && renderAiRow(aiIndex)}
                {webBlockEntries.map((item, index) => {
                    const itemIndex = firstSuggestion + index;
                    const focused = focusedIndex === itemIndex;
                    return (
                        <div key={`${item.type}-${item.name}`} ref={el => { itemRefs.current[itemIndex] = el; }}>
                            <button
                                onClick={() => openBlockEntry(item)}
                                tabIndex={0}
                                className={`cursor-pointer flex items-center py-1.5 pl-11 pr-3 rounded-lg select-none transition-colors duration-150 gap-2 w-full hover:bg-fill-100 ${focused ? "bg-fill-100 outline -outline-offset-1 outline-ink/[0.18]" : "bg-transparent"}`}
                            >
                                <Search className="w-3.5 h-3.5 shrink-0 text-tone-300" />
                                <span className="text-12 text-tone-600 truncate">{item.name}</span>
                            </button>
                        </div>
                    );
                })}
            </>
        );
    };

    /**
     * True only until the very first search of this mount comes back.
     *
     * Navigating home → search mounts this component with an empty list, so
     * without the guard the debounce plus the IPC round-trip left the web and
     * AI fallbacks sitting alone for a moment, which reads as "no results"
     * right before the real list lands.
     *
     * It used to also require `results.length === 0`, as a stand-in for "we
     * haven't resolved anything yet". That holds right up until a query
     * genuinely has no local matches, and from then on *every* keystroke
     * satisfied it, blanking the panel for the length of a round-trip and
     * flashing the web and AI rows back in. `resolvedFor` already records
     * whether anything has resolved, so ask it directly.
     */
    const settling = resolvedFor === null;

    const renderWebRow = (itemIndex: number) => {
        if (!webEntry) return null;
        const { resolved } = webEntry;
        const focused = focusedIndex === itemIndex;
        const localCount = results.length;
        // Only bangs get a favicon: their domain comes from the bang list and is
        // stable. A typed address is still half-written on most keystrokes, and
        // the favicon service answers those with a generic globe of its own.
        const faviconUrl = resolved.hasExplicitBang && resolved.bang.d
            ? `https://www.google.com/s2/favicons?sz=24&domain_url=${encodeURIComponent(resolved.bang.d)}`
            : null;
        const fallbackIcon = resolved.isDirectUrl
            ? <Globe className="w-5 h-5 shrink-0 text-tone-400" />
            : <Google className="w-6 h-6 shrink-0" />;

        return (
            <div
                key="web-row"
                ref={el => { itemRefs.current[itemIndex] = el; }}
                className={!promoteWeb && localCount > 0 ? "mt-2 pt-2 border-t border-line-050" : ""}
            >
                <button
                    onClick={() => openSearch(toHistoryEntry(resolved))}
                    tabIndex={0}
                    className={`cursor-pointer flex items-center justify-between py-2 px-3 rounded-lg select-none transition-colors duration-150 gap-3 w-full hover:bg-fill-100 ${focused ? "bg-fill-100 outline -outline-offset-1 outline-ink/[0.18]" : "bg-transparent"}`}
                >
                    <div className="flex items-center gap-2 min-w-0">
                        <FaviconOrIcon key={faviconUrl ?? "none"} src={faviconUrl}>
                            {fallbackIcon}
                        </FaviconOrIcon>
                        <span className="text-13 text-tone-800 truncate">
                            {resolved.isDirectUrl ? (
                                <>Go to <span className="text-ink font-medium">{resolved.searchTerm}</span></>
                            ) : resolved.searchTerm ? (
                                <>
                                    Search {resolved.bang.s} for{" "}
                                    <span className="text-ink font-medium">"{resolved.searchTerm}"</span>
                                </>
                            ) : (
                                <>Open <span className="text-ink font-medium">{resolved.bang.s}</span></>
                            )}
                        </span>
                    </div>
                    <span className="ml-auto opacity-70 text-12 cursor-default text-tone-500 shrink-0">
                        {resolved.isDirectUrl ? "Link" : "Web"}
                    </span>
                </button>
            </div>
        );
    };

    /**
     * Sits directly under the web row: the same "one Enter away" idea, aimed at
     * the chat rather than the browser.
     *
     * The sparkle used to be amber, which was the only saturated colour in an
     * otherwise monochrome list and read as a warning rather than a feature.
     * The row already says "AI" on the right.
     */
    const renderAiRow = (itemIndex: number) => {
        if (!aiEntry) return null;
        const focused = focusedIndex === itemIndex;
        return (
            <div key="ai-row" ref={el => { itemRefs.current[itemIndex] = el; }}>
                <button
                    onClick={() => openAi(aiEntry.name)}
                    tabIndex={0}
                    className={`cursor-pointer flex items-center justify-between py-2 px-3 rounded-lg select-none transition-colors duration-150 gap-3 w-full hover:bg-fill-100 ${focused ? "bg-fill-100 outline -outline-offset-1 outline-ink/[0.18]" : "bg-transparent"}`}
                >
                    <div className="flex items-center gap-2 min-w-0">
                        <Sparkles className="w-5 h-5 shrink-0 text-tone-400" />
                        <span className="text-13 text-tone-800 truncate">
                            Ask AI about <span className="text-ink font-medium">"{aiEntry.name}"</span>
                        </span>
                    </div>
                    <span className="ml-auto opacity-70 text-12 cursor-default text-tone-500 shrink-0">AI</span>
                </button>
            </div>
        );
    };

    const previewItem = showPreview && !isCmdCommand && !settling ? allResults[focusedIndex] ?? null : null;

    return (
        <TooltipProvider>
        <div className="flex flex-1 min-h-0 w-full">
        <ScrollArea ref={scrollAreaRef} className={`flex-1 min-w-0 ${showPreview ? "pl-5 pr-3" : "px-5"}`}>
            {isCmdCommand ? (
                <div>
                    <div className="text-center text-11 font-semibold tracking-widest uppercase text-tone-250 mb-2">CMD Command</div>
                    <div className="p-2 rounded-lg bg-fill-050">
                        {cmdCommand}
                    </div>
                </div>
            ) : settling ? (
                // Nothing has come back for this query yet. Rendering now would
                // show the web and AI fallbacks on their own for a frame, which
                // reads as "no results" right before the real list lands.
                <div className="h-95" aria-hidden />
            ) : (
                allResults.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-95 select-none">
                        <div className="relative mb-4">
                            <div className="absolute inset-0 blur-xl bg-fill-030 rounded-full" />
                            <div className="relative w-16 h-16 rounded-xl bg-fill-030 border border-line-060 flex items-center justify-center">
                                <SearchX className="w-7 h-7 text-tone-300" strokeWidth={1.5} />
                            </div>
                        </div>
                        <div className="text-13 font-medium text-tone-500">Nothing here</div>
                        <div className="text-11 text-tone-200 mt-1">Try a different search</div>
                    </div>
                ) : (
                    <>
                        {promoteWeb && renderWebBlock(0)}

                        {results.map((item, index) => {
                            const itemIndex = index + localOffset;
                            const isApp = item.type === "app";
                            return (
                                <div
                                    key={rowKeys[index]}
                                    ref={el => { itemRefs.current[itemIndex] = el; }}
                                >
                                    {item.type === "answer" ? (
                                        <AnswerRow item={item} highlighted={focusedIndex === itemIndex} onAction={runRowAction} />
                                    ) : levelControl(item) ? (
                                        <ControlRow
                                            item={item}
                                            highlighted={focusedIndex === itemIndex}
                                            state={levels[levelControl(item)!]}
                                            onSet={setLevel}
                                            onAction={runRowAction}
                                        />
                                    ) : (
                                    <QueryComponent
                                        item={item}
                                        highlighted={focusedIndex === itemIndex}
                                        pinApp={pinApp}
                                        unPinApp={unPinApp}
                                        isAppPinned={isApp ? isAppPinned(item) : false}
                                        logo={isApp ? logoMap.get(getLogoKey(item)) : undefined}
                                        fileIcon={iconFor(item)}
                                        triggerContextMenu={triggeredContextMenuIndex === itemIndex}
                                        onContextMenuOpenChange={handleContextMenuOpenChange}
                                        onAction={runRowAction}
                                    />
                                    )}
                                </div>
                            );
                        })}

                        {/* The block is one unit now, web row, AI row, then
                            the autocomplete, so it starts right after the
                            local results rather than being split around them. */}
                        {!promoteWeb && renderWebBlock(results.length)}
                    </>
                )
            )}
        </ScrollArea>
        {showPreview && (
            <PreviewPane
                item={previewItem}
                logo={previewItem?.type === "app" ? logoMap.get(getLogoKey(previewItem)) : undefined}
                fileIcon={previewItem ? iconFor(previewItem) : undefined}
                activeAction={previewFocused ? previewFocus!.action : -1}
                onAction={runPreviewAction}
            />
        )}
        </div>
        <ConfirmCommandDialog pending={pendingCommand} onConfirm={confirmPending} onCancel={cancelPending} />
        </TooltipProvider>
    );
}