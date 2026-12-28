import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Plus, Trash, Terminal, FileUp, FileDown, FileJson, Pencil, Search, X, Check, SquareTerminal, BookOpen } from "lucide-react";
import { Spinner } from "@/components/ui/spinner.tsx";
import { SearchQueryT, CommandArgDef } from "@/interfaces/searchQuery.ts";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import { useEscape } from "@/hooks/useEscape.ts";
import AiCommandComposer from "@/components/aiCommandComposer.tsx";
import { SystemCommandIcon } from "@/utils/systemCommandIcon.tsx";

type ShellChoice = "auto" | "cmd" | "powershell";
const ARG_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function ShellSelector({ value, onChange }: { value: ShellChoice; onChange: (v: ShellChoice) => void }) {
    const opts: { id: ShellChoice; label: string }[] = [
        { id: "auto", label: "Auto" },
        { id: "cmd", label: "CMD" },
        { id: "powershell", label: "PowerShell" },
    ];
    return (
        <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md bg-fill-040 border border-line-080">
            {opts.map(o => (
                <button
                    key={o.id}
                    type="button"
                    onClick={() => onChange(o.id)}
                    className={`px-2 h-6 text-10.5 rounded transition-colors ${
                        value === o.id ? "bg-fill-080 text-tone-850" : "text-tone-450 hover:text-tone-700"
                    }`}
                >
                    {o.label}
                </button>
            ))}
        </div>
    );
}

function ArgsEditor({ args, onChange }: { args: CommandArgDef[]; onChange: (next: CommandArgDef[]) => void }) {
    const update = (i: number, patch: Partial<CommandArgDef>) => {
        onChange(args.map((a, idx) => idx === i ? { ...a, ...patch } : a));
    };
    const remove = (i: number) => onChange(args.filter((_, idx) => idx !== i));
    const add = () => onChange([...args, { name: "", required: false }]);

    return (
        <div className="space-y-1.5">
            {args.map((a, i) => {
                const nameInvalid = a.name.length > 0 && !ARG_NAME_PATTERN.test(a.name);
                return (
                    <div key={i} className="p-2 rounded-md bg-fill-025 border border-line-060 space-y-1.5">
                        <div className="flex items-center gap-1.5">
                            <input
                                value={a.name}
                                onChange={e => update(i, { name: e.target.value })}
                                placeholder="argName"
                                className={`flex-1 min-w-0 h-7 px-2 rounded bg-fill-040 border text-11.5 font-mono text-tone-800 focus:outline-none transition-colors ${
                                    nameInvalid ? "border-red-500/40 focus:border-red-500/60" : "border-line-080 focus:border-ink/[0.18]"
                                }`}
                            />
                            <input
                                value={a.defaultValue ?? ""}
                                onChange={e => update(i, { defaultValue: e.target.value || undefined })}
                                placeholder="default (optional)"
                                className="flex-1 min-w-0 h-7 px-2 rounded bg-fill-040 border border-line-080 text-11.5 text-tone-800 focus:outline-none focus:border-ink/[0.18] transition-colors"
                            />
                            <StyledCheckbox
                                checked={!!a.required}
                                onChange={v => update(i, { required: v })}
                                label="required"
                            />
                            <Button variant="ghost" size="icon" className="h-7 w-7 rounded text-tone-300 hover:text-red-400 hover:bg-red-500/10 shrink-0" onClick={() => remove(i)}>
                                <X size={11} />
                            </Button>
                        </div>
                        {nameInvalid && (
                            <p className="text-10 text-red-400/80">Name must start with a letter/underscore and contain only letters, digits, underscore.</p>
                        )}
                    </div>
                );
            })}
            <Button variant="outline" onClick={add} className="border-line-080 hover:bg-fill-050 hover:border-line-150 rounded-md px-2.5 h-7 text-10.5 font-medium transition-all text-tone-550 hover:text-tone-850 w-full">
                <Plus size={11} className="mr-1.5" />
                Add argument
            </Button>
            {args.length > 0 && (
                <p className="text-10 text-tone-300 leading-relaxed pl-0.5">
                    Reference args in the script with <code className="text-tone-450 font-mono">{"{argName}"}</code>. Values are quoted for the target shell automatically.
                </p>
            )}
        </div>
    );
}

function deriveCommandType(confirm: boolean, open: boolean): string {
    if (confirm && open) return "commandConfirmOpen";
    if (confirm) return "commandConfirm";
    if (open) return "commandOpen";
    return "command";
}

function isOpenType(t: string) {
    return t === "commandOpen" || t === "commandConfirmOpen";
}

function isConfirmType(t: string) {
    return t === "commandConfirm" || t === "commandConfirmOpen";
}

/** The readable part of an IPC rejection, without Electron's wrapper text. */
function ipcErrorMessage(err: unknown) {
    const raw = err instanceof Error ? err.message : String(err ?? "");
    return raw.replace(/^Error invoking remote method '[^']+':\s*(?:\w*Error:\s*)?/, "") || "Something went wrong.";
}

/**
 * Placeholders already inside quotes in the script. Mirrors the main
 * process's review check: it runs fine (the value is escaped for that
 * string), but the author should know the quotes aren't needed.
 */
function quotedPlaceholders(script: string) {
    const found: string[] = [];
    for (const line of script.split(/\r?\n/)) {
        for (const match of line.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)) {
            const before = line.slice(0, match.index);
            const wrapped = /["'‘-„]$/.test(before);
            const insideDouble = (before.match(/["“-„]/g) ?? []).length % 2 === 1;
            if ((wrapped || insideDouble) && !found.includes(match[1])) found.push(match[1]);
        }
    }
    return found;
}

function QuotedPlaceholderHint({ script }: { script: string }) {
    const quoted = quotedPlaceholders(script);
    if (!quoted.length) return null;
    const list = quoted.map(n => `{${n}}`).join(", ");
    return (
        <p className="text-10 text-amber-400/80 leading-relaxed pl-0.5">
            {list} {quoted.length === 1 ? "is" : "are"} already inside quotes. That works (the value is escaped for that string), but a bare placeholder is quoted for you.
        </p>
    );
}

function FieldError({ message }: { message: string | null }) {
    if (!message) return null;
    return <p className="text-10.5 text-red-400/85 pl-0.5">{message}</p>;
}

function ToggleSwitch({ checked, onChange, small = false }: { checked: boolean; onChange: () => void; small?: boolean }) {
    const wrap = small ? "h-4 w-7" : "h-5 w-9";
    const dot = small ? "h-2.5 w-2.5" : "h-3.5 w-3.5";
    const trX = small ? "translate-x-2.5" : "translate-x-3.5";
    return (
        <button
            onClick={onChange}
            className={`relative inline-flex ${wrap} shrink-0 cursor-pointer rounded-full border-2 transition-colors duration-200 focus:outline-none ${
                checked ? "bg-ink border-ink" : "bg-fill-100 border-line-100"
            }`}
            role="switch"
            aria-checked={checked}
        >
            <span className={`pointer-events-none inline-block ${dot} transform rounded-full shadow transition duration-200 ease-in-out mt-px ${
                checked ? `${trX} bg-surface` : "translate-x-0.5 bg-ink/40"
            }`} />
        </button>
    );
}

function ExpandablePanel({ open, children }: { open: boolean; children: React.ReactNode }) {
    const contentRef = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(0);

    // Re-measure on content changes, adding args to the form should grow
    // the panel so the Save row never disappears under the clip.
    useEffect(() => {
        if (!open || !contentRef.current) {
            setHeight(0);
            return;
        }
        const el = contentRef.current;
        setHeight(el.scrollHeight);
        const ro = new ResizeObserver(() => setHeight(el.scrollHeight));
        ro.observe(el);
        return () => ro.disconnect();
    }, [open]);

    return (
        <div
            className="overflow-hidden transition-all duration-300 ease-out"
            style={{ maxHeight: open ? height + 16 : 0, opacity: open ? 1 : 0 }}
        >
            <div ref={contentRef}>{children}</div>
        </div>
    );
}

function StyledCheckbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
    return (
        <label className="flex items-center gap-1.5 text-10.5 text-tone-450 cursor-pointer select-none shrink-0 group">
            <button
                type="button"
                onClick={() => onChange(!checked)}
                role="checkbox"
                aria-checked={checked}
                className={`flex items-center justify-center w-3.5 h-3.5 rounded-[3px] border transition-colors ${
                    checked
                        ? "bg-ink border-ink"
                        : "bg-fill-040 border-ink/[0.18] group-hover:border-ink/[0.3]"
                }`}
            >
                {checked && (
                    <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
                        <path d="M1.5 4.5L3.5 6.5L7.5 2.5" stroke="black" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                )}
            </button>
            {label}
        </label>
    );
}

/**
 * `onUnsavedChange` reports whether an add or edit form holds a draft that
 * leaving the section would throw away, the same contract as KeysSection's
 * `onRecordingChange`.
 */
export default function CommandsSection({ onUnsavedChange }: { onUnsavedChange?: (v: boolean) => void } = {}) {
    const [commands, setCommands] = useState<SearchQueryT[]>([]);
    const [loading, setLoading] = useState(true);
    const [showAddForm, setShowAddForm] = useState(false);
    const [name, setName] = useState("");
    const [script, setScript] = useState("");
    const [requireConfirm, setRequireConfirm] = useState(false);
    const [openInTerminal, setOpenInTerminal] = useState(false);
    const [shell, setShell] = useState<ShellChoice>("auto");
    const [args, setArgs] = useState<CommandArgDef[]>([]);
    const [removing, setRemoving] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [editingCmd, setEditingCmd] = useState<string | null>(null);
    const [editName, setEditName] = useState("");
    const [editScript, setEditScript] = useState("");
    const [editConfirm, setEditConfirm] = useState(false);
    const [editOpen, setEditOpen] = useState(false);
    const [editShell, setEditShell] = useState<ShellChoice>("auto");
    const [editArgs, setEditArgs] = useState<CommandArgDef[]>([]);
    const [showPresets, setShowPresets] = useState(false);
    const [addError, setAddError] = useState<string | null>(null);
    const [editError, setEditError] = useState<string | null>(null);
    const [importCandidates, setImportCandidates] = useState<SearchQueryT[] | null>(null);

    const editingOriginal = editingCmd === null ? undefined : commands.find(c => c.name === editingCmd);
    const addDirty = showAddForm && (!!name.trim() || !!script.trim() || args.length > 0);
    const editDirty = !!editingOriginal && (
        editName !== editingOriginal.name
        || editScript !== (editingOriginal.path || "")
        || deriveCommandType(editConfirm, editOpen) !== editingOriginal.type
        || editShell !== (editingOriginal.shell ?? "auto")
        || JSON.stringify(editArgs) !== JSON.stringify(editingOriginal.args ?? [])
    );
    const hasUnsaved = addDirty || editDirty;

    useEffect(() => {
        onUnsavedChange?.(hasUnsaved);
    }, [hasUnsaved, onUnsavedChange]);
    // Unmounting discards the draft, so there's nothing left to guard.
    useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

    const loadCommands = async () => {
        const data = await window.apps.getCustomCommands();
        setCommands(data);
        setLoading(false);
    };

    useEffect(() => {
        loadCommands();
    }, []);

    const sanitizeArgs = (list: CommandArgDef[]): CommandArgDef[] | undefined => {
        const cleaned = list
            .map(a => ({ ...a, name: a.name.trim() }))
            .filter(a => a.name && ARG_NAME_PATTERN.test(a.name));
        return cleaned.length ? cleaned : undefined;
    };

    /**
     * A draft populates the form rather than saving. The script is then read
     * and accepted in the normal editor, which is the whole point, generated
     * shell text should never reach the command list unseen.
     */
    const applyDraft = (cmd: SearchQueryT, notes: string[]) => {
        setName(cmd.name);
        setScript(cmd.path ?? "");
        setRequireConfirm(isConfirmType(cmd.type));
        setOpenInTerminal(isOpenType(cmd.type));
        setShell(cmd.shell ?? "auto");
        setArgs(cmd.args ? cmd.args.map(a => ({ ...a })) : []);
        setShowAddForm(true);
        if (notes.length) window.electron.notify("Check the draft", notes[0]);
    };

    const applyEditDraft = (cmd: SearchQueryT, notes: string[]) => {
        setEditName(cmd.name);
        setEditScript(cmd.path ?? "");
        setEditConfirm(isConfirmType(cmd.type));
        setEditOpen(isOpenType(cmd.type));
        setEditShell(cmd.shell ?? "auto");
        setEditArgs(cmd.args ? cmd.args.map(a => ({ ...a })) : []);
        if (notes.length) window.electron.notify("Check the draft", notes[0]);
    };

    const handleAdd = async () => {
        if (!name.trim() || !script.trim()) {
            window.electron.notify("Missing Fields", "Both name and script are required.");
            return;
        }
        if (args.some(a => a.name && !ARG_NAME_PATTERN.test(a.name.trim()))) {
            window.electron.notify("Invalid argument name", "Argument names must start with a letter/underscore and contain only letters, digits, underscore.");
            return;
        }
        const command: SearchQueryT = {
            name: name.trim(),
            type: deriveCommandType(requireConfirm, openInTerminal),
            appId: "",
            path: script.trim(),
            source: "custom",
            shell,
            args: sanitizeArgs(args),
        };
        try {
            await window.apps.addCustomCommand(command);
        } catch (err) {
            // Duplicate names and the like: keep the form so it can be fixed.
            setAddError(ipcErrorMessage(err));
            return;
        }
        setAddError(null);
        setName("");
        setScript("");
        setRequireConfirm(false);
        setOpenInTerminal(false);
        setShell("auto");
        setArgs([]);
        setShowAddForm(false);
        await loadCommands();
        window.electron.notify("Command Added", `"${command.name}" is now available in search.`);
    };

    const handleRemove = async (commandName: string) => {
        setRemoving(commandName);
        await window.apps.removeCustomCommand(commandName);
        await loadCommands();
        setRemoving(null);
    };

    const handleImportScript = async () => {
        const result = await window.apps.importScriptFile();
        if (!result) return;
        setName(result.fileName);
        setScript(result.content);
        setShowAddForm(true);
    };

    // The file is only parsed here; nothing is saved until the review dialog
    // is confirmed.
    const handleImportJson = async () => {
        let candidates: SearchQueryT[] | null;
        try {
            candidates = await window.apps.importCommandsFile();
        } catch (err) {
            window.electron.notify("Import failed", ipcErrorMessage(err));
            return;
        }
        if (!candidates) return;
        if (!candidates.length) {
            window.electron.notify("Nothing to import", "Every command in that file already exists.");
            return;
        }
        setImportCandidates(candidates);
    };

    const confirmImport = async (selected: SearchQueryT[]) => {
        setImportCandidates(null);
        let added = 0;
        for (const cmd of selected) {
            try {
                await window.apps.addCustomCommand(cmd);
                added++;
            } catch {
                // Rejected (e.g. the name was taken meanwhile); counted below.
            }
        }
        await loadCommands();
        const skipped = selected.length - added;
        window.electron.notify(
            "Commands Imported",
            `${added} command(s) imported.${skipped ? ` ${skipped} skipped because the name already exists.` : ""}`,
        );
    };

    const handleExport = async () => {
        try {
            const success = await window.apps.exportCommandsFile();
            if (success) window.electron.notify("Exported", "Commands saved to file.");
        } catch (err) {
            window.electron.notify("Export failed", ipcErrorMessage(err));
        }
    };

    const startEdit = (cmd: SearchQueryT) => {
        setEditingCmd(cmd.name);
        setEditName(cmd.name);
        setEditScript(cmd.path || "");
        setEditConfirm(isConfirmType(cmd.type));
        setEditOpen(isOpenType(cmd.type));
        setEditShell(cmd.shell ?? "auto");
        setEditArgs(cmd.args ? cmd.args.map(a => ({ ...a })) : []);
        setEditError(null);
    };

    const cancelEdit = () => {
        setEditingCmd(null);
        setEditError(null);
    };

    const saveEdit = async () => {
        if (!editName.trim() || !editScript.trim()) return;
        if (editArgs.some(a => a.name && !ARG_NAME_PATTERN.test(a.name.trim()))) {
            window.electron.notify("Invalid argument name", "Argument names must start with a letter/underscore and contain only letters, digits, underscore.");
            return;
        }
        const updated: SearchQueryT = {
            name: editName.trim(),
            type: deriveCommandType(editConfirm, editOpen),
            appId: "",
            path: editScript.trim(),
            source: "custom",
            shell: editShell,
            args: sanitizeArgs(editArgs),
        };
        try {
            await window.apps.updateCustomCommand(editingCmd!, updated);
        } catch (err) {
            setEditError(ipcErrorMessage(err));
            return;
        }
        setEditingCmd(null);
        setEditError(null);
        await loadCommands();
    };

    const filtered = filter.trim()
        ? commands.filter(c => c.name.toLowerCase().includes(filter.toLowerCase()) || (c.path || "").toLowerCase().includes(filter.toLowerCase()))
        : commands;

    return (
        <div className="space-y-5 min-w-0 overflow-hidden">
            <div>
                <div className="flex items-start justify-between gap-4 mb-3">
                    <p className="text-12 text-tone-400 leading-relaxed">Add custom shell commands and scripts that appear in search results.</p>
                    <Button onClick={() => setShowAddForm(!showAddForm)} className="bg-ink text-surface hover:bg-ink/90 rounded-md px-3 h-8 text-12 font-medium transition-all active:scale-95 shrink-0">
                        <Plus size={14} className="mr-1.5" />
                        Add Command
                    </Button>
                </div>
                <div className="flex gap-1.5">
                    <Button onClick={handleImportScript} variant="outline" className="border-line-080 hover:bg-fill-050 hover:border-line-150 rounded-md px-3 h-8 text-11 font-medium transition-all active:scale-95 text-tone-550 hover:text-tone-850">
                        <FileUp size={12} className="mr-1.5" />
                        Import Script
                    </Button>
                    <Button onClick={handleImportJson} variant="outline" className="border-line-080 hover:bg-fill-050 hover:border-line-150 rounded-md px-3 h-8 text-11 font-medium transition-all active:scale-95 text-tone-550 hover:text-tone-850">
                        <FileJson size={12} className="mr-1.5" />
                        Import JSON
                    </Button>
                    {commands.length > 0 && (
                        <Button onClick={handleExport} variant="outline" className="border-line-080 hover:bg-fill-050 hover:border-line-150 rounded-md px-3 h-8 text-11 font-medium transition-all active:scale-95 text-tone-550 hover:text-tone-850">
                            <FileDown size={12} className="mr-1.5" />
                            Export
                        </Button>
                    )}
                    <Button onClick={() => setShowPresets(true)} variant="outline" className="border-line-080 hover:bg-fill-050 hover:border-line-150 rounded-md px-3 h-8 text-11 font-medium transition-all active:scale-95 text-tone-550 hover:text-tone-850 ml-auto">
                        <BookOpen size={12} className="mr-1.5" />
                        Built-in
                    </Button>
                </div>
            </div>

            <ExpandablePanel open={showAddForm}>
                <div className="p-4 rounded-lg bg-fill-025 border border-line-060 space-y-3">
                    <div className="space-y-1.5 pb-3 border-b border-line-060">
                        <label className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Draft with AI</label>
                        <AiCommandComposer onDraft={applyDraft} />
                    </div>
                    <div className="space-y-1.5">
                        <label className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Name</label>
                        <input
                            type="text"
                            value={name}
                            onChange={e => { setName(e.target.value); setAddError(null); }}
                            placeholder="e.g. Clear Temp Files"
                            className={`w-full h-8 px-2.5 rounded-md bg-fill-040 border text-12 text-tone-800 placeholder:text-tone-200 focus:outline-none transition-colors ${
                                addError ? "border-red-500/40 focus:border-red-500/60" : "border-line-080 focus:border-ink/[0.18]"
                            }`}
                        />
                        <FieldError message={addError} />
                    </div>
                    <div className="space-y-1.5">
                        <label className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Script / Command</label>
                        <textarea
                            value={script}
                            onChange={e => setScript(e.target.value)}
                            placeholder={'e.g. del /q /f %temp%\\*\n\nOr import a .ps1 / .bat file to paste its content here'}
                            rows={5}
                            className="w-full px-2.5 py-2 rounded-md bg-fill-040 border border-line-080 text-12 text-tone-800 font-mono placeholder:text-tone-200 focus:outline-none focus:border-ink/[0.18] transition-colors resize-none leading-relaxed [scrollbar-width:thin] [scrollbar-color:var(--ink-soft)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-fill-150 [&::-webkit-scrollbar-thumb]:rounded-full hover:[&::-webkit-scrollbar-thumb]:bg-ink/25"
                        />
                        <QuotedPlaceholderHint script={script} />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <span className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Shell</span>
                        <ShellSelector value={shell} onChange={setShell} />
                    </div>
                    <div className="space-y-1.5">
                        <label className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Arguments</label>
                        <ArgsEditor args={args} onChange={setArgs} />
                    </div>
                    <div className="flex items-center justify-between pt-1 gap-4 flex-wrap">
                        <div className="flex flex-col gap-2">
                            <label className="flex items-center gap-2 cursor-pointer">
                                <ToggleSwitch checked={requireConfirm} onChange={() => setRequireConfirm(!requireConfirm)} small />
                                <span className="text-11.5 text-tone-550">Require confirmation before running</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                                <ToggleSwitch checked={openInTerminal} onChange={() => setOpenInTerminal(!openInTerminal)} small />
                                <span className="text-11.5 text-tone-550">Open in a new terminal window <span className="text-tone-300">(visible output)</span></span>
                            </label>
                        </div>
                        <div className="flex gap-1.5">
                            <Button variant="ghost" onClick={() => setShowAddForm(false)} className="h-8 rounded-md text-11.5 text-tone-400 hover:text-tone-650">
                                Cancel
                            </Button>
                            <Button onClick={handleAdd} className="bg-ink text-surface hover:bg-ink/90 rounded-md px-4 h-8 text-11.5 font-medium">
                                Save
                            </Button>
                        </div>
                    </div>
                </div>
            </ExpandablePanel>

            {/* Filter input */}
            {commands.length > 3 && (
                <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-tone-250" size={13} />
                    <input
                        type="text"
                        value={filter}
                        onChange={e => setFilter(e.target.value)}
                        placeholder="Filter commands..."
                        className="w-full h-8 pl-9 pr-3 rounded-md bg-fill-030 border border-line-060 text-12 text-tone-750 placeholder:text-tone-200 focus:outline-none focus:border-line-120 transition-colors"
                    />
                    {filter && (
                        <button onClick={() => setFilter("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-tone-250 hover:text-tone-550">
                            <X size={12} />
                        </button>
                    )}
                </div>
            )}

            <div className="grid grid-cols-1 gap-1.5 min-w-0">
                {loading ? (
                    <div className="py-10 flex justify-center"><Spinner /></div>
                ) : commands.length === 0 && !showAddForm ? (
                    <div className="py-10 text-center rounded-lg border border-dashed border-line-060">
                        <Terminal className="mx-auto text-tone-150 mb-3" size={28} strokeWidth={1.2} />
                        <p className="text-tone-300 text-12">No custom commands yet.</p>
                        <p className="text-tone-200 text-11 mt-0.5">Add commands or import a script file.</p>
                    </div>
                ) : (
                    filtered.map((cmd, index) => (
                        editingCmd === cmd.name ? (
                            <div key={index} className="p-3 rounded-md bg-fill-040 border border-line-120 space-y-2.5">
                                {/* Rewrites the fields below; the edit still has
                                    to be saved by hand. */}
                                <div className="pb-2.5 border-b border-line-060">
                                    <AiCommandComposer
                                        existing={{ ...cmd, path: editScript, name: editName }}
                                        onDraft={applyEditDraft}
                                        placeholder="Describe the change you want…"
                                    />
                                </div>
                                <input
                                    type="text"
                                    value={editName}
                                    onChange={e => { setEditName(e.target.value); setEditError(null); }}
                                    className={`w-full h-8 px-2.5 rounded-md bg-fill-050 border text-12 text-tone-850 focus:outline-none transition-colors ${
                                        editError ? "border-red-500/40 focus:border-red-500/60" : "border-line-080 focus:border-ink/[0.18]"
                                    }`}
                                    placeholder="Name"
                                />
                                <FieldError message={editError} />
                                <textarea
                                    value={editScript}
                                    onChange={e => setEditScript(e.target.value)}
                                    className="w-full px-2.5 py-2 rounded-md bg-fill-050 border border-line-080 text-12 text-tone-850 font-mono focus:outline-none focus:border-ink/[0.18] transition-colors resize-none leading-relaxed [scrollbar-width:thin] [scrollbar-color:var(--ink-soft)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-fill-150 [&::-webkit-scrollbar-thumb]:rounded-full hover:[&::-webkit-scrollbar-thumb]:bg-ink/25"
                                    placeholder="Script / Command"
                                    rows={4}
                                />
                                <QuotedPlaceholderHint script={editScript} />
                                <div className="flex items-center justify-between gap-3">
                                    <span className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Shell</span>
                                    <ShellSelector value={editShell} onChange={setEditShell} />
                                </div>
                                <div className="space-y-1.5">
                                    <label className="text-10 font-semibold text-tone-450 uppercase tracking-[0.18em]">Arguments</label>
                                    <ArgsEditor args={editArgs} onChange={setEditArgs} />
                                </div>
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-3">
                                        <label className="flex items-center gap-1.5 cursor-pointer">
                                            <ToggleSwitch checked={editConfirm} onChange={() => setEditConfirm(!editConfirm)} small />
                                            <span className="text-11 text-tone-400">Confirm</span>
                                        </label>
                                        <label className="flex items-center gap-1.5 cursor-pointer">
                                            <ToggleSwitch checked={editOpen} onChange={() => setEditOpen(!editOpen)} small />
                                            <span className="text-11 text-tone-400">Open terminal</span>
                                        </label>
                                    </div>
                                    <div className="flex gap-1">
                                        <Button variant="ghost" size="icon" className="h-7 w-7 rounded-md text-tone-300 hover:text-tone-650 hover:bg-fill-060" onClick={cancelEdit}>
                                            <X size={12} />
                                        </Button>
                                        <Button size="icon" className="h-7 w-7 rounded-md bg-ink text-surface hover:bg-ink/90" onClick={saveEdit}>
                                            <Check size={12} />
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div key={index} className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-md transition-colors group bg-fill-025 border border-line-050 hover:border-line-090 overflow-hidden">
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <div className="p-1.5 rounded-md shrink-0 bg-fill-040 border border-line-070">
                                        <Terminal size={13} className="text-tone-450" strokeWidth={1.8} />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="text-12 text-tone-750 font-medium truncate min-w-0">{cmd.name}</span>
                                            {cmd.shell && cmd.shell !== "auto" && (
                                                <span className="text-9 px-1.5 py-0.5 rounded bg-fill-060 text-tone-550 font-medium uppercase tracking-wider shrink-0">{cmd.shell === "powershell" ? "ps" : "cmd"}</span>
                                            )}
                                            {cmd.args && cmd.args.length > 0 && (
                                                <span className="text-9 px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300/80 font-medium uppercase tracking-wider shrink-0">{cmd.args.length} arg{cmd.args.length === 1 ? "" : "s"}</span>
                                            )}
                                            {isConfirmType(cmd.type) && (
                                                <span className="text-9 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400/75 font-medium uppercase tracking-wider shrink-0">confirm</span>
                                            )}
                                            {isOpenType(cmd.type) && (
                                                <span className="text-9 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400/75 font-medium uppercase tracking-wider inline-flex items-center gap-1 shrink-0">
                                                    <SquareTerminal size={9} /> terminal
                                                </span>
                                            )}
                                        </div>
                                        <span className="text-10.5 text-tone-250 font-mono truncate block mt-0.5 max-w-full">{(cmd.path || "").split("\n")[0]}{(cmd.path || "").includes("\n") ? " …" : ""}</span>
                                    </div>
                                </div>
                                <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                                    <Button variant="ghost" size="icon" className="h-7 w-7 rounded-md hover:bg-fill-060 text-tone-300 hover:text-tone-650" onClick={() => startEdit(cmd)}>
                                        <Pencil size={12} />
                                    </Button>
                                    <Button variant="ghost" size="icon" className="h-7 w-7 rounded-md hover:bg-red-500/12 text-tone-300 hover:text-red-400" onClick={() => handleRemove(cmd.name)}>
                                        {removing === cmd.name ? <Spinner /> : <Trash size={12} />}
                                    </Button>
                                </div>
                            </div>
                        )
                    ))
                )}
                {!loading && commands.length > 0 && filtered.length === 0 && filter && (
                    <div className="py-7 text-center text-tone-250 text-12">No commands match "{filter}"</div>
                )}
            </div>

            <div className="pt-3 border-t border-line-040">
                <p className="text-10.5 text-tone-250 leading-relaxed">
                    Import a <code className="text-tone-400 font-mono">.ps1</code>, <code className="text-tone-400 font-mono">.bat</code>, or <code className="text-tone-400 font-mono">.cmd</code> file to auto-fill the script content.
                    Multi-line scripts are fully supported.
                </p>
            </div>

            <PresetCommandsModal open={showPresets} onClose={() => setShowPresets(false)} />
            {importCandidates && (
                <ImportReviewModal
                    candidates={importCandidates}
                    onCancel={() => setImportCandidates(null)}
                    onConfirm={confirmImport}
                />
            )}
        </div>
    );
}

/**
 * Everything an import file would add, shown before any of it is saved,
 * a shared commands file is a script someone else wrote.
 */
function ImportReviewModal({ candidates, onCancel, onConfirm }: {
    candidates: SearchQueryT[];
    onCancel: () => void;
    onConfirm: (selected: SearchQueryT[]) => void;
}) {
    const [selected, setSelected] = useState<Set<number>>(() => new Set(candidates.map((_, i) => i)));
    useEscape(onCancel, true);

    const toggle = (i: number, on: boolean) => {
        setSelected(prev => {
            const next = new Set(prev);
            if (on) next.add(i);
            else next.delete(i);
            return next;
        });
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim-strong)] backdrop-blur-[6px]" onClick={onCancel}>
            <div
                onClick={e => e.stopPropagation()}
                className="w-160 max-h-135 flex flex-col rounded-2xl bg-surface-modal/[0.98] border border-line-070 shadow-[0_40px_90px_var(--shadow-3),inset_0_1px_0_var(--edge-hi)] overflow-hidden"
            >
                <header className="flex items-center gap-2 px-5 pt-4 pb-3 border-b border-line-050">
                    <div className="p-1.5 rounded-md bg-fill-040 border border-line-070">
                        <FileJson size={13} className="text-tone-550" strokeWidth={1.8} />
                    </div>
                    <div className="min-w-0">
                        <h3 className="text-13 font-semibold text-tone-850 tracking-[-0.01em]">Review imported commands</h3>
                        <p className="text-10.5 text-tone-350">Read each script before importing. They run on your PC exactly as written.</p>
                    </div>
                </header>

                <ScrollArea className="flex-1 min-h-0">
                    <div className="space-y-1.5 px-5 py-3">
                        {candidates.map((c, i) => (
                            <div key={`${c.name}-${i}`} className="px-3 py-2 rounded-md bg-fill-020 border border-line-050">
                                <div className="flex items-center gap-2 mb-1 min-w-0">
                                    <StyledCheckbox checked={selected.has(i)} onChange={v => toggle(i, v)} label="" />
                                    <span className="text-12 font-medium text-tone-800 truncate min-w-0">{c.name}</span>
                                    {c.shell && c.shell !== "auto" && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-fill-060 text-tone-550 font-medium uppercase tracking-wider shrink-0">{c.shell === "powershell" ? "ps" : "cmd"}</span>
                                    )}
                                    {isConfirmType(c.type) && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400/75 font-medium uppercase tracking-wider shrink-0">confirm</span>
                                    )}
                                    {isOpenType(c.type) && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400/75 font-medium uppercase tracking-wider inline-flex items-center gap-1 shrink-0">
                                            <SquareTerminal size={9} /> terminal
                                        </span>
                                    )}
                                </div>
                                <code className="block text-10.5 font-mono text-tone-400 leading-relaxed whitespace-pre-wrap break-all pl-5.5 max-h-40 overflow-y-auto">
                                    {c.path}
                                </code>
                            </div>
                        ))}
                    </div>
                </ScrollArea>

                <footer className="flex items-center justify-between gap-3 px-5 py-3 border-t border-line-050">
                    <span className="text-10.5 text-tone-300">{selected.size} of {candidates.length} selected</span>
                    <div className="flex gap-1.5">
                        <Button variant="ghost" onClick={onCancel} className="h-8 rounded-md text-11.5 text-tone-400 hover:text-tone-650">
                            Cancel
                        </Button>
                        <Button
                            onClick={() => onConfirm(candidates.filter((_, i) => selected.has(i)))}
                            disabled={selected.size === 0}
                            className="bg-ink text-surface hover:bg-ink/90 rounded-md px-4 h-8 text-11.5 font-medium"
                        >
                            Import {selected.size}
                        </Button>
                    </div>
                </footer>
            </div>
        </div>
    );
}

function PresetCommandsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
    const [presets, setPresets] = useState<SearchQueryT[]>([]);
    const [loading, setLoading] = useState(true);
    const [q, setQ] = useState("");

    useEffect(() => {
        if (!open) return;
        setLoading(true);
        window.apps.getPresetCommands().then(list => {
            setPresets(list ?? []);
            setLoading(false);
        });
    }, [open]);

    useEscape(onClose, open);

    const filtered = q.trim()
        ? presets.filter(p => [p.name, p.path, p.description].some(text => (text || "").toLowerCase().includes(q.toLowerCase())))
        : presets;

    if (!open) return null;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim-strong)] backdrop-blur-[6px]" onClick={onClose}>
            <div
                onClick={e => e.stopPropagation()}
                className="w-160 h-135 flex flex-col rounded-2xl bg-surface-modal/[0.98] border border-line-070 shadow-[0_40px_90px_var(--shadow-3),inset_0_1px_0_var(--edge-hi)] overflow-hidden"
            >
                <header className="flex items-center justify-between gap-3 px-5 pt-4 pb-3 border-b border-line-050">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="p-1.5 rounded-md bg-fill-040 border border-line-070">
                            <BookOpen size={13} className="text-tone-550" strokeWidth={1.8} />
                        </div>
                        <div className="min-w-0">
                            <h3 className="text-13 font-semibold text-tone-850 tracking-[-0.01em]">Built-in Commands</h3>
                            <p className="text-10.5 text-tone-350">What Volt comes with: things your system does, and a few scripts.</p>
                        </div>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-1.5 rounded-md text-tone-300 hover:text-tone-750 hover:bg-fill-050 transition-colors"
                        aria-label="Close"
                    >
                        <X size={13} />
                    </button>
                </header>

                <div className="px-5 pt-3 pb-2">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-tone-250" size={13} />
                        <input
                            value={q}
                            onChange={e => setQ(e.target.value)}
                            placeholder="Filter built-in commands..."
                            autoFocus
                            className="w-full h-8 pl-9 pr-3 text-12 rounded-md bg-fill-030 border border-line-060 text-tone-750 placeholder:text-tone-200 focus:outline-none focus:border-line-120 transition-colors"
                        />
                    </div>
                </div>

                <ScrollArea className="flex-1 min-h-0">
                    <div className="space-y-1 px-5 pb-4 pt-1">
                        {loading && (
                            <div className="py-10 flex justify-center"><Spinner /></div>
                        )}
                        {!loading && filtered.length === 0 && (
                            <div className="py-10 text-center text-tone-250 text-12">
                                {q ? `No built-in commands match "${q}".` : "No built-in commands available."}
                            </div>
                        )}
                        {!loading && filtered.map((p, i) => (
                            <div
                                key={`${p.name}-${i}`}
                                className="px-3 py-2 rounded-md bg-fill-020 border border-line-050 hover:border-line-090 transition-colors"
                            >
                                <div className="flex items-center gap-2 mb-1">
                                    {p.action
                                        ? <SystemCommandIcon action={p.action} size={11} className="text-tone-400 shrink-0" strokeWidth={1.8} />
                                        : <Terminal size={11} className="text-tone-400 shrink-0" strokeWidth={1.8} />}
                                    <span className="text-12 font-medium text-tone-800">{p.name}</span>
                                    {p.action && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-fill-060 text-tone-450 font-medium uppercase tracking-wider">system</span>
                                    )}
                                    {isConfirmType(p.type) && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400/75 font-medium uppercase tracking-wider">confirm</span>
                                    )}
                                    {isOpenType(p.type) && (
                                        <span className="text-9 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-400/75 font-medium uppercase tracking-wider inline-flex items-center gap-1">
                                            <SquareTerminal size={9} /> terminal
                                        </span>
                                    )}
                                </div>
                                {/* A system command is a call into the system, with
                                    no script to show: it says what it does instead. */}
                                {p.path ? (
                                    <code className="block text-10.5 font-mono text-tone-400 leading-relaxed whitespace-pre-wrap break-all pl-4.5">
                                        {p.path}
                                    </code>
                                ) : (
                                    <p className="text-10.5 text-tone-400 leading-relaxed pl-4.5">{p.description}</p>
                                )}
                            </div>
                        ))}
                    </div>
                </ScrollArea>

                <footer className="flex items-center justify-between gap-3 px-5 py-3 border-t border-line-050">
                    <span className="text-10.5 text-tone-300">{filtered.length} of {presets.length} commands</span>
                    <button
                        onClick={onClose}
                        className="text-11 text-tone-500 hover:text-tone-850 px-3 py-1.5 rounded-md hover:bg-fill-050 transition-colors"
                    >
                        Close <span className="text-tone-250 ml-1 font-mono">Esc</span>
                    </button>
                </footer>
            </div>
        </div>
    );
}
