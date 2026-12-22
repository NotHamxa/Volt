import { useCallback, useEffect, useState } from "react";
import { Eye, Pencil, Plus, StickyNote, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { SectionLead } from "@/components/settingsLayout.tsx";

type Draft = { id?: string; name: string; text: string };

/**
 * Saved pieces of text. Picking one in search opens it as a card in the
 * corner of the screen, where each line can be copied by itself.
 */
export default function SnippetsSection({ onUnsavedChange }: { onUnsavedChange?: (unsaved: boolean) => void }) {
    const [snippets, setSnippets] = useState<Snippet[]>([]);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [problem, setProblem] = useState<string | null>(null);

    const reload = useCallback(() => window.snippets.list().then(setSnippets), []);
    useEffect(() => {
        reload();
    }, [reload]);

    // A half-written snippet is the unsaved edit the settings shell asks about.
    useEffect(() => {
        onUnsavedChange?.(draft !== null && (draft.name.trim() !== "" || draft.text.trim() !== ""));
        return () => onUnsavedChange?.(false);
    }, [draft, onUnsavedChange]);

    const save = async () => {
        if (!draft) return;
        if (!draft.name.trim()) { setProblem("Give it a name, that's what you'll search for."); return; }
        if (!draft.text.trim()) { setProblem("Add the text it should hold."); return; }
        const clash = snippets.find(s => s.id !== draft.id && s.name.trim().toLowerCase() === draft.name.trim().toLowerCase());
        if (clash) { setProblem("Another snippet already has that name."); return; }
        const saved = await window.snippets.save(draft);
        if (!saved) { setProblem("That couldn't be saved."); return; }
        setDraft(null);
        setProblem(null);
        reload();
    };

    const remove = async (id: string) => {
        setSnippets(await window.snippets.remove(id));
        if (draft?.id === id) setDraft(null);
    };

    const editor = draft && (
        <div className="rounded-xl bg-fill-025 border border-line-090 p-4 space-y-3">
            <div className="space-y-1.5">
                <label className="text-11 text-tone-450">Name</label>
                <Input
                    autoFocus
                    value={draft.name}
                    maxLength={80}
                    placeholder="Bank details"
                    onChange={e => { setDraft({ ...draft, name: e.target.value }); setProblem(null); }}
                    className="h-8 text-12.5 bg-fill-030 border-line-080"
                />
            </div>
            <div className="space-y-1.5">
                <label className="text-11 text-tone-450">Text</label>
                <Textarea
                    value={draft.text}
                    rows={7}
                    placeholder={"Account name: A. Example\nIBAN: PK00 XXXX 0000 0000 0000 0000\nBank: Example Bank"}
                    onChange={e => { setDraft({ ...draft, text: e.target.value }); setProblem(null); }}
                    className="text-12 font-mono leading-relaxed bg-fill-030 border-line-080 resize-y min-h-28 max-h-80"
                />
                <p className="text-10.5 text-tone-300 leading-relaxed">
                    One thing per line. A line written as <span className="font-mono text-tone-450">Label: value</span> copies
                    just the value when you click it.
                </p>
            </div>
            {problem && <p className="text-11 text-amber-300/80">{problem}</p>}
            <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => { setDraft(null); setProblem(null); }} className="h-8 rounded-md text-11.5 text-tone-400 hover:text-tone-650">
                    Cancel
                </Button>
                <Button onClick={save} className="bg-ink text-surface hover:bg-ink/90 rounded-md px-4 h-8 text-11.5 font-medium">
                    Save
                </Button>
            </div>
        </div>
    );

    return (
        <div className="space-y-4">
            <div className="flex items-start justify-between gap-4">
                <SectionLead>
                    Text you reach for often: an address, bank details, a reply. Search for one by name and
                    it opens as a card in the corner of your screen, where you can copy all of it or one line at a time.
                </SectionLead>
                <Button
                    onClick={() => { setDraft({ name: "", text: "" }); setProblem(null); }}
                    disabled={draft !== null && !draft.id}
                    className="bg-ink text-surface hover:bg-ink/90 rounded-md px-3 h-8 text-12 font-medium transition-all active:scale-95 shrink-0"
                >
                    <Plus size={14} className="mr-1.5" />
                    New Snippet
                </Button>
            </div>

            {draft && !draft.id && editor}

            {snippets.length === 0 && !draft ? (
                <div className="rounded-xl border border-dashed border-line-090 px-4 py-8 text-center">
                    <StickyNote size={20} strokeWidth={1.5} className="mx-auto text-tone-300 mb-2" />
                    <p className="text-tone-300 text-12">No snippets yet.</p>
                </div>
            ) : (
                <div className="space-y-2">
                    {snippets.map(snippet => (draft?.id === snippet.id ? (
                        <div key={snippet.id}>{editor}</div>
                    ) : (
                        <div
                            key={snippet.id}
                            className="group flex items-center justify-between gap-4 px-4 py-2.5 rounded-xl bg-fill-025 border border-line-050 hover:border-line-090 transition-colors"
                        >
                            <div className="min-w-0">
                                <h3 className="text-12.5 font-medium text-tone-850 tracking-tight truncate">{snippet.name}</h3>
                                <p className="text-11 text-tone-400 mt-0.5 truncate">{snippet.text.replace(/\s+/g, " ").trim()}</p>
                            </div>
                            <div className="shrink-0 flex items-center gap-0.5">
                                <button onClick={() => window.snippets.show(snippet.id)} title="Show the card" aria-label="Show the card"
                                    className="flex items-center justify-center w-7 h-7 rounded-md text-tone-300 hover:text-tone-700 hover:bg-fill-060 transition-colors cursor-pointer">
                                    <Eye size={13} />
                                </button>
                                <button onClick={() => { setDraft({ ...snippet }); setProblem(null); }} title="Edit" aria-label="Edit"
                                    className="flex items-center justify-center w-7 h-7 rounded-md text-tone-300 hover:text-tone-700 hover:bg-fill-060 transition-colors cursor-pointer">
                                    <Pencil size={12} />
                                </button>
                                <button onClick={() => remove(snippet.id)} title="Delete" aria-label="Delete"
                                    className="flex items-center justify-center w-7 h-7 rounded-md text-tone-300 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer">
                                    <Trash2 size={12} />
                                </button>
                            </div>
                        </div>
                    )))}
                </div>
            )}
        </div>
    );
}
