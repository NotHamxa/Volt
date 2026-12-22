/** A row in clipboard history. Text arrives cut to a preview; `ClipDetail` has the rest. */
export type ClipItem =
    | { id: string; kind: "text"; at: number; pinned: boolean; preview: string; length: number }
    | { id: string; kind: "image"; at: number; pinned: boolean; width: number; height: number; bytes: number; thumbnail: string | null }
    /** Files copied in Explorer. `thumbnail` is set when it was a single picture. */
    | { id: string; kind: "files"; at: number; pinned: boolean; paths: string[]; thumbnail: string | null };

export type ClipDetail =
    | { id: string; kind: "text"; text: string }
    | { id: string; kind: "image"; image: string | null }
    | { id: string; kind: "files"; paths: string[]; image: string | null };
