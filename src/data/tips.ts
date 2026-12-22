export type TipCategory = "Shortcut" | "Search" | "Apps" | "Web" | "Files" | "Commands";

export interface Tip {
    id: string;
    category: TipCategory;
    title: string;
    body: string;
    keys?: string[];
}

export const tips: Tip[] = [
    {
        id: "shift-enter-context",
        category: "Shortcut",
        title: "Open the context menu on a result",
        body: "Highlight any result and press Shift+Enter to open its right-click menu to pin apps, copy paths, open as admin, and more.",
        keys: ["Shift", "Enter"],
    },
    {
        id: "web-fallback-row",
        category: "Web",
        title: "The web is always one Enter away",
        body: "Every search keeps a web result at the bottom of the list, with no mode switching. Add a bang like !yt or !gh and it jumps to the top, pointed at that site.",
        keys: ["!"],
    },
    {
        id: "ctrl-h-settings",
        category: "Shortcut",
        title: "Jump to Settings instantly",
        body: "Ctrl+H opens Settings from anywhere. Press it again to come right back to search.",
        keys: ["Ctrl", "H"],
    },
    {
        id: "esc-clear",
        category: "Shortcut",
        title: "Esc clears and resets",
        body: "Press Esc to clear your query and return to the home view. Press it again to hide Volt.",
        keys: ["Esc"],
    },
    {
        id: "bangs",
        category: "Web",
        title: "Use bangs to jump to a site",
        body: "Type !yt cats or !g recipes to search YouTube or Google directly. Over 10,000 bangs are supported. Browse them in Settings → Quick Bangs.",
        keys: ["!", "yt"],
    },
    {
        id: "cmd-bang",
        category: "Commands",
        title: "Run shell commands with !cmd",
        body: "Type a command followed by !cmd and press Enter to run it in your shell, e.g. ipconfig !cmd.",
        keys: ["!", "cmd"],
    },
    {
        id: "pin-apps",
        category: "Apps",
        title: "Pin your favourite apps",
        body: "Right-click any app result (or press Shift+Enter) and choose Pin to Start. Pinned apps show on the home view for one-click launch.",
    },
    {
        id: "drag-reorder",
        category: "Apps",
        title: "Drag pinned apps to reorder",
        body: "Click and drag any pinned app or link on the home view to rearrange them however you like.",
    },
    {
        id: "open-as-admin",
        category: "Apps",
        title: "Open apps as Administrator",
        body: "Right-click an app result and choose Run as administrator to launch it elevated.",
    },
    {
        id: "file-actions",
        category: "Files",
        title: "Quick file actions",
        body: "Right-click any file result to open its folder, copy its path or the file itself, or open it with a different app. Commands offer Copy command, and links Copy link.",
    },
    {
        id: "search-index",
        category: "Search",
        title: "Index more folders",
        body: "Volt only searches folders you've indexed. Add folders in Settings → Search Index to find files anywhere on your machine.",
    },
    {
        id: "custom-commands",
        category: "Commands",
        title: "Build your own commands",
        body: "Settings → Commands lets you create custom commands that run scripts or open URLs from the search bar.",
    },
    {
        id: "screen-text",
        category: "Shortcut",
        title: "Copy text from anywhere on screen",
        body: "Press Ctrl + Alt + T and drag over text in a picture, a video or an app that won't let you select. The lines it finds open in a card in the corner. Click the ones you want, or Copy all. If a snip comes out wrong, Recheck with AI reads it again. Better readers can be downloaded in Settings → General.",
    },
    {
        id: "system-controls",
        category: "Search",
        title: "Volume, brightness and music from the search bar",
        body: "Type volume or brightness and move the slider with Left and Right, or type volume 40 and press Enter. Mute, play / pause, next track and previous track are there too.",
    },
    {
        id: "snippets",
        category: "Search",
        title: "Keep text you reuse as snippets",
        body: "Add an address, bank details or a reply in Settings → Snippets. Search for it by name and it opens as a card in the corner of your screen. Click a line to copy just that line, or Copy all.",
    },
    {
        id: "browse-folder",
        category: "Files",
        title: "Look inside a folder without leaving Volt",
        body: "On any folder result, press Ctrl + Enter or right-click and choose Browse in Volt. Enter goes into a folder, Backspace goes up, Alt + Left and Right go back and forward, and typing filters. Escape returns to your search.",
    },
    {
        id: "ai-selection",
        category: "Shortcut",
        title: "Ask AI about what you've selected",
        body: "Select text in any app, or files in Explorer, and press Ctrl + Alt + Space. Volt offers to fix, rewrite, summarise or explain what you picked, or type your own question. For text, the paste button on the answer puts it back in place of what you selected. Files also have Ask AI in their right-click menu.",
    },
    {
        id: "ai-screenshot",
        category: "Shortcut",
        title: "Show the AI part of your screen",
        body: "Press Ctrl + Alt + S and drag over anything on screen. The snip lands in a new chat, ready for your question.",
    },
    {
        id: "clipboard-history",
        category: "Search",
        title: "Paste something you copied earlier",
        body: "Press Ctrl + Shift + V, or search for Clipboard History, to see the text and images you've copied. Enter pastes one into the app you were using, and Ctrl + P pins it so it stays.",
    },
    {
        id: "quick-answers",
        category: "Search",
        title: "Sums and conversions in the search bar",
        body: "Type 48*1.17, 5 km in miles, 120 usd in pkr, 3pm london in karachi or days until 14 feb. The answer is the top row, and Enter copies it.",
    },
    {
        id: "open-a-path",
        category: "Search",
        title: "Paste a path to open it",
        body: "Paste or type a full path, like C:\\Users\\you\\Documents, and press Enter to open it. End it with a backslash to browse what's inside.",
    },
    {
        id: "settings-search",
        category: "Search",
        title: "Find Windows settings fast",
        body: "Just type a setting name, like 'bluetooth' or 'display', and Volt jumps you straight into Windows Settings.",
    },
    {
        id: "alphabet-jump",
        category: "Apps",
        title: "Alphabet jump in All Apps",
        body: "On the All Apps page, click any letter on the right rail to jump to that section instantly.",
    },
    {
        id: "link-shortcuts",
        category: "Web",
        title: "Pin link shortcuts",
        body: "Tap the Plus button on the home view to pin frequently-visited URLs as one-click shortcuts.",
    },
];
