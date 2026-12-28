export type CommandArgDef = {
    name: string;
    label?: string;
    description?: string;
    defaultValue?: string;
    required?: boolean;
}

export type SearchQueryT={
    name: string,
    type:string
    appId?:string
    path?:string
    source?:string
    // Apps only: the exe and arguments behind a Start entry, and a packaged
    // app's install folder.
    target?:string
    targetArgs?:string
    installLocation?:string
    normalisedName?:string
    shell?: "auto" | "cmd" | "powershell"
    // Built-in system commands only (source "system"): which thing the system
    // is asked to do, and a line saying what that is. They have no script, so
    // no `path`.
    action?: string
    description?: string
    args?: CommandArgDef[]
    // Answer rows only (a sum, a conversion, a time, a date): how the query
    // was read, and which sort of answer it is. `path` holds what Enter copies.
    detail?: string
    kind?: "calc" | "unit" | "currency" | "time" | "date"
}
