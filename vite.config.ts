import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from "path"
import { createHash } from "crypto"
import tailwindcss from "@tailwindcss/vite"

/**
 * Content-Security-Policy for the packaged renderer. The window holds a
 * privileged bridge (commands, files), so nothing it didn't ship should run
 * or phone home: scripts are the bundle plus the inline theme snippet (by
 * hash), and images are local, data:, cached app icons (volt-icon:) and the
 * Google favicon service used for web/bang rows. Build-only: the dev server
 * injects inline scripts of its own.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: "volt-csp",
    apply: "build",
    // "post": hash the inline script exactly as it ends up in the output.
    transformIndexHtml: { order: "post", handler(html) {
      // The HTML parser turns CRLF into LF before the browser hashes a script,
      // and index.html is checked out with Windows line endings.
      const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(m => `'sha256-${createHash("sha256").update(m[1].replace(/\r\n?/g, "\n")).digest("base64")}'`);
      const policy = [
        "default-src 'self'",
        `script-src 'self' 'wasm-unsafe-eval' ${inline.join(" ")}`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: volt-icon: https://www.google.com https://*.gstatic.com",
        "font-src 'self' data:",
        "connect-src 'self' data: blob:",
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-src 'none'",
      ].join("; ");
      return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
    } },
  };
}

/**
 * KaTeX lists every maths font three times over, as woff2, woff and ttf, for
 * browsers that can't read the first. This one always can, so the other two
 * are 800 KB that would be shipped and never opened.
 */
function woff2Only(): Plugin {
  return {
    name: "volt-woff2-only",
    apply: "build",
    generateBundle(_options, bundle) {
      const dropped = new Set<string>();
      for (const [fileName, file] of Object.entries(bundle)) {
        if (file.type === "asset" && /KaTeX_[^/]*\.(woff|ttf)$/.test(fileName)) {
          dropped.add(fileName.split("/").pop()!);
          delete bundle[fileName];
        }
      }
      if (!dropped.size) return;
      for (const file of Object.values(bundle)) {
        if (file.type !== "asset" || !file.fileName.endsWith(".css") || typeof file.source !== "string") continue;
        // "src:url(a.woff2) format("woff2"),url(a.woff) format("woff"),…":
        // the entries for the files that are gone go with them.
        file.source = file.source.replace(/,url\(([^)]+)\) format\("(?:woff|truetype)"\)/g,
          (entry, url: string) => (dropped.has(url.replace(/["']/g, "").split("/").pop()!) ? "" : entry));
      }
    },
  };
}

/**
 * The bangs list as it's bundled: only the four fields the app reads. The
 * file in the repo keeps its category, subcategory and rank, a quarter of
 * its size, in case they're wanted one day.
 */
function slimBangs(): Plugin {
  return {
    name: "volt-slim-bangs",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0].replace(/\\/g, "/").endsWith("/src/data/bangs.json")) return null;
      const slim = (JSON.parse(code) as Record<string, unknown>[]).map(({ d, s, t, u }) => ({ d, s, t, u }));
      return { code: JSON.stringify(slim), map: null };
    },
  };
}

// The renderer only ever runs in the Chromium that Electron ships. Keep this
// in step with it (process.versions.chrome): targeting it exactly means no
// syntax is rewritten for older browsers, which is smaller and faster.
const ELECTRON_CHROME = "chrome156";

// https://vite.dev/config/
export default defineConfig({
  plugins: [slimBangs(), react(), tailwindcss(), contentSecurityPolicy(), woff2Only()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  base:"./",
  build: {
    target: ELECTRON_CHROME,
    cssTarget: ELECTRON_CHROME,
    minify: 'esbuild',
    sourcemap: false,
    // The preload polyfill is for browsers without <link rel="modulepreload">.
    modulePreload: { polyfill: false },
  },
})
