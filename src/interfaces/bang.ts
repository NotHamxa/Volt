/**
 * One search shortcut. The data file also carries a category, subcategory and
 * rank for each (c, sc, r); nothing reads them, so the build leaves them out.
 */
export interface BangData{
    /** The site's domain, for its favicon. */
    d:string
    /** The site's name. */
    s:string
    /** What is typed after "!". */
    t:string
    /** The search address, with {{{s}}} where the query goes. */
    u:string
}
