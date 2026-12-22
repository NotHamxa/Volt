/** One folder, as the built-in browser shows it. An empty `path` is the list of drives. */
export type FolderListing = {
    path: string;
    name: string;
    /** Where "up" goes: "" is the list of drives, null means there is nowhere higher. */
    parent: string | null;
    /** The way down to this folder, one step per level, starting at This PC. */
    crumbs: { name: string; path: string }[];
    entries: { name: string; type: "file" | "folder"; path: string }[];
    /** How many entries the folder really has; more than `entries` when the list was cut off. */
    total: number;
    /** Why the folder couldn't be read, when it couldn't. */
    error: string | null;
};
