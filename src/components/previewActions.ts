import {
    AppWindowIcon, Copy, Files, FolderOpen, FolderSearch, Link2, Play, Settings2, ShieldCheck, Sparkles, SquareArrowOutUpRight,
    SquareTerminal, type LucideIcon,
} from "lucide-react";
import { SearchQueryT } from "@/interfaces/searchQuery.ts";

export const COMMAND_TYPES = new Set(["command", "commandOpen", "commandConfirm", "commandConfirmOpen"]);

export type PreviewActionId =
    | "open" | "admin" | "openWith" | "browse"
    | "location" | "copyPath" | "copyFile"
    | "copyLink" | "copyCommand" | "editCommand"
    | "copyText" | "editSnippet";

export type PreviewAction = {
    id: PreviewActionId;
    label: string;
    icon: LucideIcon;
    /** Starts a new block in the right-click menu, which draws a line above it. */
    divided?: boolean;
};

const ABSOLUTE_PATH = /^([a-z]:[\\/]|[\\/]{2})/i;

/**
 * Where a result lives on disk, or "" when it doesn't. An app's `path` is its
 * shortcut when it has one and its exe otherwise; a Store app has neither,
 * and a Steam game's is a steam:// address. A command's `path` is its script
 * and a link's is its URL, so neither counts.
 */
export function diskPath(item: SearchQueryT): string {
    if (item.type === "file" || item.type === "folder") return item.path ?? "";
    if (item.type === "app") return [item.path, item.target].find(p => !!p && ABSOLUTE_PATH.test(p)) ?? "";
    return "";
}

/** Steam starts its own games, and a Store app has no exe to hand to an elevated launch. */
const canElevate = (item: SearchQueryT) => item.type === "app" && item.source !== "Steam" && !!(item.path || item.target);

/**
 * What can be done with a result, top to bottom. One list for the preview
 * pane, the arrow keys that walk it, and the right-click menu, so the three
 * can't offer different things for the same row. Only actions that will
 * actually work for this result are listed.
 */
export function previewActions(item: SearchQueryT | null): PreviewAction[] {
    if (!item) return [];
    const { type, path } = item;
    const isCommand = COMMAND_TYPES.has(type);
    if (type === "webSuggestion" && !path) return [];
    if (type === "answer") return [{ id: "open", label: "Copy answer", icon: Copy }];
    // The sliders are adjusted in place; the rest are a single press.
    if (type === "control") {
        if (path === "volume") return [{ id: "open", label: item.detail ? `Set to ${item.detail}%` : "Mute or unmute", icon: Play }];
        if (path === "brightness") return item.detail ? [{ id: "open", label: `Set to ${item.detail}%`, icon: Play }] : [];
        return [{ id: "open", label: "Press", icon: Play }];
    }
    // Opening a snippet shows its card and copies nothing; copying all of it
    // without the card is the explicit second choice.
    if (type === "snippet") {
        return [
            { id: "open", label: "Show", icon: SquareArrowOutUpRight },
            { id: "copyText", label: "Copy all", icon: Copy, divided: true },
            { id: "editSnippet", label: "Edit in Settings", icon: Settings2 },
        ];
    }

    const actions: PreviewAction[] = [{
        id: "open",
        label: isCommand ? "Run" : type === "askAi" ? "Ask AI" : "Open",
        icon: isCommand ? Play : type === "askAi" ? Sparkles : SquareArrowOutUpRight,
    }];
    if (canElevate(item)) actions.push({ id: "admin", label: "Run as administrator", icon: ShieldCheck });
    if (type === "file" && path) actions.push({ id: "openWith", label: "Open with…", icon: AppWindowIcon });
    // Look around inside it without leaving Volt. "Open" is still Explorer.
    if (type === "folder" && path) actions.push({ id: "browse", label: "Browse in Volt", icon: FolderSearch });

    if (diskPath(item)) {
        actions.push({
            id: "location",
            label: type === "folder" ? "Open folder location" : "Open file location",
            icon: FolderOpen,
            divided: true,
        });
        actions.push({ id: "copyPath", label: "Copy path", icon: Copy });
    }
    if (type === "file" && path) actions.push({ id: "copyFile", label: "Copy file", icon: Files });
    if (type === "link" && path) actions.push({ id: "copyLink", label: "Copy link", icon: Link2, divided: true });
    if (isCommand && path) {
        actions.push({ id: "copyCommand", label: "Copy command", icon: SquareTerminal, divided: true });
        // Built-in commands aren't listed in Settings, so there's nothing to edit.
        if (item.source === "custom") actions.push({ id: "editCommand", label: "Edit in Settings", icon: Settings2 });
    }
    return actions;
}
