import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
    Square, PanelLeft, Pin, PinOff, Plus, Trash2, ArrowUp, ArrowDown, MessageCircle, RotateCcw, Pencil, Check, ShieldAlert,
    ScrollText, Paperclip, X, FileText, File as FileIcon, Image as ImageIcon, ClipboardPaste, Loader2,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import {
    InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea,
} from "@/components/ui/input-group.tsx";
import * as SelectPrimitive from "@radix-ui/react-select";
import {
    Select, SelectContent, SelectTrigger, SelectValue,
} from "@/components/ui/select.tsx";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";
import { Kbd } from "@/components/ui/kbd.tsx";
import { useChat, stepsOf, thoughtsOf } from "@/ai/useChat.ts";
import { useDrafts, NEW_DRAFT } from "@/ai/useDrafts.ts";
import { isReady } from "@/ai/readiness.ts";
import { isTouring } from "@/components/walkthroughState.ts";
import { LiveReveal } from "@/ai/liveReveal.tsx";
import { ModelPicker } from "@/ai/modelPicker.tsx";
import { Markdown, StreamingMarkdown } from "@/ai/markdown.tsx";
import { CopyButton } from "@/ai/copyButton.tsx";
import { onAiAsk, onAiFiles, takeAiAsk, takeAiFiles, useCapturedSelection, type AiAsk } from "@/ai/handoff.ts";
import { SentImage, PendingImage } from "@/ai/attachmentPreview.tsx";
import logo from "@/assets/icon.png";
import { providerLogo, providerLogoTint } from "@/ai/providerLogos.ts";
import { TurnTrace, TurnStats, LiveTurnStats } from "@/ai/turnTrace.tsx";
import { buildTimeline } from "@/ai/timeline.ts";
import { AgentView } from "@/ai/agentView.tsx";
import { matchesCombo } from "@/data/keybindings.ts";
import { getBinding } from "@/hooks/useKeybindings.ts";

/**
 * Which knobs apply to a given model. Providers whose controls are uniform
 * declare them once; Claude declares them per model, because the levels each
 * one accepts genuinely differ.
 */
function controlsFor(provider: AiProviderInfo | null | undefined, modelId: string): AiControl[] {
    if (!provider) return [];
    // No model picked means the CLI's default, which Claude lists as
    // "default", without this the mode picker vanished until one was chosen.
    const entry = provider.models.find(m => m.id === (modelId || "default"));
    return entry?.controls ?? provider.controls;
}

/** Matches the main process, which drops anything past it. */
const MAX_ATTACHMENTS = 10;
/** Pasted data crosses IPC as base64; a file on disk is only referenced. */
const MAX_PASTED_BYTES = 20 * 1024 * 1024;

type PendingAttachment = {
    id: string;
    name: string;
    size: number;
    image: boolean;
    /** Null while a pasted file's bytes are still being read. */
    input: AiAttachmentInput | null;
    /** An image's thumbnail, as an object URL, revoked once it's gone. */
    preview?: string;
};

function readBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

/**
 * A pasted, dropped or picked file, shown in the composer at once. One from
 * disk keeps its path and is ready; a screenshot on the clipboard has none, so
 * its bytes come along, read afterwards by readPasted.
 */
function toPending(file: File): PendingAttachment {
    const image = file.type.startsWith("image/");
    const path = window.ai.pathForFile(file);
    // Chromium names every clipboard image "image.png".
    const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "bin";
    const name = path || (file.name && file.name !== "image.png") ? file.name : `Pasted image.${ext}`;
    return {
        id: crypto.randomUUID(),
        name,
        size: file.size,
        image,
        input: path ? { path, name } : null,
        preview: image ? URL.createObjectURL(file) : undefined,
    };
}

async function readPasted(file: File, name: string): Promise<AiAttachmentInput | null> {
    try {
        return { name, mimeType: file.type || "application/octet-stream", data: await readBase64(file) };
    } catch {
        return null;
    }
}

function formatSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * AI lives inside the launcher, not a second window, same 800x550 frame, same
 * footer. Built on the same primitives shadcn's AI chat components use
 * (input-group for the prompt, select for the toolbar dropdowns), so it
 * inherits their keyboard and focus behaviour rather than re-implementing it
 * with bare elements.
 */
export default function AiPage() {
    const [prompt, setPrompt] = useState("");
    const {
        chat, streaming, stopping, partial, error,
        thoughts, steps, plan, agentText, stats, startedAt, liveOutputTokens, permissions,
        send, rerun, cancel, openChat, newChat, respondPermission,
    } = useChat();
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();

    const [providers, setProviders] = useState<AiProviderInfo[]>([]);
    const [providerId, setProviderId] = useState("");
    const [model, setModel] = useState("");
    const [settings, setSettings] = useState<Record<string, string>>({});
    // Whether clicking away leaves the window up while this view is open.
    const [keepOpen, setKeepOpen] = useState(true);
    const [chats, setChats] = useState<AiChatSummary[]>([]);
    const [customModels, setCustomModels] = useState<Record<string, string[]>>({});
    const [running, setRunning] = useState<string[]>([]);
    // Following the newest message. Set from real intent, never inferred
    // from a position we ourselves just wrote.
    const [following, setFollowing] = useState(true);

    const scrollRef = useRef<HTMLDivElement>(null);
    // The composer grows, a long prompt, an approval docked on top, and
    // the transcript has to clear whatever height it has right now.
    const composerRef = useRef<HTMLDivElement>(null);
    const [composerHeight, setComposerHeight] = useState(112);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
    // A file being dragged over the view, so the composer can say it'll take it.
    const [dragging, setDragging] = useState(false);
    const dragDepth = useRef(0);
    const seededRef = useRef(false);
    // The text selected in the app Volt was opened over, while that's still so.
    const capturedSelection = useCapturedSelection();
    const lastChatIdRef = useRef<string | null>(null);

    // Each conversation has its own prompt box contents. `shownKeyRef` names
    // whose draft is in the box right now: a chat id, or the unsaved new
    // chat. It moves the moment a switch is asked for, not when the chat
    // finishes loading, so stepping quickly can't file one chat's text under
    // another.
    const { load: loadDrafts, get: getDraft, set: setDraft, move: moveDraft, clear: clearDrafts } = useDrafts();
    const shownKeyRef = useRef(NEW_DRAFT);
    const promptRef = useRef("");
    // Files waiting in chats you've stepped away from. Session only: pasted
    // data can run to megabytes, which is no thing to keep in the settings file.
    const stashedFiles = useRef(new Map<string, PendingAttachment[]>());
    const attachmentsRef = useRef(attachments);
    useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
    const attachmentsLoading = attachments.some(a => !a.input);
    // Set when a send is about to give the new chat its id; what was typed
    // meanwhile belongs to that chat, not to the next new one.
    const carryToNewChat = useRef(false);
    // Arrived with a question to send, so the box starts empty rather than
    // showing the saved new-chat draft over it.
    const seededOnMount = useRef(searchParams.has("prompt"));
    // The conversation list shown briefly while stepping through it.
    const [peeking, setPeeking] = useState(false);
    const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Whose answer this is. The Volt logo said nothing about which backend was
    // running, and with several configured that is the one thing the mark
    // should tell you. Falls back to Volt's own when a provider ships no
    // artwork, so the slot is never empty.
    const mark = providerLogo(providerId) ?? logo;
    const markTint = providerLogoTint(providerId);

    const provider = useMemo(
        () => providers.find(p => p.id === providerId) ?? null,
        [providers, providerId],
    );

    // A model can narrow its provider's knobs, Claude's Haiku takes no effort
    // level at all, so the model's own list wins when it declares one.
    const controls = useMemo(() => controlsFor(provider, model), [provider, model]);

    // What a turn "cost" is only real money on an API key; on a plan it's a
    // notional figure that would read as a bill.
    const showCost = provider?.billing?.mode === "api-key";


    // Declared before the hooks below, which use them as dependencies. A `const`
    // is in its temporal dead zone until this line runs, so leaving these at the
    // foot of the component threw on every render of this view.
    const messages = chat?.messages ?? [];
    const empty = messages.length === 0;

    // A subagent opened on its own, over the chat. Tied to the chat it came
    // from, so switching conversations closes it without an effect.
    const [agentView, setAgentView] = useState<{ chatId: string; index: number; id: string } | null>(null);
    const openAgent = agentView && agentView.chatId === chat?.id && messages[agentView.index] ? agentView : null;
    const closeAgent = useCallback(() => setAgentView(null), []);

    /**
     * Models for one provider, fetched on demand and merged in.
     *
     * The provider list arrives without catalogues: reading them costs a CLI
     * spawn each, and waiting on all of them held the toolbar empty for about
     * two seconds. Only the provider actually in use is paid for.
     */
    const loadingModels = useRef(new Set<string>());
    const ensureModels = useCallback(async (id: string) => {
        if (!id || loadingModels.current.has(id)) return;
        loadingModels.current.add(id);
        const models = await window.ai.providerModels(id);
        setProviders(list => list.map(p => (p.id === id ? { ...p, models } : p)));
    }, []);

    /** Remembering a hand-typed id is the only way an unadvertised model can
     *  join the list, so it is persisted rather than kept for the session. */
    const rememberModel = useCallback((id: string, modelId: string) => {
        setCustomModels(current => {
            const existing = current[id] ?? [];
            if (existing.includes(modelId)) return current;
            const next = { ...current, [id]: [...existing, modelId] };
            window.ai.setPrefs({ customModels: next });
            return next;
        });
    }, []);

    const forgetModel = useCallback((id: string, modelId: string) => {
        setCustomModels(current => {
            const next = { ...current, [id]: (current[id] ?? []).filter(m => m !== modelId) };
            window.ai.setPrefs({ customModels: next });
            return next;
        });
    }, []);

    const refreshChats = useCallback(async () => {
        const [list, active] = await Promise.all([
            window.ai.listChats(),
            window.ai.activeTurns(),
        ]);
        setChats(list);
        setRunning(active);
    }, []);

    // Turns finish in conversations that aren't open, so the list is refreshed
    // on any turn ending rather than only on the active chat changing.
    useEffect(() => {
        const detach = window.ai.onChunk((chunk) => {
            if (chunk.type === "done") refreshChats();
        });
        return detach;
    }, [refreshChats]);

    useEffect(() => {
        (async () => {
            const [list, prefs] = await Promise.all([
                window.ai.listProviders(),
                window.ai.getPrefs(),
            ]);
            // Nothing to chat with yet. The setup guide is in Settings, so
            // that's where this goes instead of an empty box that can only fail.
            // Not mid-tour, though: the tour is showing you this view.
            if (!list.some(isReady) && !isTouring()) {
                navigate("/settings?section=ai&setup=1", { replace: true });
                return;
            }
            setProviders(list);
            setKeepOpen(prefs.keepOpen);
            window.ai.setKeepOpen(prefs.keepOpen);

            // Settings pick the starting point; fall back to whatever is usable
            // if the saved provider has since gone away or been signed out.
            const saved = list.find(p => p.id === prefs.providerId);
            const chosen = saved && isReady(saved) ? saved : list.find(isReady);
            if (chosen) {
                setProviderId(chosen.id);
                // The saved id is enough to label the control immediately; the
                // catalogue only matters once the picker is opened.
                setModel(chosen === saved ? prefs.model ?? "" : "");
                setSettings(prefs.settings[chosen.id] ?? {});
                ensureModels(chosen.id);
            }
            setCustomModels(prefs.customModels ?? {});
            await refreshChats();
        })();
    }, [refreshChats, ensureModels, navigate]);

    // Reload the history list whenever the active chat is written to. Guarded so
    // a slow read can't set state after the view has been left.
    useEffect(() => {
        let cancelled = false;
        (async () => {
            const list = await window.ai.listChats();
            if (!cancelled) setChats(list);
        })();
        return () => { cancelled = true; };
    }, [chat?.updatedAt]);

    const showPrompt = useCallback((text: string) => {
        promptRef.current = text;
        setPrompt(text);
    }, []);

    // The new chat's draft, from the last session.
    useEffect(() => {
        let cancelled = false;
        loadDrafts().then(() => {
            if (cancelled || seededOnMount.current || shownKeyRef.current !== NEW_DRAFT) return;
            if (!promptRef.current) showPrompt(getDraft(NEW_DRAFT));
        });
        return () => { cancelled = true; };
    }, [loadDrafts, getDraft, showPrompt]);

    // A new chat getting its id on its first send keeps whatever was typed
    // while that was happening.
    useEffect(() => {
        const id = chat?.id;
        if (!id || !carryToNewChat.current) return;
        carryToNewChat.current = false;
        moveDraft(shownKeyRef.current, id);
        shownKeyRef.current = id;
    }, [chat?.id, moveDraft]);

    /** Puts away the box's contents and brings out `target`'s. */
    const showDraft = useCallback((target: string) => {
        const from = shownKeyRef.current;
        if (from === target) return;
        shownKeyRef.current = target;
        setDraft(from, promptRef.current);
        showPrompt(getDraft(target));
        setAttachments(current => {
            stashedFiles.current.set(from, current);
            return stashedFiles.current.get(target) ?? [];
        });
    }, [setDraft, getDraft, showPrompt]);

    useLayoutEffect(() => {
        const el = composerRef.current;
        if (!el) return;
        const observer = new ResizeObserver(() => setComposerHeight(el.offsetHeight));
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Hold the launcher open while this view is mounted, clicking away mid
    // answer must not dismiss the window and lose the stream.
    useEffect(() => {
        window.ai.setMode(true);
        return () => window.ai.setMode(false);
    }, []);

    // That hold is what the pin shows, and turns off. Without it, a window
    // that suddenly stopped hiding on blur looked like a bug.
    const toggleKeepOpen = useCallback(() => {
        const next = !keepOpen;
        setKeepOpen(next);
        window.ai.setKeepOpen(next);
        window.ai.setPrefs({ keepOpen: next });
    }, [keepOpen]);

    const removeAttachment = useCallback((id: string) => {
        setAttachments(current => {
            const gone = current.find(a => a.id === id);
            if (gone?.preview) URL.revokeObjectURL(gone.preview);
            return current.filter(a => a.id !== id);
        });
    }, []);

    /**
     * A pasted file's bytes, read in. Its tile may since have been put away
     * with another chat's draft, so the stash is updated too; one removed
     * in the meantime is simply not found.
     */
    const settleAttachment = useCallback((id: string, input: AiAttachmentInput | null) => {
        if (!input) {
            for (const [key, list] of stashedFiles.current) {
                const gone = list.find(a => a.id === id);
                if (!gone) continue;
                if (gone.preview) URL.revokeObjectURL(gone.preview);
                stashedFiles.current.set(key, list.filter(a => a.id !== id));
            }
            removeAttachment(id);
            window.electron.notify("File not attached", "It couldn't be read. Save it to a file and attach that instead.");
            return;
        }
        const fill = (list: PendingAttachment[]) => list.map(a => (a.id === id ? { ...a, input } : a));
        for (const [key, list] of stashedFiles.current) stashedFiles.current.set(key, fill(list));
        setAttachments(fill);
    }, [removeAttachment]);

    // Tiles go in as soon as files arrive, a large paste takes a moment to
    // read, and until now nothing showed it had been taken at all.
    const addFiles = useCallback((files: File[]) => {
        if (!files.length) return;
        const fits = files.filter(f => window.ai.pathForFile(f) || f.size <= MAX_PASTED_BYTES);
        if (fits.length < files.length) {
            window.electron.notify("Some files weren't attached", "Pasted data over 20 MB can't be sent. Save it to a file and attach that instead.");
        }
        if (!fits.length) return;

        const room = MAX_ATTACHMENTS - attachmentsRef.current.length;
        if (fits.length > room) window.electron.notify("Too many files", `Up to ${MAX_ATTACHMENTS} files can go with one message.`);
        const added = fits.slice(0, Math.max(0, room)).map(file => ({ file, pending: toPending(file) }));
        if (!added.length) return;

        // Ahead of the re-render, so a second paste straight after counts these.
        attachmentsRef.current = [...attachmentsRef.current, ...added.map(a => a.pending)];
        setAttachments(current => [...current, ...added.map(a => a.pending)]);
        for (const { file, pending } of added) {
            if (!pending.input) readPasted(file, pending.name).then(input => settleAttachment(pending.id, input));
        }
        inputRef.current?.focus();
    }, [settleAttachment]);

    // Thumbnails still in the composer, or put away with another chat's
    // draft, when the view is left.
    useEffect(() => {
        const stash = stashedFiles.current;
        return () => {
            const all = [...attachmentsRef.current, ...[...stash.values()].flat()];
            for (const a of all) if (a.preview) URL.revokeObjectURL(a.preview);
        };
    }, []);

    /** Sends what's in the box. */
    const submit = useCallback((text: string) => {
        if (!providerId || (!text.trim() && !attachments.length) || streaming || attachmentsLoading) return;
        // Sending is an explicit request to see what comes back, so re-follow
        // the bottom even if you had scrolled away to re-read something.
        setFollowing(true);
        if (!chat) carryToNewChat.current = true;
        send(text, { providerId, model: model || undefined, settings }, attachments.flatMap(a => (a.input ? [a.input] : [])))
            .then(refreshChats);
        showPrompt("");
        setDraft(shownKeyRef.current, "");
        for (const a of attachments) if (a.preview) URL.revokeObjectURL(a.preview);
        setAttachments([]);
    }, [providerId, streaming, attachmentsLoading, send, model, settings, refreshChats, attachments, chat, showPrompt, setDraft]);

    /**
     * A conversation remembers its own setup. Changing provider or model is a
     * deliberate choice for *this* thread, so it's written to the chat rather
     * than to the global defaults, reopening it lands you back where you were.
     */
    const applyConfig = useCallback((patch: {
        providerId?: string;
        model?: string;
        settings?: Record<string, string>;
    }) => {
        if (patch.providerId !== undefined) setProviderId(patch.providerId);
        if (patch.model !== undefined) setModel(patch.model);
        if (patch.settings !== undefined) setSettings(patch.settings);
        const activeId = chat?.id;
        if (activeId) window.ai.updateChatConfig(activeId, patch);
    }, [chat?.id]);

    /** Saves one control as the provider's default, leaving its others alone. */
    const rememberDefault = useCallback(async (provider: string, controlId: string, value: string) => {
        const prefs = await window.ai.getPrefs();
        await window.ai.setPrefs({ settings: { [provider]: { ...prefs.settings[provider], [controlId]: value } } });
    }, []);

    /**
     * A new conversation starts in the remembered access mode, not in
     * whichever one the chat open before it happened to use.
     */
    const startFromDefaults = useCallback(async () => {
        const sticky = controls.filter(c => c.sticky);
        if (!sticky.length) return;
        const saved = (await window.ai.getPrefs()).settings[providerId] ?? {};
        setSettings(current => ({
            ...current,
            ...Object.fromEntries(sticky.map(c => [c.id, saved[c.id] ?? c.default])),
        }));
    }, [controls, providerId]);

    // Opening a stored chat restores the provider, model and controls it was
    // last used with. Guarded against a provider that has since gone away.
    const openStoredChat = useCallback(async (id: string) => {
        showDraft(id);
        const loaded = await openChat(id);
        if (!loaded) return;
        const provider = providers.find(p => p.id === loaded.providerId);
        if (!provider) return;
        setFollowing(true);
        setProviderId(provider.id);
        setModel(loaded.model ?? "");
        setSettings(loaded.settings ?? {});
        ensureModels(provider.id);
    }, [openChat, providers, ensureModels, showDraft]);

    /** A blank conversation, with whatever was left typed in the last one. */
    const startNewChat = useCallback(() => {
        showDraft(NEW_DRAFT);
        newChat();
        startFromDefaults();
        setFollowing(true);
        inputRef.current?.focus();
    }, [showDraft, newChat, startFromDefaults]);

    // A question about files picked elsewhere (the selection hotkey, or
    // Explorer's menu). It goes out by itself, in a conversation of its own.
    // Two steps: the old conversation has to be let go, and a provider chosen,
    // before anything can be sent.
    const [waitingAsk, setWaitingAsk] = useState<AiAsk | null>(null);
    // From the ask arriving until its message is in the conversation: the
    // files are being read and attached, and the view says so.
    const [loadingAsk, setLoadingAsk] = useState(false);
    useEffect(() => {
        const collect = () => {
            const ask = takeAiAsk();
            if (!ask) return;
            // Its own draft key, so a half-typed new chat is left as it was.
            showDraft("ask");
            newChat();
            startFromDefaults();
            setWaitingAsk(ask);
            setLoadingAsk(true);
        };
        collect();
        return onAiAsk(collect);
    }, [showDraft, newChat, startFromDefaults]);
    useEffect(() => {
        if (!waitingAsk || chat || !providerId || streaming) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- sending it is what clears it
        setWaitingAsk(null);
        carryToNewChat.current = true;
        setFollowing(true);
        send(waitingAsk.prompt, { providerId, model: model || undefined, settings }, waitingAsk.files)
            .then(refreshChats)
            .finally(() => setLoadingAsk(false));
    }, [waitingAsk, chat, providerId, streaming, send, model, settings, refreshChats]);
    // The moment the message shows up, the loading line has done its job.
    const askArrived = loadingAsk && !!chat?.messages.length;
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the conversation appearing is what ends it
        if (askArrived) setLoadingAsk(false);
    }, [askArrived]);

    // Files sent here from outside the view, a screen snip taken with the
    // screenshot hotkey. They start a conversation of their own rather than
    // landing in whichever one happened to be open.
    useEffect(() => {
        const collect = () => {
            const files = takeAiFiles();
            if (!files.length) return;
            startNewChat();
            addFiles(files);
        };
        collect();
        return onAiFiles(collect);
    }, [startNewChat, addFiles]);

    /**
     * Steps through the conversation list: up toward the newest and then a
     * new chat, down toward the oldest. The list peeks open while the keys are
     * held, so you can see where you've landed.
     */
    const stepChat = useCallback((direction: 1 | -1) => {
        const order = [NEW_DRAFT, ...chats.map(c => c.id)];
        const at = Math.max(0, order.indexOf(shownKeyRef.current));
        const target = order[Math.min(order.length - 1, Math.max(0, at + direction))];
        setPeeking(true);
        if (peekTimer.current) clearTimeout(peekTimer.current);
        // In case the key-up is never seen, the window lost focus mid-press.
        peekTimer.current = setTimeout(() => setPeeking(false), 2000);
        if (target === shownKeyRef.current) return;
        if (target === NEW_DRAFT) startNewChat();
        else openStoredChat(target);
        inputRef.current?.focus();
    }, [chats, startNewChat, openStoredChat]);

    useEffect(() => () => { if (peekTimer.current) clearTimeout(peekTimer.current); }, []);

    // The new-chat and step shortcuts (Ctrl+N, Alt+Up/Down unless rebound).
    // Read per keypress, so a rebinding applies at once. A running turn is
    // left alone: it is owned by the main process and still writes its answer
    // to its own chat.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (matchesCombo(e, getBinding("ai-new-chat"))) {
                e.preventDefault();
                startNewChat();
            } else if (matchesCombo(e, getBinding("ai-prev-chat"))) {
                e.preventDefault();
                stepChat(-1);
            } else if (matchesCombo(e, getBinding("ai-next-chat"))) {
                e.preventDefault();
                stepChat(1);
            }
        };
        // The list closes once every modifier is let go, like Alt+Tab.
        const onKeyUp = (e: KeyboardEvent) => {
            if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            if (peekTimer.current) clearTimeout(peekTimer.current);
            setPeeking(false);
        };
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("keyup", onKeyUp);
        return () => {
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("keyup", onKeyUp);
        };
    }, [startNewChat, stepChat]);

    // Arrived from the launcher's "Ask AI" row with a question already typed.
    // It goes straight out, leaving the box, and any new-chat draft, alone.
    useEffect(() => {
        const seed = searchParams.get("prompt");
        if (!seed || seededRef.current || !providerId || streaming) return;
        seededRef.current = true;
        shownKeyRef.current = "seed";
        carryToNewChat.current = true;
        setFollowing(true);
        send(seed, { providerId, model: model || undefined, settings }).then(refreshChats);
        setSearchParams({}, { replace: true });
    }, [searchParams, providerId, streaming, send, model, settings, refreshChats, setSearchParams]);

    /**
     * Whether the view is following the bottom.
     *
     * Scroll events are dispatched asynchronously, but a live answer rewrites
     * scrollTop every frame, so a wheel-up was undone by the next frame before
     * its own event could unstick it, and the event then read "at bottom" and
     * kept following. That is the fighting.
     *
     * Two signals instead of one: a wheel or key press upward is unambiguous
     * intent and unsticks immediately, and scroll positions are only trusted
     * when they came from you rather than from us. Reaching the bottom again
     * resumes following.
     */
    const programmaticRef = useRef(false);

    /** Scrolls without the result being mistaken for the reader's own doing. */
    const scrollToBottom = useCallback((viewport: HTMLElement) => {
        if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 1) return;
        programmaticRef.current = true;
        viewport.scrollTop = viewport.scrollHeight;
        // Cleared on the next frame, so it holds whether the scroll event
        // arrives before or after.
        requestAnimationFrame(() => { programmaticRef.current = false; });
    }, []);

    useEffect(() => {
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        if (!viewport) return;

        const onScroll = () => {
            // Our own correction, not a decision by the reader.
            if (programmaticRef.current) return;
            setFollowing(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24);
        };
        // Reading is a deliberate act; act on it before the frame can undo it.
        const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) setFollowing(false); };
        const onKey = (e: KeyboardEvent) => {
            if (["ArrowUp", "PageUp", "Home"].includes(e.key)) setFollowing(false);
        };

        viewport.addEventListener("scroll", onScroll, { passive: true });
        viewport.addEventListener("wheel", onWheel, { passive: true });
        viewport.addEventListener("keydown", onKey);
        return () => {
            viewport.removeEventListener("scroll", onScroll);
            viewport.removeEventListener("wheel", onWheel);
            viewport.removeEventListener("keydown", onKey);
        };
    }, [empty]);

    const jumpToLatest = useCallback(() => {
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        setFollowing(true);
        if (viewport) scrollToBottom(viewport);
    }, [scrollToBottom]);

    // Follow the stream while following. Layout effect, so the jump happens
    // before an out-of-place position is ever painted.
    useLayoutEffect(() => {
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        if (!viewport || !following) return;

        scrollToBottom(viewport);

        // Radix measures the viewport asynchronously, so a freshly opened
        // conversation needs re-applying once the real height is known.
        const switched = chat?.id !== lastChatIdRef.current;
        lastChatIdRef.current = chat?.id ?? null;
        if (!switched) return;
        const frame = requestAnimationFrame(() => scrollToBottom(viewport));
        return () => cancelAnimationFrame(frame);
        // updatedAt covers a message's content changing without the count
        // changing, committing a streamed answer over its placeholder.
        // An approval prompt, or a step drawn below the text, must scroll
        // into view like new text.
    }, [chat?.id, chat?.messages.length, chat?.updatedAt, steps, thoughts, permissions.length, composerHeight, following, scrollToBottom]);

    // The reveal grows the answer between the view's own renders, so it asks
    // for the follow itself, once per frame it draws.
    const followingRef = useRef(following);
    useEffect(() => { followingRef.current = following; }, [following]);
    const followStream = useCallback(() => {
        if (!followingRef.current) return;
        const viewport = scrollRef.current?.querySelector<HTMLElement>("[data-radix-scroll-area-viewport]");
        if (viewport) scrollToBottom(viewport);
    }, [scrollToBottom]);


    // Files can be dropped anywhere in the view, not just on the box.
    const hasFiles = (e: DragEvent<HTMLDivElement>) => e.dataTransfer.types.includes("Files");

    /**
     * One assistant turn. The live one is drawn through LiveReveal, which
     * re-renders only this, every frame of the reveal, rather than the
     * whole view: the composer, its menus and every earlier message used to
     * re-render sixty times a second for as long as an answer streamed.
     */
    const renderAnswer = (m: AiMessage, i: number, isLast: boolean, live: boolean, body: string) => {
        // Live values while the turn runs; afterwards the
        // copy saved with the message, so every answer
        // keeps its own trail across reopens.
        const trailThoughts = live ? thoughts : thoughtsOf(m);
        const trailSteps = live ? steps : stepsOf(m);
        const trailPlan = live ? plan : m.plan;
        const turnStats = live ? stats : m.stats;
        // Text and the work between its pieces, in the
        // order they happened.
        const { parts, children } = buildTimeline(body, trailSteps, trailThoughts);
        // The plan is the turn's, not one stretch's: it
        // rides on the latest stretch of work, or gets
        // one of its own when there was no other.
        let planAt = parts.map(p => p.type).lastIndexOf("trace");
        if (planAt === -1 && (trailPlan?.length ?? 0) > 0) {
            parts.unshift({ type: "trace", key: "plan", items: [] });
            planAt = 0;
        }
        const firstTrace = parts.findIndex(p => p.type === "trace");
        const showTrail = parts.some(p => p.type === "trace");
        return (
            // min-w-0 so a wide table scrolls inside its
            // own box instead of stretching the row.
            <div key={i} className="group/msg self-start flex gap-2.5 w-full min-w-0">
                <img src={mark} alt="" className={`w-4 h-4 mt-0.5 shrink-0 object-contain opacity-50 ${markTint}`} />
                {live && !body && !showTrail ? (
                    <span className="flex items-center gap-1.5 text-11.5 text-tone-350">
                        <Spinner className="size-3" /> Thinking…
                        {startedAt !== null && (
                            <LiveTurnStats startedAt={startedAt} inputTokens={stats.inputTokens} outputTokens={liveOutputTokens} />
                        )}
                    </span>
                ) : (
                    <div className="min-w-0 flex-1">
                        {parts.map((part, p) => {
                            const isTail = p === parts.length - 1;
                            if (part.type === "trace") {
                                return (
                                    <TurnTrace
                                        key={part.key}
                                        items={part.items}
                                        childSteps={children}
                                        hiddenSteps={!live && p === firstTrace ? m.hiddenSteps : 0}
                                        plan={p === planAt ? trailPlan : null}
                                        onOpenAgent={chat ? (id) => setAgentView({ chatId: chat.id, index: i, id }) : undefined}
                                        // Only the stretch the turn is in now;
                                        // once text follows it, it is done.
                                        running={live && isTail}
                                    />
                                );
                            }
                            // While streaming, only the block being
                            // written is re-parsed; earlier pieces
                            // are finished and memoised.
                            return live && isTail
                                ? <StreamingMarkdown key={part.key}>{part.text}</StreamingMarkdown>
                                : <Markdown key={part.key}>{part.text}</Markdown>;
                        })}
                        {live && (
                            <span className="inline-block w-1.75 h-3.25 -mt-0.5 rounded-[1px] bg-ink/40 animate-pulse" />
                        )}
                        {/* Where the figures land once it's done. */}
                        {live && startedAt !== null && (
                            <div className="flex mt-1">
                                <LiveTurnStats startedAt={startedAt} inputTokens={stats.inputTokens} outputTokens={liveOutputTokens} />
                            </div>
                        )}
                        {/* Saved with the answer, so a failed
                            turn reopens as one rather than
                            as a blank reply. */}
                        {!live && m.error && (
                            <p className="mt-1 text-10.5 text-red-300/80 whitespace-pre-wrap break-words">{m.error}</p>
                        )}
                        {/* The figures stay in view; the
                            actions wait for a hover, so a
                            quiet transcript stays quiet. */}
                        {!live && (body || m.error || turnStats) && (
                            <div className="flex items-center gap-2 mt-1 min-w-0">
                            {turnStats && <TurnStats stats={turnStats} showCost={showCost} />}
                            <div className="flex items-center gap-0.5 -ml-1 opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity">
                                {body && <CopyButton getText={() => body} label="Copy message" />}
                                {/* Only while the text this was asked about is
                                    still selected in the app behind Volt. */}
                                {body && capturedSelection?.text && (
                                    <button
                                        onClick={async () => {
                                            const pasted = await window.electron.pasteText(body.trim());
                                            if (!pasted) window.electron.notify("Couldn't paste", "The answer is on your clipboard. Press Ctrl + V where you want it.");
                                        }}
                                        aria-label="Replace the selection with this"
                                        title="Replace the selection with this"
                                        className="flex items-center justify-center w-6 h-6 rounded-md text-tone-350 hover:text-tone-800 transition-colors cursor-pointer"
                                    >
                                        <ClipboardPaste size={11} />
                                    </button>
                                )}
                                {m.traceId && (
                                    <button
                                        onClick={async () => {
                                            const opened = await window.ai.openTrace(m.traceId!);
                                            if (!opened) window.electron.notify("Trace unavailable", "Only the most recent 40 turns keep a raw log.");
                                        }}
                                        aria-label="Open raw trace"
                                        title="Open raw trace (every event the CLI sent)"
                                        className="flex items-center justify-center w-6 h-6 rounded-md text-tone-350 hover:text-tone-800 transition-colors cursor-pointer"
                                    >
                                        <ScrollText size={11} />
                                    </button>
                                )}
                                {isLast && !streaming && (
                                    <button
                                        onClick={() => {
                                            setFollowing(true);
                                            rerun({ providerId, model: model || undefined, settings });
                                        }}
                                        aria-label="Ask again"
                                        title="Ask again"
                                        className="flex items-center justify-center w-6 h-6 rounded-md text-tone-350 hover:text-tone-800 transition-colors cursor-pointer"
                                    >
                                        <RotateCcw size={11} />
                                    </button>
                                )}
                            </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div
            className="relative flex-1 min-h-0 flex"
            onDragEnter={(e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                dragDepth.current++;
                setDragging(true);
            }}
            onDragOver={(e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "copy";
            }}
            onDragLeave={(e) => {
                if (!hasFiles(e)) return;
                dragDepth.current = Math.max(0, dragDepth.current - 1);
                if (dragDepth.current === 0) setDragging(false);
            }}
            onDrop={(e) => {
                if (!hasFiles(e)) return;
                e.preventDefault();
                dragDepth.current = 0;
                setDragging(false);
                addFiles(Array.from(e.dataTransfer.files));
            }}
        >
            <ChatSidebar
                chats={chats}
                activeId={chat?.id ?? null}
                running={running}
                peek={peeking}
                onOpen={(id) => { openStoredChat(id); inputRef.current?.focus(); }}
                onNew={startNewChat}
                onDelete={async (id) => {
                    await window.ai.deleteChat(id);
                    if (shownKeyRef.current === id) startNewChat();
                    setDraft(id, "");
                    stashedFiles.current.delete(id);
                    refreshChats();
                }}
                onDeleteAll={async () => {
                    await window.ai.deleteAllChats();
                    startNewChat();
                    clearDrafts(NEW_DRAFT);
                    for (const key of [...stashedFiles.current.keys()]) {
                        if (key !== NEW_DRAFT) stashedFiles.current.delete(key);
                    }
                    refreshChats();
                }}
                onRename={async (id, title) => {
                    await window.ai.renameChat(id, title);
                    refreshChats();
                }}
            />

            {/* Centred while empty, docked once a conversation starts. The prompt
                box keeps the same slot in this children array across both states,
                so the textarea node survives the switch and keeps focus. */}
            <div className={`relative flex-1 min-w-0 flex flex-col ${empty ? "justify-center" : ""}`}>
                {empty ? (
                    <div className="flex flex-col items-center gap-2.5 pb-5">
                        <img src={mark} alt="" className={`w-9 h-9 object-contain opacity-70 ${markTint}`} />
                        {loadingAsk ? (
                            <p className="flex items-center gap-2 text-12 text-tone-450">
                                <Loader2 size={13} className="animate-spin" />
                                Loading your files
                            </p>
                        ) : (
                            <p className="text-12 text-tone-350">Ask anything</p>
                        )}
                        {provider && !provider.available && (
                            <p className="text-10 text-amber-300/60 text-center max-w-xs">
                                {provider.detail}
                            </p>
                        )}
                    </div>
                ) : (
                    // Kept mounted under an open agent, so its place is kept too.
                    <ScrollArea ref={scrollRef} className={`flex-1 min-h-0 w-full px-4 ${openAgent ? "invisible" : ""}`}>
                        {/* Bottom padding clears the floating prompt box, so the
                            last message can still be read, and earlier ones
                            slide under the glass rather than stopping at it. */}
                        <div className="flex flex-col gap-3.5 pt-4" style={{ paddingBottom: composerHeight + 16 }}>
                            {messages.map((m, i) => {
                                const isLast = i === messages.length - 1;
                                const live = isLast && m.role === "assistant" && streaming;

                                if (m.role === "user") {
                                    return (
                                        <div key={i} className="group/msg self-end flex flex-col items-end gap-1 max-w-[82%] min-w-0">
                                            {!!m.attachments?.length && (
                                                <div className="flex flex-wrap items-end justify-end gap-1.5 max-w-full">
                                                    {/* Pictures as themselves; other files as chips. */}
                                                    {m.attachments.map((a, j) => a.kind === "image" ? (
                                                        <SentImage key={j} chatId={chat?.id} attachment={a} />
                                                    ) : (
                                                        <AttachmentChip
                                                            key={j}
                                                            name={a.name}
                                                            size={a.size}
                                                            kind={a.kind}
                                                            onOpen={async () => {
                                                                const opened = chat ? await window.ai.openAttachment(chat.id, a.path) : false;
                                                                if (!opened) window.electron.notify("File unavailable", `${a.name} has been moved or deleted.`);
                                                            }}
                                                        />
                                                    ))}
                                                </div>
                                            )}
                                            {m.content && (
                                                <div className="flex items-start gap-1 max-w-full min-w-0">
                                                    <div className="opacity-0 group-hover/msg:opacity-100 focus-within:opacity-100 transition-opacity mt-1">
                                                        <CopyButton getText={() => m.content} label="Copy message" />
                                                    </div>
                                                    {/* wrap-anywhere, not break-words: break-words
                                                        doesn't lower a flex item's minimum width,
                                                        so one long unbroken string (a key, a URL)
                                                        stretched the bubble off the side instead
                                                        of wrapping. */}
                                                    <div className="min-w-0 rounded-2xl rounded-br-md bg-fill-070 border border-line-060 px-3.5 py-2 text-12.5 leading-relaxed text-tone-850 whitespace-pre-wrap wrap-anywhere">
                                                        {m.content}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                }

                                if (!live) return renderAnswer(m, i, isLast, false, m.content);
                                return (
                                    <LiveReveal key={i} text={partial} settled={!streaming || stopping} onReveal={followStream}>
                                        {shown => renderAnswer(m, i, isLast, true, shown)}
                                    </LiveReveal>
                                );
                            })}
                        </div>

                        {error && (
                            <div className="mb-3 px-2.5 py-1.5 rounded-lg bg-red-400/[0.08] border border-red-400/20">
                                <p className="text-10.5 text-red-300/80">{error}</p>
                            </div>
                        )}
                    </ScrollArea>
                )}

                {/* Its own prompt box, the launcher's search input stays out of
                    the way while this view is open. */}
                {/* Offered while the reader has scrolled away, so following can
                    be resumed without hunting for the bottom by hand. */}
                {openAgent && (() => {
                    const m = messages[openAgent.index];
                    const live = openAgent.index === messages.length - 1 && streaming;
                    return (
                        <AgentView
                            key={openAgent.id}
                            agentId={openAgent.id}
                            steps={live ? steps : stepsOf(m)}
                            agentText={live ? agentText : m.agentText ?? {}}
                            live={live}
                            bottomInset={composerHeight}
                            onOpen={(id) => setAgentView({ ...openAgent, id })}
                            onBack={() => {
                                // A nested agent goes back to the one that started it.
                                const parentId = (live ? steps : stepsOf(m)).find(s => s.id === openAgent.id)?.parentId;
                                if (parentId) setAgentView({ ...openAgent, id: parentId });
                                else closeAgent();
                            }}
                        />
                    );
                })()}

                {!empty && !following && !openAgent && (
                    <button
                        onClick={jumpToLatest}
                        style={{ bottom: composerHeight + 8 }}
                        className="absolute left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-line-100 bg-surface-float/[0.92] shadow-[0_4px_14px_var(--shadow-1)] text-10.5 text-tone-650 hover:text-tone-900 hover:border-ink/[0.18] transition-colors cursor-pointer animate-in fade-in slide-in-from-bottom-1 duration-150"
                    >
                        <ArrowDown size={11} />
                        {streaming ? "Jump to latest" : "Jump to bottom"}
                    </button>
                )}

                {/* Floats over the transcript once a conversation starts, so the
                    frosted panel has something moving behind it to blur. */}
                <div ref={composerRef} className={empty ? "shrink-0 px-4 pr-5" : "absolute inset-x-0 bottom-3 z-30 px-4 pr-5"}>
                    {/* Claude asking before it runs a command, writes a file
                        or fetches a URL. Nothing proceeds until answered. */}
                    {streaming && (
                        <div className={empty ? "mx-auto max-w-140" : ""}>
                            <PermissionTray requests={permissions} onDecide={respondPermission} />
                        </div>
                    )}
                    <TooltipProvider delayDuration={300}>
                        <InputGroup
                            data-walkthrough="ai-composer"
                            className={`mx-auto w-full rounded-2xl border-line-090 bg-surface-float/[0.6] backdrop-blur-2xl backdrop-saturate-150 shadow-[0_6px_26px_var(--shadow-1)] transition-colors focus-within:border-ink/[0.18] has-[[data-slot=input-group-control]:focus-visible]:ring-0 ${empty ? "max-w-140" : ""} ${dragging ? "border-dashed border-sky-300/50" : ""}`}
                        >
                            {attachments.length > 0 && (
                                <InputGroupAddon align="block-start" className="flex-wrap items-end gap-1.5 px-2.5 pt-2.5 pb-0 cursor-default">
                                    {attachments.map(a => a.preview ? (
                                        <PendingImage
                                            key={a.id}
                                            name={a.name}
                                            src={a.preview}
                                            loading={!a.input}
                                            onRemove={() => removeAttachment(a.id)}
                                        />
                                    ) : (
                                        <AttachmentChip
                                            key={a.id}
                                            name={a.name}
                                            size={a.size}
                                            kind={a.image ? "image" : "file"}
                                            preview={a.preview}
                                            loading={!a.input}
                                            onRemove={() => removeAttachment(a.id)}
                                        />
                                    ))}
                                </InputGroupAddon>
                            )}
                            <InputGroupTextarea
                                ref={inputRef}
                                value={prompt}
                                autoFocus
                                onChange={(e) => {
                                    showPrompt(e.target.value);
                                    setDraft(shownKeyRef.current, e.target.value);
                                }}
                                onPaste={(e) => {
                                    const files = Array.from(e.clipboardData.files);
                                    if (!files.length) return;
                                    // Copying from Word or a web page puts a picture of
                                    // the selection on the clipboard beside the text.
                                    // Files from disk are always attachments; a bare
                                    // image only when there's no text to paste instead.
                                    const fromDisk = files.some(f => window.ai.pathForFile(f));
                                    if (!fromDisk && e.clipboardData.getData("text/plain")) return;
                                    e.preventDefault();
                                    addFiles(files);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && !e.shiftKey) {
                                        e.preventDefault();
                                        submit(prompt);
                                    }
                                    // Escape falls through to the launcher's global
                                    // handler, which routes back to the search view.
                                }}
                                placeholder={dragging ? "Drop to attach…" : "Ask anything…"}
                                // field-sizing grows the box with the text instead
                                // of scrolling inside a fixed two rows.
                                className="field-sizing-content scrollbar-thin-shadcn min-h-11.5 max-h-32 px-3.5 pt-3 pb-1 text-12.5 leading-relaxed text-tone-850 placeholder:text-tone-250"
                            />

                            <InputGroupAddon align="block-end" className="gap-1 border-t border-line-050 px-2.5">
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <InputGroupButton
                                            size="icon-xs"
                                            onClick={() => fileInputRef.current?.click()}
                                            disabled={attachments.length >= MAX_ATTACHMENTS}
                                            aria-label="Attach files"
                                            className="rounded-md text-tone-400 hover:text-tone-800 hover:bg-fill-070"
                                        >
                                            <Paperclip className="size-3.25" />
                                        </InputGroupButton>
                                    </TooltipTrigger>
                                    <TooltipContent
                                        side="top"
                                        className="border border-line-100 bg-surface/[0.98] px-2 py-1 text-11 text-tone-700"
                                    >
                                        Attach files, or paste or drop them in
                                    </TooltipContent>
                                </Tooltip>
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    multiple
                                    hidden
                                    onChange={(e) => {
                                        addFiles(Array.from(e.target.files ?? []));
                                        e.target.value = "";
                                    }}
                                />
                                {/* Provider and model in one control, the
                                    provider list is only useful next to what it
                                    offers. */}
                                <div data-walkthrough="ai-model" className="flex items-center">
                                <ModelPicker
                                    providers={providers}
                                    providerId={providerId}
                                    model={model}
                                    onBrowse={ensureModels}
                                    customModels={customModels}
                                    onRemember={rememberModel}
                                    onForget={forgetModel}
                                    // Switching mid-answer left the finishing turn
                                    // writing one provider's thread id onto the
                                    // other's chat. Changeable again once it ends.
                                    disabled={streaming}
                                    onSelect={(nextProvider, nextModel) => {
                                        const p = providers.find(x => x.id === nextProvider);
                                        applyConfig({
                                            providerId: nextProvider,
                                            model: nextModel,
                                            // A different model may offer other
                                            // levels, or none at all.
                                            settings: Object.fromEntries(
                                                controlsFor(p, nextModel).map(c => [c.id, settings[c.id] ?? c.default]),
                                            ),
                                        });
                                    }}
                                />
                                </div>

                                {/* Only knobs this provider honours */}
                                {controls.map(control => (
                                    <div key={control.id} data-walkthrough={control.sticky ? "ai-mode" : undefined} className="flex items-center">
                                    <ControlSelect
                                        value={settings[control.id] ?? control.default}
                                        onChange={(v) => {
                                            applyConfig({ settings: { ...settings, [control.id]: v } });
                                            // The access mode is a standing choice, not
                                            // just this thread's: the next conversation
                                            // starts in it too.
                                            if (control.sticky) rememberDefault(providerId, control.id, v);
                                        }}
                                        options={control.options}
                                    />
                                    </div>
                                ))}

                                {/* One button for all three states, the way
                                    shadcn's prompt input does it, the stop
                                    target is exactly where you clicked send.
                                    Each state looks different, so pressing stop
                                    is visibly acknowledged instead of leaving
                                    you wondering whether it registered. */}
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <InputGroupButton
                                            size="icon-xs"
                                            variant="default"
                                            onClick={() => (streaming ? cancel() : submit(prompt))}
                                            disabled={stopping || (!streaming && ((!prompt.trim() && !attachments.length) || attachmentsLoading))}
                                            aria-label={stopping ? "Stopping" : streaming ? "Stop" : "Send"}
                                            className={`ml-auto relative rounded-full transition-colors disabled:opacity-100 ${
                                                stopping
                                                    ? "bg-fill-060 text-tone-350"
                                                    : streaming
                                                        ? "bg-red-400/[0.16] text-red-200/90 hover:bg-red-400/[0.26]"
                                                        : "bg-fill-140 text-tone-850 hover:bg-ink/[0.22] disabled:opacity-25"
                                            }`}
                                        >
                                            {/* A ring that turns while a turn is
                                                live, so the button reads as busy
                                                rather than merely differently
                                                shaped. It stops on stopping. */}
                                            {streaming && !stopping && (
                                                <span className="absolute inset-0 rounded-full border border-red-300/40 border-t-transparent animate-spin [animation-duration:1.1s]" />
                                            )}
                                            {stopping
                                                ? <Spinner className="size-3" />
                                                : streaming
                                                    ? <Square className="fill-current size-2.5" />
                                                    : <ArrowUp />}
                                        </InputGroupButton>
                                    </TooltipTrigger>
                                    <TooltipContent
                                        side="top"
                                        className="flex items-center gap-1.5 border border-line-100 bg-surface/[0.98] px-2 py-1 text-11 text-tone-700"
                                    >
                                        {stopping
                                            ? "Stopping…"
                                            : streaming
                                                ? "Stop generating"
                                                : attachmentsLoading
                                                    ? "Attaching files…"
                                                    : <>Send <Kbd className="bg-fill-100 text-tone-550">Enter</Kbd></>}
                                    </TooltipContent>
                                </Tooltip>
                            </InputGroupAddon>
                        </InputGroup>
                    </TooltipProvider>

                    {empty && error && (
                        <p className="mx-auto max-w-140 mt-2 text-10.5 text-red-300/80">{error}</p>
                    )}
                </div>
            </div>

            {/* Mirrors the conversations rail on the left, so it never sits
                over the transcript. */}
            <div className="w-9 shrink-0 flex flex-col items-center pt-2.5">
                <TooltipProvider delayDuration={300}>
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <button
                                onClick={toggleKeepOpen}
                                aria-pressed={keepOpen}
                                data-walkthrough="ai-pin"
                                aria-label={keepOpen ? "Kept open when you click away" : "Hides when you click away"}
                                className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                                    keepOpen
                                        ? "text-tone-600 bg-fill-060 hover:text-tone-850 hover:bg-fill-080"
                                        : "text-tone-300 hover:text-tone-700 hover:bg-fill-060"
                                }`}
                            >
                                {keepOpen ? <Pin size={14} className="fill-current" /> : <PinOff size={14} />}
                            </button>
                        </TooltipTrigger>
                        <TooltipContent
                            side="left"
                            className="max-w-56 border border-line-100 bg-surface/[0.98] px-2 py-1.5 text-11 leading-snug text-tone-700"
                        >
                            {keepOpen
                                ? <>Volt stays open when you click away, so an answer isn't lost mid-stream. Click to let it hide again. <span className="text-tone-400">Esc or the hotkey still closes it.</span></>
                                : "Volt hides when you click away, like the rest of the launcher. A running answer carries on in the background. Click to keep it open."}
                        </TooltipContent>
                    </Tooltip>
                </TooltipProvider>
            </div>
        </div>
    );
}

/**
 * A collapsed rail that expands into a panel, the way Claude's sidebar works.
 * A hover popover was the wrong shape here: it dismissed the moment the pointer
 * left the trigger, so a conversation could never actually be clicked. Closing
 * is deferred instead, and clicking the rail pins the panel open.
 */
function ChatSidebar({ chats, activeId, running, peek, onOpen, onNew, onDelete, onDeleteAll, onRename }: {
    chats: AiChatSummary[];
    activeId: string | null;
    /** Shown while stepping through conversations from the keyboard. */
    peek: boolean;
    /** Conversations with a turn still in flight, including unopened ones. */
    running: string[];
    onOpen: (id: string) => void;
    onNew: () => void;
    onDelete: (id: string) => void;
    onDeleteAll: () => void;
    onRename: (id: string, title: string) => void;
}) {
    const [hovering, setHovering] = useState(false);
    const [pinned, setPinned] = useState(false);
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [draft, setDraft] = useState("");
    const [confirmingAll, setConfirmingAll] = useState(false);
    const closeTimer = useRef<NodeJS.Timeout | null>(null);
    // An armed delete, a rename in progress or a pending clear-all keeps the
    // panel up, so the panel can't vanish out from under a half-finished action.
    const busy = confirmId !== null || renamingId !== null || confirmingAll;
    const open = hovering || pinned || busy || peek;
    const listRef = useRef<HTMLDivElement>(null);

    // Stepping past the bottom of what's visible scrolls the list along.
    useEffect(() => {
        if (!open || !activeId) return;
        listRef.current?.querySelector(`[data-chat-id="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
    }, [open, activeId]);

    // The panel overlaps the rail, so crossing between them fires a leave then
    // an enter. Deferring the close lets the enter cancel it.
    const openNow = () => {
        if (closeTimer.current) clearTimeout(closeTimer.current);
        setHovering(true);
    };
    const closeSoon = () => {
        if (closeTimer.current) clearTimeout(closeTimer.current);
        closeTimer.current = setTimeout(() => setHovering(false), 180);
    };
    useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

    const commitRename = (id: string) => {
        onRename(id, draft);
        setRenamingId(null);
        setDraft("");
    };

    return (
        <>
            <div
                className="w-9 shrink-0 flex flex-col items-center pt-2.5"
                onMouseEnter={openNow}
                onMouseLeave={closeSoon}
            >
                <button
                    onClick={() => setPinned(p => !p)}
                    aria-label="Conversations"
                    aria-expanded={open}
                    data-walkthrough="ai-history"
                    className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                        open ? "text-tone-700 bg-fill-070" : "text-tone-300 hover:text-tone-700 hover:bg-fill-060"
                    }`}
                >
                    <PanelLeft size={14} />
                </button>
            </div>

            {open && (
                <div
                    onMouseEnter={openNow}
                    onMouseLeave={closeSoon}
                    className="absolute left-0 top-0 bottom-0 z-40 w-56 flex flex-col rounded-r-xl border-r border-line-080 bg-surface-menu/[0.98] backdrop-blur-xl shadow-[8px_0_28px_var(--shadow-2)] animate-in fade-in slide-in-from-left-2 duration-150"
                >
                    <div className="flex items-center justify-between px-2 pt-2.5 pb-1.5">
                        <button
                            onClick={() => setPinned(p => !p)}
                            aria-label="Conversations"
                            className="p-1.5 rounded-md text-tone-500 hover:text-tone-800 hover:bg-fill-060 transition-colors cursor-pointer"
                        >
                            <PanelLeft size={14} />
                        </button>
                        {pinned && <span className="text-9 uppercase tracking-wide text-tone-200 pr-1">Pinned</span>}
                    </div>

                    <button
                        onClick={onNew}
                        className={`mx-2 flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-12 text-tone-750 hover:bg-fill-070 transition-colors cursor-pointer ${
                            peek && !activeId ? "bg-fill-080" : ""
                        }`}
                    >
                        <Plus size={14} className="text-tone-450" />
                        New chat
                    </button>

                    <p className="px-4 pt-3 pb-1 text-10 text-tone-250">Recents</p>

                    <ScrollArea ref={listRef} className="flex-1 min-h-0 px-2 pb-2">
                        {chats.length === 0 ? (
                            <p className="px-2 py-1.5 text-11 text-tone-200">No conversations yet</p>
                        ) : chats.map(c => (
                            <div
                                key={c.id}
                                data-chat-id={c.id}
                                // Leaving the row disarms it, so a half-pressed
                                // delete can't keep the panel pinned open.
                                onMouseLeave={() => setConfirmId(id => (id === c.id ? null : id))}
                                className={`group flex items-center rounded-lg transition-colors ${
                                    activeId === c.id ? "bg-fill-080" : "hover:bg-fill-050"
                                }`}
                            >
                                {renamingId === c.id ? (
                                    <input
                                        autoFocus
                                        value={draft}
                                        onChange={(e) => setDraft(e.target.value)}
                                        onBlur={() => commitRename(c.id)}
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") { e.preventDefault(); commitRename(c.id); }
                                            // Stop Escape reaching the launcher's
                                            // handler, which would leave the view.
                                            if (e.key === "Escape") {
                                                e.stopPropagation();
                                                setRenamingId(null);
                                            }
                                        }}
                                        className="flex-1 min-w-0 mx-1 my-0.5 px-1.5 py-1 rounded bg-fill-060 border border-line-120 text-11.5 text-tone-850 outline-none"
                                    />
                                ) : (
                                    <>
                                        <button
                                            onClick={() => onOpen(c.id)}
                                            className="flex-1 min-w-0 flex items-center gap-2.5 px-2 py-1.5 cursor-pointer"
                                        >
                                            {running.includes(c.id) ? (
                                                <span
                                                    title="Still answering"
                                                    className="relative flex w-3.25 h-3.25 shrink-0 items-center justify-center"
                                                >
                                                    <span className="absolute w-1.5 h-1.5 rounded-full bg-sky-400/70 animate-ping" />
                                                    <span className="w-1.5 h-1.5 rounded-full bg-sky-400/80" />
                                                </span>
                                            ) : (
                                                <MessageCircle size={13} className="shrink-0 text-tone-300" />
                                            )}
                                            <span className="block truncate text-left text-11.5 text-tone-700">{c.title}</span>
                                        </button>
                                        {/* Both live on the row itself rather
                                            than behind a menu, one click to
                                            rename, two to delete. */}
                                        <div className={`flex items-center shrink-0 mr-1 transition-opacity ${
                                            confirmId === c.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                                        }`}>
                                            {confirmId !== c.id && (
                                                <button
                                                    onClick={() => { setDraft(c.title); setRenamingId(c.id); }}
                                                    aria-label={`Rename ${c.title}`}
                                                    title="Rename"
                                                    className="p-1 rounded text-tone-300 hover:text-tone-800 hover:bg-fill-070 transition-colors cursor-pointer"
                                                >
                                                    <Pencil size={11} />
                                                </button>
                                            )}
                                            <button
                                                onClick={() => {
                                                    // Deleting a conversation can't be undone, so the
                                                    // first click only arms the button.
                                                    if (confirmId === c.id) {
                                                        onDelete(c.id);
                                                        setConfirmId(null);
                                                    } else {
                                                        setConfirmId(c.id);
                                                    }
                                                }}
                                                aria-label={confirmId === c.id ? `Confirm delete ${c.title}` : `Delete ${c.title}`}
                                                title={confirmId === c.id ? "Click again to delete" : "Delete"}
                                                className={`p-1 rounded transition-colors cursor-pointer ${
                                                    confirmId === c.id
                                                        ? "text-red-300/90 bg-red-400/[0.14]"
                                                        : "text-tone-300 hover:text-red-300/80 hover:bg-red-400/[0.08]"
                                                }`}
                                            >
                                                {confirmId === c.id ? <Check size={11} /> : <Trash2 size={11} />}
                                            </button>
                                        </div>
                                    </>
                                )}
                            </div>
                        ))}
                    </ScrollArea>

                    {chats.length > 0 && (
                        <div className="shrink-0 px-2 pb-2 pt-1 border-t border-line-060">
                            {confirmingAll ? (
                                <div className="flex items-center gap-1">
                                    <button
                                        onClick={() => { onDeleteAll(); setConfirmingAll(false); }}
                                        className="flex-1 px-2 py-1.5 rounded-md text-11 text-red-300/85 bg-red-400/[0.1] border border-red-400/20 hover:bg-red-400/[0.16] transition-colors cursor-pointer"
                                    >
                                        Delete {chats.length}
                                    </button>
                                    <button
                                        onClick={() => setConfirmingAll(false)}
                                        className="px-2 py-1.5 rounded-md text-11 text-tone-450 hover:text-tone-750 hover:bg-fill-060 transition-colors cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                </div>
                            ) : (
                                <button
                                    onClick={() => setConfirmingAll(true)}
                                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-11 text-tone-300 hover:text-red-300/80 hover:bg-red-400/[0.07] transition-colors cursor-pointer"
                                >
                                    <Trash2 size={12} /> Clear all conversations
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}
        </>
    );
}

/**
 * One attached file. In the composer it can be removed; in the transcript it
 * opens the file. Images show their thumbnail while it's still to hand.
 */
function AttachmentChip({ name, size, kind, preview, loading, onRemove, onOpen }: {
    name: string;
    size: number;
    kind: AiAttachment["kind"];
    preview?: string;
    /** Still being read in, so not ready to send. */
    loading?: boolean;
    onRemove?: () => void;
    onOpen?: () => void;
}) {
    const Icon = kind === "image" ? ImageIcon : kind === "text" ? FileText : FileIcon;
    const body = (
        <>
            {loading ? (
                <span className="flex w-6 h-6 shrink-0 items-center justify-center rounded bg-fill-070 text-tone-450">
                    <Spinner className="size-3" />
                </span>
            ) : preview ? (
                <img src={preview} alt="" className="w-6 h-6 shrink-0 rounded object-cover" />
            ) : (
                <span className="flex w-6 h-6 shrink-0 items-center justify-center rounded bg-fill-070 text-tone-450">
                    <Icon size={12} />
                </span>
            )}
            <span className="min-w-0 flex flex-col items-start leading-tight">
                <span className="max-w-36 truncate text-11 text-tone-750">{name}</span>
                <span className="text-9.5 text-tone-300 tabular-nums">{loading ? "Reading…" : formatSize(size)}</span>
            </span>
        </>
    );
    return (
        <div className="relative flex items-center max-w-full rounded-lg border border-line-080 bg-fill-040">
            {onOpen ? (
                <button
                    onClick={onOpen}
                    title={`Open ${name}`}
                    className="flex items-center gap-2 min-w-0 py-1 pl-1 pr-2.5 rounded-lg hover:bg-fill-060 transition-colors cursor-pointer"
                >
                    {body}
                </button>
            ) : (
                <div className="flex items-center gap-2 min-w-0 py-1 pl-1 pr-6">{body}</div>
            )}
            {onRemove && (
                <button
                    onClick={onRemove}
                    aria-label={`Remove ${name}`}
                    className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded text-tone-300 hover:text-tone-800 hover:bg-fill-080 transition-colors cursor-pointer"
                >
                    <X size={11} />
                </button>
            )}
        </div>
    );
}

/**
 * Tool calls waiting on the reader, attached to the top of the composer.
 *
 * They used to sit at the foot of the transcript, where the floating prompt
 * box covered them, on a short window the buttons ended up beneath it and
 * couldn't be clicked at all. Docked to the composer they grow it instead,
 * and the transcript makes room. One request at a time, oldest first; the
 * full command or path is shown, since a summary is not something you can
 * meaningfully approve.
 */
function PermissionTray({ requests, onDecide }: {
    requests: AiPermissionRequest[];
    onDecide: (permissionId: string, decision: AiPermissionDecision) => void;
}) {
    const request = requests[0];
    if (!request) return null;
    const planning = request.toolName === "ExitPlanMode";
    const button = "h-6 px-2.5 rounded-md text-10.5 transition-colors cursor-pointer";

    return (
        <div
            role="alertdialog"
            aria-label={request.title}
            className="mx-3 -mb-px px-3 pt-2.5 pb-2.5 rounded-t-xl border border-b-0 border-amber-400/25 bg-surface-float/[0.9] backdrop-blur-2xl shadow-[0_-6px_20px_var(--shadow-1)] animate-in fade-in slide-in-from-bottom-1 duration-150"
        >
            <div className="flex items-start gap-2">
                <ShieldAlert size={13} className="mt-px shrink-0 text-amber-300/80" />
                <p className="min-w-0 flex-1 text-11.5 text-tone-800 break-words">{request.title}</p>
                {requests.length > 1 && (
                    <span className="shrink-0 text-10 text-tone-300 tabular-nums">1 of {requests.length}</span>
                )}
            </div>

            {request.detail && (planning ? (
                <div className="mt-1.5 max-h-40 overflow-auto scrollbar-thin-shadcn px-2.5 py-1.5 rounded-md bg-fill-030 border border-line-070 text-11.5">
                    <Markdown>{request.detail}</Markdown>
                </div>
            ) : (
                <pre className="mt-1.5 max-h-24 overflow-auto scrollbar-thin-shadcn px-2 py-1.5 rounded-md bg-[var(--code-bg)] border border-line-070 font-mono text-10.5 leading-relaxed text-tone-700 whitespace-pre-wrap break-all">
                    {request.detail}
                </pre>
            ))}

            <div className="flex flex-wrap items-center justify-end gap-1.5 mt-2">
                <button
                    onClick={() => onDecide(request.permissionId, "deny")}
                    className={`${button} mr-auto text-red-300/85 hover:bg-red-400/[0.1]`}
                >
                    {planning ? "Keep planning" : "Deny"}
                </button>
                {!planning && (
                    <button
                        onClick={() => onDecide(request.permissionId, "allow-chat")}
                        title={`Don't ask again about ${request.toolName} in this conversation`}
                        className={`${button} bg-fill-050 border border-line-080 text-tone-650 hover:bg-fill-090 hover:text-tone-850`}
                    >
                        Allow {request.toolName} for this chat
                    </button>
                )}
                <button
                    onClick={() => onDecide(request.permissionId, "allow")}
                    className={`${button} bg-ink/[0.85] text-surface hover:bg-ink`}
                >
                    {planning ? "Start" : "Allow once"}
                </button>
            </div>
        </div>
    );
}

/**
 * Toolbar dropdown: a real listbox rather than a native <select>, so the popup
 * is themed with the rest of the app instead of being drawn by Windows. An
 * option's `detail` explains it in the menu only, the trigger stays one word
 *, and a dangerous choice tints the trigger so it can't be left on unnoticed.
 */
function ControlSelect({ value, onChange, options }: {
    value: string;
    onChange: (v: string) => void;
    options: AiControl["options"];
}) {
    if (options.length === 0) return null;
    const danger = options.find(o => o.id === value)?.danger;
    return (
        <Select value={value} onValueChange={onChange}>
            <SelectTrigger
                size="sm"
                className={`data-[size=sm]:h-6 w-fit max-w-37.5 gap-1 rounded-md border-none px-1.5 text-10.5 font-medium shadow-none focus-visible:ring-0 [&_svg]:size-3 ${
                    danger
                        ? "bg-amber-400/[0.12] text-amber-200/90 hover:bg-amber-400/[0.18] dark:bg-amber-400/[0.12] dark:hover:bg-amber-400/[0.18] [&_svg:not([class*='text-'])]:text-amber-200/70"
                        : "bg-transparent text-tone-450 hover:bg-fill-070 hover:text-tone-800 aria-expanded:bg-fill-070 aria-expanded:text-tone-800 dark:bg-transparent dark:hover:bg-fill-070 [&_svg:not([class*='text-'])]:text-tone-300"
                }`}
            >
                <SelectValue />
            </SelectTrigger>
            <SelectContent
                position="popper"
                className="min-w-36 max-w-72 rounded-lg border-line-090 bg-surface-menu/[0.97] backdrop-blur-md shadow-[0_8px_24px_var(--shadow-2)]"
            >
                {options.map(o => (
                    <SelectPrimitive.Item
                        key={o.id}
                        value={o.id}
                        className="relative flex flex-col items-start gap-0.5 w-full cursor-default select-none rounded-sm py-1.5 pl-2 pr-7 outline-hidden focus:bg-fill-070 data-[disabled]:opacity-50"
                    >
                        <span className="absolute right-2 top-2 flex size-3 items-center justify-center text-tone-500">
                            <SelectPrimitive.ItemIndicator><Check className="size-3" /></SelectPrimitive.ItemIndicator>
                        </span>
                        <span className={`text-11 ${o.danger ? "text-amber-200/90" : "text-tone-750"}`}>
                            <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                        </span>
                        {o.detail && <span className="text-10 leading-snug text-tone-300">{o.detail}</span>}
                    </SelectPrimitive.Item>
                ))}
            </SelectContent>
        </Select>
    );
}
