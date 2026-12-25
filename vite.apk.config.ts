import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
 
/** Static bundle loaded inside the Android app. The website build stays as it is. */
export default defineConfig({
  base: "./",
  root: fileURLToPath(new URL("./apk", import.meta.url)),
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    outDir: fileURLToPath(new URL("./android-www", import.meta.url)),
    emptyOutDir: true,
  },
});
