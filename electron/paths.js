import path from "path";
import { fileURLToPath } from "url";

/**
 * The electron/ folder, where the preload scripts and Assets sit.
 *
 * Asked for here rather than worked out from each module's own location: a
 * packaged build is this folder bundled into a few files at its top, so a
 * module in universal/ no longer lives where its source did. This file sits
 * at the top either way.
 */
export const electronDir = path.dirname(fileURLToPath(import.meta.url));
