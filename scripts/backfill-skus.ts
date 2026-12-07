import { getPayload } from "payload";
import {
	backfillSkuCombinationKeys,
	backfillSkuLabels,
} from "../src/collections/skuLabels.js";
import config from "../src/payload.config.js";
import "dotenv/config";

/**
 * Fills in SKU fields added after SKUs were first created: `label` and
 * `combinationKey`. Safe to run more than once.
 */
async function backfill(): Promise<void> {
	const payload = await getPayload({ config });
	console.log(`Labelled ${await backfillSkuLabels(payload)} SKU(s).`);
	const { keyed, problems } = await backfillSkuCombinationKeys(payload);
	console.log(`Added a combination key to ${keyed} SKU(s).`);
	for (const problem of problems) console.warn(`  Skipped ${problem}`);
	process.exit(problems.length > 0 ? 2 : 0);
}

backfill().catch((error) => {
	console.error("Backfill failed:", error);
	process.exit(1);
});
