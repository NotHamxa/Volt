import { globalShortcut } from "electron";

/**
 * Hotkeys that do something from anywhere in Windows, beyond opening Volt
 * itself: asking AI about the selection, sending it a screenshot.
 *
 * Each action keeps its combo in the store under its own key. Nothing stored
 * means its default; an empty string means it was switched off.
 *
 * `isTaken(combo)` says whether Volt already uses a combo for something else
 * (opening the window, launching an app or link).
 */
export function createGlobalActions({ store, actions, isTaken }) {
    /** id → the accelerator Volt currently holds for it. */
    const live = {};

    const wanted = (id) => {
        const saved = store.get(actions[id].storeKey);
        return typeof saved === "string" ? saved : actions[id].fallback;
    };

    const run = (id) => {
        Promise.resolve()
            .then(() => actions[id]?.run())
            .catch(err => console.warn(`Global action ${id} failed:`, err?.message ?? err));
    };

    const register = (id, combo) => {
        try {
            if (!globalShortcut.register(combo, () => run(id))) return false;
        } catch (err) {
            console.warn("Could not register hotkey:", combo, err?.message);
            return false;
        }
        live[id] = combo;
        return true;
    };

    /** The label of the action a combo already belongs to, or null. */
    const owner = (combo, except) => {
        const id = Object.keys(actions).find(other => other !== except && wanted(other) === combo && !!combo);
        return id ? actions[id].label : null;
    };

    /** Registers what the store asks for. A combo another app holds is left unregistered. */
    const sync = () => {
        for (const id of Object.keys(actions)) {
            const combo = wanted(id);
            if (!combo || live[id]) continue;
            if (isTaken(combo) || !register(id, combo)) {
                console.warn(`${actions[id].label}: ${combo} is in use, so its hotkey is off until another is chosen.`);
            }
        }
    };

    /**
     * Gives an action a new combo, or switches it off with "". The new key is
     * registered before the old one is let go, so a combo Windows refuses
     * leaves things as they were. False when it didn't take.
     */
    const set = (id, combo) => {
        if (!actions[id] || typeof combo !== "string") return false;
        const previous = live[id];
        if (combo && combo !== previous) {
            if (isTaken(combo) || owner(combo, id)) return false;
            if (!register(id, combo)) {
                if (previous) live[id] = previous;
                return false;
            }
        }
        if (previous && previous !== combo) globalShortcut.unregister(previous);
        if (!combo) delete live[id];
        store.set(actions[id].storeKey, combo);
        return true;
    };

    const all = () => Object.fromEntries(Object.keys(actions).map(id => [id, wanted(id)]));

    return { sync, set, all, owner, run };
}
