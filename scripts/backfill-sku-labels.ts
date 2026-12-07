import { getPayload } from "payload";
import { backfillSkuLabels } from "../src/collections/skuLabels.js";
import config from "../src/payload.config.js";
import "dotenv/config";

/** Labels SKUs created before SKU labels existed. Safe to run more than once. */
async function backfill(): Promise<void> {
	const payload = await getPayload({ config });
	const count = await backfillSkuLabels(payload);
	console.log(`Labelled ${count} SKU(s).`);
	process.exit(0);
}

backfill().catch((error) => {
	console.error("Backfill failed:", error);
	process.exit(1);
});
