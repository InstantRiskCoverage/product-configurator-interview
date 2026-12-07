import { mkdirSync, rmSync } from "node:fs";

/** Starts every test run from an empty database (schema is pushed on connect). */
export default function setup(): void {
	rmSync(".vitest", { recursive: true, force: true });
	mkdirSync(".vitest", { recursive: true });
}
