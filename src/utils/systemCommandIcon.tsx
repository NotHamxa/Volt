import {
    Camera, Eraser, FileText, FolderOpen, Globe, History, Lock, LogOut, Minimize2, Monitor, Moon, MoonStar, Network, Power,
    RotateCw, Settings2, SquareTerminal, Trash2, Zap, type LucideIcon, type LucideProps,
} from "lucide-react";
import { createElement } from "react";

/**
 * The picture for a built-in system command, by its action id (see
 * electron/universal/systemCommands.js). Ids with a dot belong to one
 * platform: "win.displayExtend".
 */
const ICONS: Record<string, LucideIcon> = {
    shutdown: Power,
    restart: RotateCw,
    sleep: Moon,
    hibernate: MoonStar,
    lock: Lock,
    signOut: LogOut,
    openTrash: Trash2,
    emptyTrash: Trash2,
    showDesktop: Minimize2,
    flushDns: Network,
    copyPublicIp: Globe,
    openTerminal: SquareTerminal,
    openHostsFile: FileText,
    screenshot: Camera,
    clearTempFiles: Eraser,
    "win.systemProperties": Settings2,
    "win.systemRestore": History,
    "win.startupFolder": FolderOpen,
    "win.godMode": Settings2,
};

/** Drawn like any lucide icon: size, strokeWidth, className. */
export function SystemCommandIcon({ action, ...props }: { action: string } & LucideProps) {
    return createElement(action.includes(".display") ? Monitor : ICONS[action] ?? Zap, props);
}
