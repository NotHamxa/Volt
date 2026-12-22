import { app } from "electron";
import { randomUUID } from "node:crypto";
import fsp from "fs/promises";
import path from "path";
import { allProviders, getProvider } from "./ai/provider.js";
// Loaded for what they do on import: each adds itself to the provider list.
import "./ai/claudeCode.js";
import "./ai/codexCli.js";
import { getPrefs } from "./ai/prefs.js";

const ASK = "Reply with exactly the text shown in the image and nothing else: keep every line break and all leading spaces, add no commentary and no code fences.";
// A page of instructions for a coding agent is wasted on reading a snip, and
// costs a second of every read. This is all the model needs to know.
const SYSTEM = "You transcribe the text in images exactly as shown.";
const TIMEOUT_MS = 60_000;
// Reading text is the lightest thing asked of a model. The small, fast one
// does it as well as the large ones did when measured, at a fraction of the
// plan it draws on.
const FAST_MODEL = { "claude-code": "haiku" };

/** The AI provider reads would go to: the one chosen for chat, if it's usable, else any that is. */
async function reader() {
    const wanted = getProvider(getPrefs().providerId);
    const candidates = [wanted, ...allProviders().filter(p => p !== wanted)].filter(Boolean);
    for (const provider of candidates) {
        try {
            if ((await provider.isAvailable()).available) return provider;
        } catch { /* not this one */ }
    }
    return null;
}

/**
 * Whether a snip can be read by AI here, and what that costs:
 * { available, label, paid } where `paid` is true when each read is billed
 * to an API key rather than covered by a plan.
 */
export async function aiReaderInfo() {
    const provider = await reader();
    if (!provider) return { available: false, label: "", paid: false };
    let paid = false;
    try { paid = (await provider.billing?.())?.mode === "api-key"; } catch { /* unknown: say nothing */ }
    return { available: true, label: provider.label, paid };
}

/** The lines of text in a PNG, as read by the configured AI. Throws with a sentence fit to show. */
export async function aiRead(png) {
    const provider = await reader();
    if (!provider) throw new Error("No AI is set up. Add Claude or Codex in Settings, under AI.");
    const file = path.join(app.getPath("temp"), `volt-read-${randomUUID()}.png`);
    await fsp.writeFile(file, png);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let text = "";
    let failure = null;
    try {
        const turn = provider.send({
            prompt: ASK,
            systemPrompt: SYSTEM,
            attachments: [{ name: "snip.png", path: file, kind: "image", mimeType: "image/png", size: png.length }],
            model: FAST_MODEL[provider.id],
            settings: {},
            history: [],
            signal: controller.signal,
            // A completion and nothing more: no tools, no settings, no session.
            toolless: true,
        });
        for await (const chunk of turn) {
            if (chunk.type === "text") text += chunk.text;
            if (chunk.type === "error") failure = chunk.message;
        }
    } finally {
        clearTimeout(timer);
        fsp.unlink(file).catch(() => {});
    }
    if (controller.signal.aborted) throw new Error("The AI took too long to answer.");
    if (!text.trim()) throw new Error(failure || "The AI returned nothing.");
    const lines = text.replace(/\r\n/g, "\n").replace(/^\n+|\n+$/g, "").split("\n");
    // Asked not to, but some models fence what they return anyway.
    if (lines[0]?.trim().startsWith("```")) lines.shift();
    if (lines[lines.length - 1]?.trim().startsWith("```")) lines.pop();
    return lines;
}
