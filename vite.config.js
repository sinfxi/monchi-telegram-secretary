import { defineConfig } from "vite";

// Three entries: the public landing page, the secret owner panel and the
// customer portal. Both panels share one Worker and one D1 database.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        admin: "admin.html",
        selfbot: "selfbot.html",
        customer: "customer.html",
      },
    },
  },
});
