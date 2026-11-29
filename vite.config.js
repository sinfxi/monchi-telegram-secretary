import { defineConfig } from "vite";

// Two entries: the public landing page and the secret admin panel shell.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        admin: "admin.html",
      },
    },
  },
});
