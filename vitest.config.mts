import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [tsconfigPaths(), react()],
	test: {
		environment: "jsdom",
		setupFiles: ["./vitest.setup.ts"],
		globalSetup: ["./tests/globalSetup.ts"],
		include: ["tests/int/**/*.int.spec.ts"],
		// Integration tests share one throwaway database.
		fileParallelism: false,
		// Never touch the development database: dotenv does not override this.
		env: { DATABASE_URL: "file:./.vitest/test.db" },
	},
});
