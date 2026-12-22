import { useCallback, useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { SectionLead, GroupLabel } from "@/components/settingsLayout.tsx";
import { BINDINGS, Binding, BindingGroup, comboParts, expandCombo, normalizeCombo, toAccelerator } from "@/data/keybindings.ts";
import { useKeybindings, conflictWith, comboProblem } from "@/hooks/useKeybindings.ts";
import { useLaunchHotkeys } from "@/hooks/useLaunchHotkeys.ts";
import { HotkeyRow, SaveResult } from "@/components/hotkeyRow.tsx";

const GROUP_ORDER: BindingGroup[] = ["Global", "Navigation", "Results", "AI", "Settings"];

const GROUP_HINT: Record<BindingGroup, string> = {
    Global: "Works anywhere in Windows, even when Volt is closed",
    Navigation: "Moving around Volt",
    Results: "Driving the result list",
    AI: "In the chat view",
    Settings: "In here",
};

export default function KeysSection({ onRecordingChange }: { onRecordingChange?: (v: boolean) => void }) {
    const { get, set, reset } = useKeybindings();
    // App and link hotkeys are global, so they'd swallow any of these too.
    const { ownerOf: launchOwner } = useLaunchHotkeys();
    // Every global binding's live combo, by id. Empty until the main process
    // answers; a row shows its default meanwhile. "" is one that's switched off.
    const [globalCombos, setGlobalCombos] = useState<Record<string, string>>({});
    const [recordingId, setRecordingId] = useState<string | null>(null);
    // Stable: the recorder lists it as an effect dependency.
    const stopRecording = useCallback(() => setRecordingId(null), []);

    const readGlobalCombos = useCallback(async () => {
        try {
            const [open, others] = await Promise.all([
                window.electronStore.get("openWindowBind"),
                window.electron.getGlobalBinds(),
            ]);
            const combos: Record<string, string> = { "open-volt": open ? normalizeCombo(open) : "" };
            for (const [id, combo] of Object.entries(others)) combos[id] = combo ? normalizeCombo(combo) : "";
            setGlobalCombos(combos);
        } catch { /* keep what's shown */ }
    }, []);

    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- loading the live combos is the effect
        readGlobalCombos();
    }, [readGlobalCombos]);

    // A half-recorded shortcut is the one unsaved edit in settings, so the
    // shell's discard-changes guard follows it here.
    useEffect(() => {
        onRecordingChange?.(recordingId !== null);
    }, [recordingId, onRecordingChange]);

    /** The label of the global binding already on `combo`, other than `exceptId`. */
    const globalOwner = (combo: string, exceptId?: string) => {
        const id = Object.keys(globalCombos).find(other => other !== exceptId && !!combo && globalCombos[other] === combo);
        return id ? BINDINGS.find(b => b.id === id)?.label ?? null : null;
    };

    /**
     * Hands the combo to the main process, which registers the new hotkey
     * before letting the old one go and answers false when Windows refuses it.
     * Either way the old binding is re-read, so the row shows what's live.
     */
    const registerGlobal = async (b: Binding, combo: string): Promise<SaveResult> => {
        // Only opening Volt has to keep a key. The others can be switched off.
        const accelerator = combo ? toAccelerator(combo) : "";
        if (accelerator === null) return { message: "Windows can't use that key for a global shortcut." };
        let ok = false;
        try {
            ok = b.id === "open-volt"
                ? await window.electron.setOpenBind(accelerator)
                : await window.electron.setGlobalBind(b.id, accelerator);
        } catch { /* treated as a refusal */ }
        if (!ok) {
            await readGlobalCombos();
            return { message: "Windows wouldn't grant that combination. Something else is using it.", revert: true };
        }
        setGlobalCombos(current => ({ ...current, [b.id]: accelerator }));
        return null;
    };

    const save = async (b: Binding, combo: string): Promise<SaveResult> => {
        // Registered with the OS, which refuses single keys and anything
        // another application already owns.
        if (b.global && comboParts(combo).length < 2) return { message: "Use at least two keys, e.g. Ctrl + Space." };
        const problem = comboProblem(combo);
        if (problem) return { message: problem };
        const opens = launchOwner(toAccelerator(combo) ?? combo);
        if (opens) return { message: `Already opens "${opens}" from anywhere.` };
        if (b.global) {
            // Windows hands a registered hotkey to Volt even while Volt is
            // focused, so it would also swallow the in-app binding.
            const clash = conflictWith(b.id, combo) ?? globalOwner(toAccelerator(combo) ?? combo, b.id);
            if (clash) return { message: `Already used by "${clash}".` };
            return registerGlobal(b, combo);
        }
        const clash = conflictWith(b.id, combo) ?? globalOwner(combo);
        if (clash) return { message: `Already used by "${clash}".` };
        set(b.id, combo);
        return null;
    };

    const resetTo = async (b: Binding): Promise<SaveResult> => {
        if (b.global) {
            const taken = globalOwner(b.default, b.id);
            if (taken) return { message: `Its default is now used by "${taken}".` };
            return registerGlobal(b, b.default);
        }
        // The default may have been handed to another command since.
        const clash = expandCombo(b.default).map(c => conflictWith(b.id, c)).find(Boolean);
        if (clash) return { message: `Its default is now used by "${clash}".` };
        reset(b.id);
        return null;
    };

    return (
        <div className="space-y-7">
            <SectionLead>
                Every shortcut Volt responds to. The ones without a Change button are
                structural: remapping Enter or Escape would leave no way to accept or
                back out of anything.
            </SectionLead>

            {GROUP_ORDER.map(group => {
                const members = BINDINGS.filter(b => b.group === group);
                if (members.length === 0) return null;
                return (
                    <div key={group} className="space-y-2">
                        <div className="flex items-baseline gap-2">
                            <GroupLabel>{group}</GroupLabel>
                            <span className="text-10 text-tone-250">{GROUP_HINT[group]}</span>
                        </div>
                        {members.map(b => {
                            const current = b.global ? (globalCombos[b.id] ?? b.default) : get(b.id);
                            // Opening Volt always needs a key; the other global
                            // actions can be switched off, then brought back.
                            const optional = b.global && b.id !== "open-volt";
                            return (
                                <HotkeyRow
                                    key={b.id}
                                    anchor={b.id}
                                    title={b.label}
                                    description={b.description}
                                    current={current}
                                    editable={b.editable}
                                    recording={recordingId === b.id}
                                    onRecord={() => setRecordingId(b.id)}
                                    onStop={stopRecording}
                                    onSave={combo => save(b, combo)}
                                    action={optional && current
                                        ? { icon: <X size={11} />, title: "Turn off", run: () => registerGlobal(b, "") }
                                        : normalizeCombo(current) !== b.default
                                            ? { icon: <RotateCcw size={11} />, title: `Reset to ${b.default}`, run: () => resetTo(b) }
                                            : null}
                                />
                            );
                        })}
                    </div>
                );
            })}
        </div>
    );
}
