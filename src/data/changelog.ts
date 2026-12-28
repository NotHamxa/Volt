export interface ChangelogEntry {
    version: string;
    date: string;
    highlights: string[];
    /**
     * Offer the tour from the update window. For releases that change enough
     * that someone upgrading, who never sees the first-run intro, would
     * want walking through it.
     */
    tour?: boolean;
    sections: {
        title: string;
        items: string[];
    }[];
}

const release220: ChangelogEntry = {
    version: "2.2.0",
    date: "2026-12-23",
    tour: true,
    highlights: [
        "Clipboard history",
        "Ask AI about anything on screen",
        "Lighter and faster",
    ],
    sections: [
        {
            title: "New Features",
            items: [
                "Clipboard history: Volt remembers the text, images and files you copy. Ctrl + Shift + V inside Volt opens it, Enter pastes into the app you were using and Ctrl + P pins. Text is stored encrypted, and anything a password manager marks private is skipped",
                "Ask AI about your selection: select text or files in any app and press Ctrl + Alt + Space. Pick an ask like fix the grammar, summarise or explain, or type your own, then paste the answer back over what you selected",
                "Screenshot to AI: press Ctrl + Alt + S, drag over part of the screen, and it's attached to a new chat",
                "Copy text from screen: press Ctrl + Alt + T and drag over anything you can see. The lines open in a card to copy from, and it works offline. More accurate readers, or AI, can be chosen in Settings → General",
                "Ask AI in Explorer's right-click menu, on any file or folder",
                "Answers in the search bar: sums, unit and currency conversions, the time in another city and dates. Enter copies the answer",
                "Snippets: save text you reuse in Settings → Snippets and search for it by name. It opens as a card you copy from, a line at a time",
                "A folder browser inside Volt: Ctrl + Enter on a folder walks through it without leaving search",
                "System controls in search: type volume or brightness for a slider, or mute, play, pause, next and previous",
                "Paste or type a full path to open it, whether or not the folder is indexed",
                "AI answers show typeset maths, highlighted code, Mermaid diagrams and working footnotes",
                "Agents get their own view: each agent Claude sends off shows as a card you can open to see what it did",
            ],
        },
        {
            title: "Improvements",
            items: [
                "AI now runs only through Claude Code and Codex. The API-key providers and Ollama are gone, and any saved keys are deleted from this computer. Old chats still open",
                "Search shows up to 50 results in one list, ranked purely by how well they match",
                "Click a step in an AI answer to see what it did: the command it ran, the file it wrote, or an edit as a coloured diff",
                "A live counter shows how long an answer has been going and the tokens so far",
                "Volt is lighter: it takes less disk space once installed, uses less memory while it waits in the background, and is ready sooner after it starts",
                "Runs on a newer engine (Electron 45), with its security fixes",
            ],
        },
        {
            title: "Bug Fixes",
            items: [
                "Going back to the app you were using when Volt closes is more reliable",
                "Agents working in the background no longer show as finished the moment they start",
                "A code block that didn't name its language is no longer drawn like inline code",
                "The right-click menu on a search result only offers what works for it",
                "Clicking a pinned link in search results opens it in your browser",
            ],
        },
    ],
};

// What 2.2.1 fixed, by section, shown above 2.2.0's own notes.
const fixes221: Record<string, string[]> = {
    "Improvements": [
        "Screenshot to AI and Copy text from screen open about ten times sooner: the overlay is up in around a tenth of a second, where it took about a second",
        "Pressing the screenshot or text hotkey again while the overlay is up puts it away, the same as Esc",
    ],
    "Bug Fixes": [
        "The screenshot and text hotkeys sometimes did nothing. The overlay now takes the keyboard as it opens, and Esc always closes it",
        "After a snip was cancelled or its text read, the keyboard now goes back to the app you were in",
        "A text reader's download no longer sits at 100%: it shows as downloaded the moment it finishes",
    ],
};

/**
 * 2.2.1 followed 2.2.0 by a day, so most people reach it straight from 2.0
 * and would otherwise never be shown what 2.2 added, or be offered the tour.
 * It carries 2.2.0's notes, with its own on top.
 */
const release221: ChangelogEntry = {
    ...release220,
    version: "2.2.1",
    sections: release220.sections.map(section => ({
        title: section.title,
        items: [...(fixes221[section.title] ?? []), ...section.items],
    })),
};

const release222: ChangelogEntry = {
    version: "2.2.2",
    date: "2026-12-28",
    highlights: [
        "Far less memory after a text snip",
        "Pages open without a blank moment",
        "System commands done by Windows directly",
    ],
    sections: [
        {
            title: "Improvements",
            items: [
                "Volt uses far less memory after Copy text from screen. The text reader used to stay loaded inside Volt for five minutes after every snip, around 450 MB with the medium reader. It now runs on its own and is closed half a minute after your last snip, which hands all of it back",
                "Copy text from screen shows its card the moment you finish dragging, saying it's reading, and the reader is started while you're still dragging",
                "Opening Settings, Clipboard History, All Apps or the AI view for the first time no longer shows an empty window for a third of a second",
                "Settings shows its first section at once instead of fading it in",
                "Shutdown, Restart, Sleep, Hibernate, Lock Screen, Sign Out, the Recycle Bin, the display modes and the other built-in commands are now done by Windows directly instead of through a script in a hidden terminal. They start sooner, say plainly when something couldn't be done, and show in search as System with an icon of their own",
                "The built-in commands answer to more names: reboot finds Restart, log off Sign Out, power off Shutdown, trash the Recycle Bin, show desktop Minimize All Windows, my ip Copy Public IP",
                "Copy Public IP shows the address it copied, and Clear Temp Files says how much it removed",
                "Settings → Commands → Built-in says what each system command does",
            ],
        },
        {
            title: "Bug Fixes",
            items: [
                "Flush DNS Cache failed on recent Windows builds, which only let the old command run as an administrator. It works again, without asking for anything",
                "Reading a second snip while the card from the first was still open no longer leaves the card squeezed and cut off",
            ],
        },
    ],
};

const changelog: ChangelogEntry[] = [
    release222,
    release221,
    release220,
    {
        version: "2.1.0",
        date: "2026-10-24",
        highlights: [
            "Attach files and images in AI chat",
            "Use Claude with an API key",
            "A guided AI setup",
        ],
        sections: [
            {
                title: "New Features",
                items: [
                    "Attach files to an AI chat: paste a screenshot, drop files anywhere on the chat, or use the paperclip. Images go straight to the model, and text files are included in your message",
                    "Attached images show as pictures in the chat. Click one to see it full size",
                    "Claude (API key): use Claude with a key from the Claude Console, no CLI needed. It lists the models your key can use, offers each one's effort levels and shows Claude's thinking",
                    "A setup guide in Settings → AI gets you going with a Claude plan, a ChatGPT plan or an API key. Each step ticks itself off, and Volt can run the commands for you",
                    "Step through your chats with Alt + Up and Alt + Down",
                ],
            },
            {
                title: "Improvements",
                items: [
                    "Each chat keeps its own unsent message, even after Volt is closed",
                    "Opening AI before anything is set up takes you to the setup guide",
                    "Claude CLI and Codex say when they're installed but not signed in",
                ],
            },
            {
                title: "Bug Fixes",
                items: [
                    "Stop in the AI chat now stops straight away",
                    "Long unbroken text, like keys and URLs, now wraps in your messages",
                ],
            },
        ],
    },
    {
        version: "2.0.0",
        date: "2026-10-21",
        tour: true,
        highlights: [
            "A fresh new look, with a light theme",
            "An AI chat that shows its work",
            "App groups and global hotkeys",
        ],
        sections: [
            {
                title: "A Fresh New Look",
                items: [
                    "A redesigned home screen: your pinned apps fill the space above a links dock that never moves, with no limit on how many of either",
                    "Group apps by dragging one onto another. A group shows its first four icons and opens into its own grid",
                    "A light theme alongside the dark one: pick System, Light or Dark in Settings → General",
                    "Settings is laid out down the left side, with a search box (Ctrl + F) to find any setting",
                    "Real Windows icons for files and folders, and sharper icons for every app",
                    "Cleaner, more consistent text and spacing throughout",
                ],
            },
            {
                title: "New Features",
                items: [
                    "The AI chat shows each step Claude or Codex takes, where it happened in the answer (what it ran, read or edited, whether it worked, and its output a click away), along with its thinking and to-do list",
                    "Choose how much the AI may do: Ask first, Auto-edit, Auto or Full access (and Plan for Claude). Claude and Codex both ask before running commands or changing files, and the mode you pick becomes your default",
                    "Each AI answer shows the model, time and tokens used, and how much of your Claude plan's window is spent",
                    "Give any app or link a global hotkey in Settings → Apps and Settings → Links. It opens from anywhere in Windows",
                    "Links open with Ctrl + 1–9, and your pinned links now show up in search",
                    "Preview pane (Alt + P): thumbnails, PDF first pages, file details and quick actions beside your results",
                    "A Shortcuts section to rebind Volt's keys",
                    "Search is one ranked list of apps, files, commands, settings and the web, with the rest of a name hinted as you type",
                    "Importing commands lets you review every script before it's saved",
                    "A new welcome tour that takes you through search, the home screen, the AI chat and the Settings worth knowing",
                ],
            },
            {
                title: "Improvements",
                items: [
                    "Search learns which result you pick for a query, ranks by how well things match, and finds apps by their initials (vsc → Visual Studio Code) or without accents",
                    "Much faster: search over very large folders is up to ten times quicker, app icons appear in under two seconds, and indexing no longer holds up startup",
                    "The installer is half the size, and Volt now runs on Electron 44",
                    "The app list matches Start's All apps, and Store installs and uninstalls appear within seconds",
                    "Commands run more reliably, and the built-in commands work properly on Windows 11",
                    "A failed update check says so, with a Try Again button, and the version number in Settings is now the update button",
                    "Claude and Codex are found wherever they're installed, and the AI integrations run on the latest Claude Agent SDK and Codex app server",
                    "The AI chat can stay open while you click away. The pin in its corner shows it and turns it off",
                ],
            },
            {
                title: "Bug Fixes",
                items: [
                    "Security: file actions, command arguments and dropped HTML files can no longer be used to run code",
                    "Volt no longer freezes on startup with very large indexed folders, and new or moved files are picked up reliably",
                    "Typing a command's full name now picks that command, and failed commands show their actual error",
                    "Dismissing Volt returns you to the window you were using, and the loading screen never gets stuck",
                    "Apps no longer appear twice or replace a namesake, and apps without a Start shortcut can be launched",
                    "Leaving Settings with unsaved changes asks first, and Tab in a settings field no longer jumps to the AI chat",
                    "AI chats survive switching providers mid-reply, keep their errors, and can't be corrupted by closing Volt",
                    "A downloaded update is no longer thrown away when you quit from the tray",
                ],
            },
        ],
    },
    {
        version: "1.1.7",
        date: "2026-06-11",
        highlights: [
            "Bug fixes",
        ],
        sections: [
            {
                title: "Bug Fixes",
                items: [
                    "Search results no longer cap at 5 when multiple filter types are active - results now scale based on how many categories actually match",
                    "Fixed update installer falling back to a full download after a failed differential attempt - updates now download correctly on the first try",
                ],
            },
        ],
    },
    {
        version: "1.1.6",
        date: "2026-05-13",
        highlights: [
            "Custom commands now accept arguments",
            "Visible terminal output for scripts",
            "Tips banner on the home view",
        ],
        sections: [
            {
                title: "New Features",
                items: [
                    "Custom commands support arguments: define named args with optional defaults and a required flag, reference them in the script with `{argName}`, and Volt prompts for values inline when you run the command",
                    "Pass values inline by typing `commandName value1 \"value with spaces\"` in the search bar. Only missing required args trigger the prompt",
                    "Two new command types: Open in terminal and Open in terminal (with confirm), which open a visible cmd or PowerShell window so you can read the output",
                    "\"Did you know?\" tip banner on the home view rotating through hidden features, plus a full Tips & Shortcuts page in Settings",
                ],
            },
        ],
    },
    {
        version: "1.1.5",
        date: "2026-04-17",
        highlights: [
            "Steam games show up alongside your apps",
            "More reliable app detection",
        ],
        sections: [
            {
                title: "New Features",
                items: [
                    "Steam library detection: installed Steam games appear alongside regular apps",
                ],
            },
            {
                title: "Improvements",
                items: [
                    "Improved app detection for more reliable results",
                ],
            },
        ],
    },
    {
        version: "1.1.4",
        date: "2026-03-24",
        highlights: [
            "Custom shell commands: run anything from the search bar",
            "Redesigned settings & search bar UI",
            "Faster, smarter search results",
        ],
        sections: [
            {
                title: "New Features",
                items: [
                    "Custom Commands: add your own shell commands that appear directly in search results",
                    "Import & export command sets as JSON for easy sharing and backup",
                    "Inline editing and confirmation toggle for custom commands",
                    "Check for Updates button in Settings → About",
                    "What's New modal shown automatically after updates",
                ],
            },
            {
                title: "UI Improvements",
                items: [
                    "Settings page redesigned with sidebar navigation and smooth section transitions",
                    "Segmented Files/Web toggle pill replaces plain text in the search bar",
                    "Tooltips on pinned apps showing app name and on pinned links showing URL",
                    "Alphabet quick-jump sidebar in the All Apps list",
                    "Improved loading screen with animated progress bar",
                    "Compact lock/unlock toast in the corner instead of full-screen overlay",
                    "Active filter count badge on the search filter button",
                    "Updated intro walkthrough with Commands page and clickable page dots",
                ],
            },
            {
                title: "Search Optimizations",
                items: [
                    "Commands are now searched from an in-memory cache instead of static JSON for faster results",
                    "Normalized string matching cached per entry, so repeat searches don't recompute it",
                    "Search results cleaned before returning to avoid leaking internal fields",
                    "Web search suggestions sanitized to prevent XSS from external sources",
                ],
            },
            {
                title: "Bug Fixes",
                items: [
                    "Fixed duplicate and incorrect entries in the Windows settings list",
                    "Added missing Windows 11 settings (Storage, Multitasking, Remote Desktop, etc.)",
                    "Fixed error boundary missing: unhandled component errors no longer white-screen the app",
                ],
            },
        ],
    },
];

export function getChangelogForVersion(version: string): ChangelogEntry | undefined {
    return changelog.find((entry) => entry.version === version);
}

export function getLatestChangelog(): ChangelogEntry | undefined {
    return changelog[0];
}

export default changelog;
