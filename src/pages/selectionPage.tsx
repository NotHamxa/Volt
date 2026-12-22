import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router";
import {
    Briefcase, Bug, File as FileIcon, Folder, GitCompare, Image as ImageIcon, Languages, Lightbulb, List, Loader2, MessageSquare,
    ScanText, Scissors, Smile, SpellCheck, TextSelect, WandSparkles,
    type LucideIcon,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import type { MainLayoutContext } from "@/pages/mainPage.tsx";
import { handAskToAi, useCapturedSelection, type SelectedFile } from "@/ai/handoff.ts";
import { comboParts } from "@/data/keybindings.ts";

type Action = {
    id: string;
    label: string;
    icon: LucideIcon;
    instruction: string;
    /** The answer is meant to take the selection's place, so it must be the text and nothing else. */
    rewrites: boolean;
};

const ACTIONS: Action[] = [
    {
        id: "fix", label: "Fix spelling and grammar", icon: SpellCheck, rewrites: true,
        instruction: "Fix the spelling, grammar and punctuation of the text below. Leave its wording, tone, language and formatting otherwise unchanged.",
    },
    {
        id: "improve", label: "Improve the writing", icon: WandSparkles, rewrites: true,
        instruction: "Rewrite the text below so it reads clearly and naturally. Keep its meaning, its language and roughly its length.",
    },
    {
        id: "shorter", label: "Make it shorter", icon: Scissors, rewrites: true,
        instruction: "Rewrite the text below to be noticeably shorter, keeping every important point and the language it is written in.",
    },
    {
        id: "professional", label: "Make it more professional", icon: Briefcase, rewrites: true,
        instruction: "Rewrite the text below in a professional, polite tone, keeping its meaning and the language it is written in.",
    },
    {
        id: "friendly", label: "Make it friendlier", icon: Smile, rewrites: true,
        instruction: "Rewrite the text below in a warm, friendly tone, keeping its meaning and the language it is written in.",
    },
    {
        id: "translate", label: "Translate to English", icon: Languages, rewrites: true,
        instruction: "Translate the text below into natural English.",
    },
    {
        id: "summarise", label: "Summarise", icon: List, rewrites: false,
        instruction: "Summarise the text below in a few short bullet points.",
    },
    {
        id: "explain", label: "Explain", icon: Lightbulb, rewrites: false,
        instruction: "Explain the text below in plain language. If it is code, say what it does and point out anything surprising.",
    },
];

const ONLY_THE_TEXT = "Reply with only the resulting text: no introduction, no quotation marks around it, and no notes afterwards.";

/** The prompt a chat is started with: what to do, then the selection, fenced off from it. */
function buildPrompt(instruction: string, text: string, rewrites: boolean): string {
    return `${instruction}${rewrites ? ` ${ONLY_THE_TEXT}` : ""}\n\n<text>\n${text}\n</text>`;
}

const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const CODE_FILE = /\.(js|jsx|mjs|cjs|ts|tsx|py|java|kt|c|h|cpp|hpp|cs|go|rs|rb|php|swift|sql|sh|bat|cmd|ps1|html|htm|css|scss|vue|svelte)$/i;

type FileAction = { id: string; label: string; icon: LucideIcon; instruction: string };

/** The usual asks for these files, going by what they are. */
function fileActions(files: SelectedFile[]): FileAction[] {
    const many = files.length > 1;
    const these = many ? "these" : "this";
    if (files.every(file => file.isFolder)) {
        const noun = many ? "folders" : "folder";
        return [
            { id: "contents", label: `What's in ${these} ${noun}?`, icon: Folder, instruction: `Look through ${these} ${noun} and tell me what ${many ? "they contain" : "it contains"} and how ${many ? "they are" : "it is"} organised.` },
            { id: "summarise", label: "Summarise the important files", icon: List, instruction: `Look through ${these} ${noun}, pick out the files that matter most, and summarise each in a line or two.` },
        ];
    }
    if (files.every(file => IMAGE_FILE.test(file.name))) {
        const noun = many ? "images" : "image";
        return [
            { id: "describe", label: `Describe ${these} ${noun}`, icon: ImageIcon, instruction: `Describe what is in ${these} ${noun}.` },
            { id: "text", label: "Copy out the text", icon: ScanText, instruction: `Write out all the text visible in ${these} ${noun}, exactly as it appears. Reply with only that text.` },
            { id: "explain", label: "Explain what it shows", icon: Lightbulb, instruction: `Explain what ${these} ${noun} ${many ? "show" : "shows"}, as if to someone who hasn't seen ${many ? "them" : "it"}.` },
        ];
    }
    const noun = many ? "files" : "file";
    const actions: FileAction[] = files.every(file => CODE_FILE.test(file.name))
        ? [
            { id: "explain", label: "Explain this code", icon: Lightbulb, instruction: `Explain what the code in ${these} ${noun} does, and point out anything surprising.` },
            { id: "review", label: "Review it for bugs", icon: Bug, instruction: `Review the code in ${these} ${noun} for bugs and risky spots. List each one with where it is and why it matters.` },
            { id: "summarise", label: "Summarise", icon: List, instruction: `Summarise ${these} ${noun} in a few short bullet points.` },
        ]
        : [
            { id: "summarise", label: "Summarise", icon: List, instruction: `Summarise ${these} ${noun} in a few short bullet points.` },
            { id: "points", label: "List the key points", icon: SpellCheck, instruction: `List the key points of ${these} ${noun}, most important first.` },
            { id: "explain", label: "Explain in plain language", icon: Lightbulb, instruction: `Explain ${these} ${noun} in plain language, for someone new to the subject.` },
        ];
    if (many) actions.push({ id: "compare", label: "Compare them", icon: GitCompare, instruction: "Compare these files: what they have in common, and where they differ." });
    return actions;
}

/**
 * Files go with the message as attachments. A folder can't be attached, so
 * it's named in the prompt for the AI to look through itself.
 */
function fileAsk(instruction: string, files: SelectedFile[]) {
    const folders = files.filter(file => file.isFolder);
    const prompt = folders.length
        ? `${instruction}\n\n${folders.map(folder => `Folder: ${folder.path}`).join("\n")}`
        : instruction;
    return { prompt, files: files.filter(file => !file.isFolder).map(file => ({ path: file.path, name: file.name })) };
}

type Row = { key: string; label: React.ReactNode; icon: LucideIcon; prompt: string; files?: { path: string; name?: string }[] };

/**
 * What to do with the text that was selected when the hotkey was pressed.
 * The search box takes a question of your own; the rows are the usual asks.
 */
export default function SelectionPage() {
    const navigate = useNavigate();
    const { query, clearQuery } = useOutletContext<MainLayoutContext>();
    const selection = useCapturedSelection();
    const text = selection?.text ?? "";
    const files = useMemo(() => selection?.files ?? [], [selection]);
    const typed = query.trim();
    const [hotkey, setHotkey] = useState("");
    const [focusedIndex, setFocusedIndex] = useState(0);
    const rowRefs = useRef<(HTMLElement | null)[]>([]);

    useEffect(() => {
        window.electron.getGlobalBinds().then(binds => setHotkey(binds["ai-selection"] ?? ""));
    }, []);

    const rows = useMemo<Row[]>(() => {
        const wanted = typed.toLowerCase();
        if (files.length) {
            const presets = fileActions(files)
                .filter(action => !wanted || action.label.toLowerCase().includes(wanted))
                .map(action => ({ key: action.id, label: action.label, icon: action.icon, ...fileAsk(action.instruction, files) }));
            if (!typed) return presets;
            return [{
                key: "custom",
                label: <>Ask <span className="text-ink font-medium">"{typed}"</span> about {files.length > 1 ? "them" : "it"}</>,
                icon: MessageSquare,
                ...fileAsk(typed, files),
            }, ...presets];
        }
        if (!text.trim()) return [];
        const presets = ACTIONS
            .filter(action => !wanted || action.label.toLowerCase().includes(wanted))
            .map(action => ({
                key: action.id,
                label: action.label,
                icon: action.icon,
                prompt: buildPrompt(action.instruction, text, action.rewrites),
            }));
        if (!typed) return presets;
        // Your own words come first: typing is how you ask for anything else.
        return [{
            key: "custom",
            label: <>Ask <span className="text-ink font-medium">"{typed}"</span> about it</>,
            icon: MessageSquare,
            prompt: buildPrompt(typed, text, false),
        }, ...presets];
    }, [text, typed, files]);

    // A different question starts from its own first row.
    const [focusedFor, setFocusedFor] = useState(typed);
    if (focusedFor !== typed) {
        setFocusedFor(typed);
        setFocusedIndex(0);
    }
    const index = Math.min(focusedIndex, Math.max(0, rows.length - 1));

    const run = useCallback((row: Row) => {
        if (row.files) {
            // Attachments can't ride in the address; the chat collects them.
            handAskToAi({ prompt: row.prompt, files: row.files });
            navigate("/ai");
        } else {
            navigate(`/ai?prompt=${encodeURIComponent(row.prompt)}`);
        }
        clearQuery();
    }, [navigate, clearQuery]);

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "ArrowDown") {
                e.preventDefault();
                setFocusedIndex(Math.min(index + 1, Math.max(0, rows.length - 1)));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setFocusedIndex(Math.max(index - 1, 0));
            } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                // Not yet: what was selected isn't known.
                if (selection?.loading) return;
                if (rows[index]) run(rows[index]);
                // Nothing was selected, but a question was typed: it's still a question.
                else if (typed) { navigate(`/ai?prompt=${encodeURIComponent(typed)}`); clearQuery(); }
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [index, rows, run, typed, navigate, clearQuery, selection?.loading]);

    useEffect(() => {
        rowRefs.current[index]?.scrollIntoView({ block: "nearest" });
    }, [index]);

    if (selection?.loading) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center select-none px-8 text-center">
                <Loader2 className="w-7 h-7 mb-4 text-tone-400 animate-spin" strokeWidth={1.75} />
                <div className="text-13 font-medium text-tone-500">Getting what you selected</div>
                <div className="text-11 text-tone-300 mt-1 max-w-80 leading-relaxed">
                    Volt reads it once you've let go of the shortcut keys.
                </div>
            </div>
        );
    }

    if (!text.trim() && !files.length) {
        return (
            <div className="flex-1 flex flex-col items-center justify-center select-none px-8 text-center">
                <div className="w-16 h-16 mb-4 rounded-xl bg-fill-030 border border-line-060 flex items-center justify-center">
                    <TextSelect className="w-7 h-7 text-tone-300" strokeWidth={1.5} />
                </div>
                <div className="text-13 font-medium text-tone-500">Nothing was selected</div>
                <div className="text-11 text-tone-300 mt-1 max-w-85 leading-relaxed">
                    Select some text in any app, or files in Explorer, then press{" "}
                    {hotkey ? comboParts(hotkey).join(" + ") : "the selection shortcut"}.
                    {" "}A few apps don't let their text be copied, and Volt can't read those.
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col flex-1 min-h-0 w-full px-5">
            {files.length ? (
                <div className="shrink-0 rounded-xl border border-line-070 bg-fill-030 px-3 py-2.5 mb-2">
                    <div className="flex items-center gap-1.5 text-10.5 text-tone-350 mb-1.5">
                        <FileIcon size={11} />
                        <span>{files.length === 1 ? (files[0].isFolder ? "Selected folder" : "Selected file") : `${files.length} selected`}</span>
                    </div>
                    <ul className="space-y-0.5">
                        {files.slice(0, 4).map(file => (
                            <li key={file.path} className="flex items-center gap-2 min-w-0 text-12 text-tone-700" title={file.path}>
                                {file.isFolder
                                    ? <Folder size={13} className="shrink-0 text-tone-400" />
                                    : IMAGE_FILE.test(file.name)
                                        ? <ImageIcon size={13} className="shrink-0 text-tone-400" />
                                        : <FileIcon size={13} className="shrink-0 text-tone-400" />}
                                <span className="truncate">{file.name}</span>
                            </li>
                        ))}
                        {files.length > 4 && <li className="text-11 text-tone-350 pl-5.5">and {files.length - 4} more</li>}
                    </ul>
                </div>
            ) : (
                <div className="shrink-0 rounded-xl border border-line-070 bg-fill-030 px-3 py-2.5 mb-2">
                    <div className="flex items-center gap-1.5 text-10.5 text-tone-350 mb-1">
                        <TextSelect size={11} />
                        <span>Selected text</span>
                        <span className="text-tone-250">·</span>
                        <span>{text.length.toLocaleString()} characters{selection?.truncated ? ", cut to fit" : ""}</span>
                    </div>
                    <p className="text-12 text-tone-700 leading-relaxed whitespace-pre-wrap break-words line-clamp-4">{text.trim()}</p>
                </div>
            )}

            <ScrollArea className="flex-1 min-h-0 -mx-2 px-2">
                {rows.map((row, rowIndex) => {
                    const Icon = row.icon;
                    return (
                        <div key={row.key} ref={el => { rowRefs.current[rowIndex] = el; }}>
                            <button
                                onClick={() => run(row)}
                                onMouseMove={() => setFocusedIndex(rowIndex)}
                                tabIndex={-1}
                                className={`cursor-pointer flex items-center gap-2.5 py-2 px-3 rounded-lg select-none transition-colors duration-150 w-full text-left ${rowIndex === index ? "bg-fill-100" : "bg-transparent"}`}
                            >
                                <Icon size={18} strokeWidth={1.75} className="shrink-0 text-tone-400" />
                                <span className="flex-1 min-w-0 truncate text-13 text-tone-800 leading-normal">{row.label}</span>
                            </button>
                        </div>
                    );
                })}
            </ScrollArea>
        </div>
    );
}
